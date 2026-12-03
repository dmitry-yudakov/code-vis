import { getConfig, type AppConfig } from '@/server/config';
import { getSessionStore } from '@/server/storage/sessionStore';
import { submitMessage } from '@/server/conversation/submitMessage';
import { runRegistry } from '@/server/runs/runRegistry';
import { SuspendedTurns, type SuspendedTurn } from './suspendedTurns';

const scope = globalThis as typeof globalThis & { __codeAiRestartRecovery?: Map<string, Promise<void>> };

/** Startup owns recovery; it needs neither the old parent process nor a browser connection. */
export function resumeSuspendedTurns(config: AppConfig = getConfig()): Promise<void> {
  const recoveries = (scope.__codeAiRestartRecovery ??= new Map());
  let recovery = recoveries.get(config.dataDir);
  if (!recovery) {
    recovery = resume(config);
    recoveries.set(config.dataDir, recovery);
  }
  return recovery;
}

async function resume(config: AppConfig): Promise<void> {
  const journal = new SuspendedTurns(config.dataDir);
  const records = await journal.list();
  if (!records.length) return;
  const admission = runRegistry.holdStartupRecovery();
  if (admission === 'live-runs') throw new Error('Restart recovery requires an idle scheduler.');
  try {
    await restore(records, journal, config);
  } finally {
    if (admission === 'acquired') runRegistry.releaseMaintenance();
  }
}

/** The cancelling drain still owns admission. Restore only work actually paused by that drain. */
export async function resumeCancelledDrain(runIds: string[]): Promise<void> {
  const config = getConfig();
  const journal = new SuspendedTurns(config.dataDir);
  const ready: SuspendedTurn[] = [];
  for (const runId of runIds) {
    const turn = await journal.get(runId).catch(() => undefined);
    if (turn?.state === 'ready') ready.push(turn);
    else console.error(`CodeAI restart recovery: could not read the paused turn ${runId}.`);
  }
  const restored = await restore(ready, journal, config);
  if (!restored || ready.length !== runIds.length) {
    throw new Error('Could not restore all turns paused for the cancelled restart.');
  }
}

async function restore(records: SuspendedTurn[], journal: SuspendedTurns, config: AppConfig): Promise<boolean> {
  let restored = true;
  const store = getSessionStore(config.dataDir, config.hostLabel);
  await store.host(); // Acquire the canonical store's process-wide writer lock before claiming work.
  const sessionSlots = new Map<string, number[]>();
  records.forEach((turn, index) => {
    const slots = sessionSlots.get(turn.request.sessionId) ?? [];
    slots.push(index);
    sessionSlots.set(turn.request.sessionId, slots);
  });
  for (const [sessionId, slots] of sessionSlots) {
    if (slots.length < 2) continue;
    const session = await store.getSession(sessionId).catch(() => undefined);
    if (!session) continue; // The normal recovery loop handles unavailable sessions.
    // The saved transcript breaks timestamp ties without moving another session's queue entries.
    const order = new Map(session.messages.map((message, index) => [message.id, index]));
    const ordered = slots.map(slot => records[slot]).sort((a, b) =>
      (order.get(a.request.messageId) ?? Infinity) - (order.get(b.request.messageId) ?? Infinity));
    slots.forEach((slot, index) => { records[slot] = ordered[index]; });
  }
  // Later ideas already have saved messages now, but were not predecessors at original admission.
  // Include unresumable records too: their preflight failure must not prevent earlier work.
  const laterQueuedSessions = new Set(records.filter(turn => turn.request.waitForCheckout).map(turn => turn.request.sessionId));
  for (const turn of records) {
    if (turn.request.waitForCheckout) laterQueuedSessions.delete(turn.request.sessionId);
    try {
      const session = await store.getSession(turn.request.sessionId);
      const index = session.messages.findIndex(item => item.id === turn.request.messageId);
      const message = session.messages[index];
      if (!message || message.role !== 'user' || message.status === 'sent' || message.status === 'cancelled') {
        await journal.remove(turn.runId);
        continue;
      }
      if (turn.state !== 'ready') {
        restored = false;
        console.error(`CodeAI restart recovery: ${turn.runId} did not finish a clean suspension; it was not replayed.`);
        continue;
      }
      if (session.messages.some((item, position) => position < index && item.role === 'user' && item.turn?.lifecycle === 'suspended')) {
        restored = false;
        console.error(`CodeAI restart recovery: ${turn.runId} is waiting for an earlier suspended turn in its conversation.`);
        continue;
      }
      const response = await submitMessage(new Request('http://codeai.internal/resume', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(turn.request),
      }), turn, laterQueuedSessions);
      if (response.status !== 202) {
        restored = false;
        console.error(`CodeAI restart recovery: ${turn.runId} remains suspended (${response.status}).`);
      }
    } catch {
      restored = false;
      console.error(`CodeAI restart recovery: ${turn.runId} could not resume. Its saved request was retained.`);
    }
  }
  return restored;
}
