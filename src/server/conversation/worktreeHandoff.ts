import { z } from 'zod';
import { getConfig, type AppConfig } from '@/server/config';
import { getCheckoutRegistry } from '@/server/repository/checkoutRegistry';
import { getTurnCheckpoints } from '@/server/repository/turnCheckpoints';
import { prepareSessionWorktree } from '@/server/repository/managedWorktrees';
import { runRegistry } from '@/server/runs/runRegistry';
import { getSessionStore, readStoredMachineIdentity, SessionStoreError } from '@/server/storage/sessionStore';
import { pendingWorktreeSwitch, sessionWorktreeTarget, type CheckoutHandoff, type switchWorktreeRequest } from '@/shared/worktreeHandoff';
import type { DurableSession, ServerCheckout } from '@/shared/types';
import { worktreeName } from '@/shared/worktreeDisplay';

function conflict(message: string): never { throw new SessionStoreError('conflict', message); }

function assertSource(session: DurableSession, checkoutId: string) {
  if (session.repositories.length !== 1 || session.repositories[0].role !== 'primary'
    || session.repositories[0].checkoutId !== checkoutId) conflict('The session needs one current checkout on this machine. Refresh and try again.');
}

async function saveRequest(sessionId: string, handoff: CheckoutHandoff, config: AppConfig, signal?: AbortSignal) {
  return getSessionStore(config.dataDir, config.hostLabel).updateWorktreeHandoff(sessionId, session => {
    signal?.throwIfAborted();
    const prior = session.checkoutHandoff;
    if (prior?.requestId === handoff.requestId) {
      if (prior.sourceCheckoutId !== handoff.sourceCheckoutId || JSON.stringify(prior.target) !== JSON.stringify(handoff.target)
        || prior.continuation?.text !== handoff.continuation?.text) conflict('This switch request already has a different destination or next step.');
      return false;
    }
    assertSource(session, handoff.sourceCheckoutId);
    if (pendingWorktreeSwitch(session)) conflict('A worktree switch is already pending.');
    if (session.messages.some(message => message.role === 'user' && message.status === 'sending' && message.id !== handoff.continuation?.sourceMessageId)) {
      conflict('Finish or cancel the queued or suspended turn before switching worktrees.');
    }
    if (handoff.continuation && !session.messages.some(message => message.id === handoff.continuation?.sourceMessageId
      && message.role === 'user' && message.status === 'sending' && message.turn?.runId === handoff.requestId)) {
      conflict('The source turn is no longer running.');
    }
    session.checkoutHandoff = handoff;
    return true;
  });
}

export async function agentWorktreeRequest(session: DurableSession, requestId: string, continuation: Omit<NonNullable<CheckoutHandoff['continuation']>, 'text'>,
  args: unknown, config: AppConfig, signal: AbortSignal) {
  signal.throwIfAborted();
  const sourceCheckoutId = session.repositories[0].checkoutId;
  assertSource(session, sourceCheckoutId);
  if (z.object({ kind: z.literal('list') }).strict().safeParse(args).success) {
    const originId = session.worktree?.originCheckoutId ?? sourceCheckoutId;
    const checkouts = await getCheckoutRegistry(config.repositoriesRoot, config.repositoryDiscoveryDepth).list();
    const eligible = checkouts.flatMap(item => item.worktree?.originCheckoutId === originId && item.id !== sourceCheckoutId
      && item.worktreeProjectId === session.projectId && !item.unavailableReason
      ? [{ worktreeId: item.worktree.id, name: worktreeName(item.worktree, item.branch), branch: item.branch }] : []);
    return { requested: false, text: JSON.stringify(eligible) };
  }
  const { nextStep, ...target } = z.object({ nextStep: z.string().trim().min(1).max(4000).optional() }).passthrough().parse(args);
  const selection = sessionWorktreeTarget.parse(target);
  const completed = session.checkoutHandoff;
  if (completed?.state === 'complete' && completed.requestId === continuation.sourceMessageId
    && completed.destinationCheckoutId === sourceCheckoutId && JSON.stringify(completed.target) === JSON.stringify(selection)
    || selection.kind === 'existing' && selection.worktreeId === session.worktree?.id) {
    return { requested: false, text: 'The switch is complete. Continue the task in this current worktree.' };
  }
  if (!continuation.sourceCheckpointId) conflict('The source turn has no checkpoint for this worktree request.');
  await saveRequest(session.id, { requestId, state: 'requested', sourceCheckoutId, target: selection,
    continuation: { ...continuation, text: nextStep ?? 'Continue the current task in the selected worktree using our conversation history.' } }, config, signal);
  return { requested: true, text: 'Worktree switch requested. Finish this turn in its current directory. CodeAI will continue in the destination after the checkpoint closes.' };
}

async function failSwitch(sessionId: string, requestId: string, error: unknown, config: AppConfig) {
  const message = (error instanceof Error ? error.message : 'The worktree switch failed.').slice(0, 512);
  return getSessionStore(config.dataDir, config.hostLabel).updateWorktreeHandoff(sessionId, session => {
    const handoff = session.checkoutHandoff;
    if (handoff?.requestId !== requestId || handoff.state === 'complete' || handoff.state === 'failed' && handoff.error === message) return false;
    handoff.state = 'failed';
    handoff.error = message;
    return true;
  });
}

async function bindWorktree(sessionId: string, handoff: CheckoutHandoff, checkout: ServerCheckout, config: AppConfig) {
  const store = getSessionStore(config.dataDir, config.hostLabel);
  return store.updateWorktreeHandoff(sessionId, async session => {
    assertSource(session, handoff.sourceCheckoutId);
    if (session.checkoutHandoff?.requestId !== handoff.requestId || !checkout.worktree) conflict('The worktree switch changed. Refresh and try again.');
    if (session.projectId) {
      const project = await store.getProject(session.projectId);
      const primary = project.repositories[0];
      if (project.archivedAt || project.repositories.length !== 1 || primary?.role !== 'primary'
        || primary.hostId !== session.repositories[0].hostId || primary.checkoutId !== checkout.worktree.originCheckoutId
        || checkout.worktreeProjectId !== project.id) conflict('The project repositories changed before the session could switch.');
    }
    session.repositories[0].checkoutId = checkout.id;
    session.worktree = checkout.worktree;
    for (const agent of session.participants) if (agent.kind === 'agent') {
      agent.session = { provider: agent.provider, started: false };
      delete agent.lastObservedMessageId;
      delete agent.contextUsage;
    }
    session.checkoutHandoff = { ...handoff, destinationCheckoutId: checkout.id, state: handoff.continuation ? 'bound' : 'complete', error: undefined };
    return true;
  });
}

async function applySwitch(sessionId: string, requestId: string, config: AppConfig, input?: z.infer<typeof switchWorktreeRequest>) {
  const store = getSessionStore(config.dataDir, config.hostLabel);
  const release = runRegistry.acquireSessionArchive(sessionId);
  if (!release) conflict('Finish or cancel active and queued turns before switching worktrees.');
  let current: DurableSession;
  try {
    if (input && 'target' in input) {
      current = await saveRequest(sessionId, { ...input, state: 'requested' }, config);
    } else if (input && input.action === 'cancel') {
      return await store.updateWorktreeHandoff(sessionId, session => {
        if (session.checkoutHandoff?.requestId !== requestId || session.checkoutHandoff.state === 'complete') conflict('This worktree switch is no longer pending.');
        delete session.checkoutHandoff;
        return true;
      });
    } else current = await store.getSession(sessionId);
    const handoff = current.checkoutHandoff;
    if (!handoff || handoff.requestId !== requestId) conflict('This worktree switch is no longer current.');
    if (handoff.state === 'complete') return current;
    if (handoff.state === 'failed' && !(input && 'action' in input && input.action === 'retry')) {
      conflict(handoff.error || 'The worktree switch failed. Retry it from Session actions.');
    }
    try {
      if (current.messages.some(message => message.role === 'user' && message.status === 'sending')) {
        conflict('Finish or cancel the pending turn before switching worktrees.');
      }
      if (!handoff.destinationCheckoutId) {
        assertSource(current, handoff.sourceCheckoutId);
        const source = current.messages.find(message => message.id === handoff.continuation?.sourceMessageId);
        if (handoff.continuation) {
          if (source?.status !== 'sent' || source.turn && source.turn.lifecycle !== 'completed') {
            conflict('The source turn did not complete. Choose a destination from Session actions to switch.');
          }
          const checkpointId = handoff.continuation.sourceCheckpointId;
          if (!checkpointId || !await getTurnCheckpoints(config.dataDir).finalizedFor(checkpointId, {
            runId: handoff.requestId, sessionId, messageId: handoff.continuation.sourceMessageId, checkoutId: handoff.sourceCheckoutId,
          }).catch(() => false)) {
            conflict('The completed source checkpoint could not be verified. Review the source checkout, then choose a worktree from Session actions.');
          }
        }
        await prepareSessionWorktree(current, handoff.target, requestId, config, async checkout => {
          current = await bindWorktree(sessionId, handoff, checkout, config);
        });
      } else {
        assertSource(current, handoff.destinationCheckoutId);
        if (handoff.state === 'failed') current = await store.updateWorktreeHandoff(sessionId, session => {
          session.checkoutHandoff!.state = 'bound';
          delete session.checkoutHandoff!.error;
          return true;
        });
      }
    } catch (error) {
      await failSwitch(sessionId, requestId, error, config);
      throw error;
    }
  } finally { release(); }

  const next = current.checkoutHandoff!;
  if (next.state !== 'bound' || !next.continuation) return current;
  try {
    const { participantId, text, mode, model, effort } = next.continuation;
    const { submitMessage } = await import('./submitMessage');
    const response = await submitMessage(new Request('http://localhost/api/agent/message', { method: 'POST',
      body: JSON.stringify({ participantId, text, mode, model, effort, sessionId, messageId: requestId, diagramAttachments: [], queueIfBusy: true }) }), undefined, undefined, undefined, requestId);
    if (!response.ok) {
      const latest = await store.getSession(sessionId);
      if (latest.messages.some(message => message.id === requestId)) return latest;
      conflict((await response.json()).error || 'Could not start the continuation in the worktree.');
    }
    return store.getSession(sessionId);
  } catch (error) {
    await failSwitch(sessionId, requestId, error, config);
    throw error;
  }
}

export function userWorktreeSwitch(sessionId: string, input: z.infer<typeof switchWorktreeRequest>, config: AppConfig) {
  return applySwitch(sessionId, input.requestId, config, input);
}

/** Wait for the checkpoint and scheduler lease before changing the directory of a provider turn. */
export function finishAgentWorktreeSwitch(sessionId: string, runId: string, config: AppConfig) {
  void Promise.resolve(runRegistry.wait(runId)).then(() => applySwitch(sessionId, runId, config))
    .catch(error => failSwitch(sessionId, runId, error, config)).catch(error => console.error('Worktree switch recovery failed', error));
}

export async function resumeWorktreeHandoffs(config = getConfig()) {
  const store = getSessionStore(config.dataDir, config.hostLabel);
  if (!await readStoredMachineIdentity(config.dataDir)) return;
  for (const session of await store.listSessionSummaries()) {
    const handoff = session.worktreeSwitch;
    if (!handoff || handoff.state !== 'requested' && handoff.state !== 'bound' || runRegistry.hasLiveSession(session.id)) continue;
    await applySwitch(session.id, handoff.requestId, config).catch(error => failSwitch(session.id, handoff.requestId, error, config));
  }
}
