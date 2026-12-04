'use client';

import { useEffect, useRef, useState } from 'react';
import type { AgentProvider, ArenaMachineSnapshot, ModelSelection } from '@/shared/types';
import type { ObserverAnswer, ObserverLivePreview, ObserverNewSessionAction, ObserverResult } from '@/shared/observer';
import { containsCyrillic, observerAnswerSchema } from '@/shared/observer';
import { createUuid } from '@/shared/uuid';
import { executeObserverAction, observerActionSpeech, observerActionVoiceAllowed, previewObserverAction,
  type ObserverActionPreview, type ObserverPermissionTarget } from './observerActions';
import { observerCommand } from './observerModel';
import { LaunchFailure } from '@/features/session-launch/sessionLaunch';
import { checkObserverDelivery, observerDeliveryNeedsScreen, observerDeliverySchema, previewObserverDelivery, sendObserverDelivery,
  type ObserverDelivery, type ReplyOptions } from './observerDelivery';

const STORAGE_KEY = 'code-ai:device:v1:observer';
export interface ObserverMessage {
  role: 'user' | 'assistant'; text: string; result?: ObserverResult; source?: 'text' | 'voice' | 'live'; at: number;
}

export function useObserver(input: { open: boolean; machines: ArenaMachineSnapshot[]; localMachineId?: string; options: ReplyOptions;
  blockedReason?: string; onBuildRestart(): void; onNewSession(action: ObserverNewSessionAction): void }) {
  const [draft, setDraft] = useState('');
  const [messages, setMessages] = useState<ObserverMessage[]>([]);
  const [delivery, setDelivery] = useState<ObserverDelivery>();
  const [actionPreview, setActionPreview] = useState<ObserverActionPreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [nextOffset, setNextOffset] = useState<number>();
  const current = useRef({ input, draft, messages, delivery, actionPreview, nextOffset });
  current.current = { input, draft, messages, delivery, actionPreview, nextOffset };
  const operation = useRef<AbortController | undefined>(undefined);
  const sending = useRef(false);
  const generation = useRef(0);
  const pageFocus = useRef('');
  const persist = (nextDraft: string, nextDelivery?: ObserverDelivery, required = false) => {
    try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, draft: nextDraft, delivery: nextDelivery })); }
    catch { if (required) throw new Error('Could not save delivery recovery. Enable browser storage before sending.'); }
  };
  const edit = (text: string) => {
    current.current.draft = text; setDraft(text);
    persist(text, current.current.delivery);
  };
  const saveDelivery = (value?: ObserverDelivery, required = false) => {
    persist(current.current.draft, value, required);
    current.current.delivery = value; setDelivery(value);
  };
  const saveAction = (value?: ObserverActionPreview) => { current.current.actionPreview = value; setActionPreview(value); };
  const feedback = (text: string) => { setError(text); return text; };
  const editDelivery = (text: string) => {
    const value = current.current.delivery;
    if (!value || value.attempted || sending.current) return;
    saveDelivery({ ...value, text, messageId: createUuid() });
  };
  const append = (message: Omit<ObserverMessage, 'at'>) => {
    const next = [...current.current.messages, { ...message, at: Date.now() }].slice(-100);
    current.current.messages = next; setMessages(next);
  };
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      if (raw && raw.length < 40_000) {
        const saved = JSON.parse(raw);
        if (saved.version === 1) {
          if (typeof saved.draft === 'string' && saved.draft.length <= 8000) edit(saved.draft);
          const parsed = observerDeliverySchema.safeParse(saved.delivery);
          if (parsed.success) saveDelivery(parsed.data);
        }
      }
    } catch { /* Optional draft recovery. New sends require successful storage. */ }
    return () => { operation.current?.abort(); };
    // Restore once; the shell owns this controller across dialog navigation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!input.open) { generation.current++; operation.current?.abort(); operation.current = undefined; if (!sending.current) setBusy(false); }
  }, [input.open]);

  const cancel = () => {
    if (sending.current || current.current.delivery?.attempted) return feedback('Check delivery before discarding this message.');
    saveDelivery(); saveAction(); setError(undefined); return 'Preview discarded.';
  };
  const confirmAction = async ({ command, expectedPreview, decision }: {
    command?: string; expectedPreview?: ObserverActionPreview; decision?: 'allow' | 'deny';
  } = {}) => {
    const preview = current.current.actionPreview;
    const latest = current.current.input;
    if (!preview || !latest.localMachineId || sending.current) return feedback('There is no matching action ready to confirm.');
    if ((expectedPreview && preview !== expectedPreview) || (decision && (!preview.manualPermission || preview.action.kind !== 'permission'))) {
      return feedback('The preview changed. Review it before confirming.');
    }
    const expected = preview.action.kind === 'permission' ? (preview.action.decision === 'allow' ? 'approve' : 'deny')
      : preview.action.kind === 'edit-queued' ? 'correct' : 'cancel-turn';
    if (command && command !== expected) return feedback('That confirmation does not match the current preview.');
    if (command && !observerActionVoiceAllowed(preview)) return feedback('Review the full preview and use its confirmation button.');
    if (latest.blockedReason) { setError(latest.blockedReason); return latest.blockedReason; }
    sending.current = true; setBusy(true); setError(undefined);
    try {
      const selected = decision && preview.action.kind === 'permission'
        ? { ...preview, action: { ...preview.action, decision } } : preview;
      const text = await executeObserverAction(selected, latest.machines, latest.localMachineId);
      saveAction(); append({ role: 'assistant', text }); return text;
    } catch (error) {
      const text = error instanceof Error ? error.message : 'Action outcome is unknown. Open the session to check its state.';
      setError(text); return text;
    } finally { sending.current = false; setBusy(false); }
  };
  const reviewPermission = async (target: ObserverPermissionTarget) => {
    const latest = current.current.input;
    if (operation.current || sending.current) return;
    if (current.current.delivery || current.current.actionPreview) {
      feedback('Finish or discard the current preview before reviewing another request.');
      return;
    }
    if (!latest.localMachineId) { feedback('The home machine is unavailable.'); return; }
    const controller = operation.current = new AbortController();
    setBusy(true); setError(undefined);
    try {
      const preview = await previewObserverAction({ ...target, kind: 'permission', decision: 'allow' }, latest.machines,
        latest.localMachineId, controller.signal);
      if (!controller.signal.aborted) saveAction({ ...preview, manualPermission: true });
    } catch (error) {
      if (!controller.signal.aborted) feedback(error instanceof Error ? error.message : 'Could not load the approval request.');
    } finally {
      if (operation.current === controller) { operation.current = undefined; setBusy(false); }
    }
  };
  const check = async () => {
    const value = current.current.delivery;
    if (!value || !input.localMachineId || sending.current) return '';
    sending.current = true; setBusy(true); setError(undefined);
    try {
      const result = await checkObserverDelivery(value, input.localMachineId);
      if (result.state === 'accepted') { saveDelivery(); append({ role: 'assistant', text: 'Sent.' }); return 'Sent.'; }
      // Absence can precede the original POST's append. It cannot release the captured UUID.
      const text = result.state === 'unknown' ? 'Delivery is unknown. Check again after reconnecting.' : 'The message is not in saved history yet. Retry the same send or open the session. You can still ask for briefings.';
      setError(text); return text;
    } finally { sending.current = false; setBusy(false); }
  };
  const confirm = async (expectedDelivery?: ObserverDelivery) => {
    const value = current.current.delivery;
    const latest = current.current.input;
    if (!value || !latest.localMachineId || sending.current) return feedback('There is no message ready to send.');
    if (expectedDelivery && value !== expectedDelivery) return feedback('The preview changed. Review it before sending.');
    if (!value.text.trim()) return feedback('Enter a message before sending.');
    if (latest.blockedReason) { setError(latest.blockedReason); return latest.blockedReason; }
    sending.current = true; setBusy(true); setError(undefined);
    try {
      await sendObserverDelivery(value, latest.machines, latest.localMachineId, latest.options, () => saveDelivery({ ...value, attempted: true }, true));
      saveDelivery(); append({ role: 'assistant', text: 'Sent.' }); return 'Sent.';
    } catch (error) {
      if (!value.attempted && error instanceof LaunchFailure && error.editable) saveDelivery({ ...value, attempted: false });
      const message = error instanceof Error ? error.message : 'Could not send. The message is kept.';
      setError(message); return message;
    } finally { sending.current = false; setBusy(false); }
  };
  const stage = async ({ proposal, action }: Pick<ObserverAnswer, 'proposal' | 'action'>, signal: AbortSignal,
    screenOnly?: boolean, needsReadback?: boolean) => {
    const latest = current.current.input;
    if (action?.kind === 'new-session') {
      signal.throwIfAborted();
      if (latest.blockedReason) throw new Error(latest.blockedReason);
      latest.onNewSession(action);
      return;
    }
    if (current.current.delivery?.attempted) throw new Error('Check delivery or open the previous session before sending another instruction. Briefings remain available.');
    if (action?.kind === 'build-and-restart') {
      latest.onBuildRestart();
      saveDelivery(); saveAction();
      return;
    }
    if (!latest.localMachineId) throw new Error('The home machine is unavailable.');
    if (proposal) {
      const preview = await previewObserverDelivery(proposal, latest.machines, latest.localMachineId, latest.options, signal);
      signal.throwIfAborted();
      const delivery: ObserverDelivery = { ...preview, ...(screenOnly && { screenOnly: true }), ...(needsReadback && { readbackPending: true }) };
      saveDelivery(delivery); saveAction();
      return { delivery };
    }
    if (action) {
      const fresh = await previewObserverAction(action, latest.machines, latest.localMachineId, signal);
      signal.throwIfAborted();
      const preview: ObserverActionPreview = needsReadback ? { ...fresh, readbackPending: true } : fresh;
      saveDelivery(); saveAction(preview);
      return { action: preview };
    }
  };
  const stageLive = async (preview: ObserverLivePreview, signal: AbortSignal) => {
    if (operation.current || sending.current || signal.aborted) return;
    const controller = operation.current = new AbortController();
    const active = AbortSignal.any([signal, controller.signal]);
    setBusy(true); setError(undefined);
    try { return (await stage(preview, active, 'proposal' in preview && preview.screenOnly, true))?.delivery; }
    catch (error) {
      if (!active.aborted) feedback(error instanceof Error ? error.message : 'Could not prepare that preview.');
    } finally {
      if (operation.current === controller) { operation.current = undefined; setBusy(false); }
    }
  };
  const confirmLive = (delivery: ObserverDelivery, text: string, signal: AbortSignal) => {
    if (signal.aborted || current.current.delivery !== delivery) return 'Review the current preview on screen.';
    const command = observerCommand(text);
    if (command === 'send' && !observerDeliveryNeedsScreen(delivery)) return confirm(delivery);
    if (command === 'cancel') return cancel();
    return 'Use Send follow-up or Cancel message on screen.';
  };
  const ask = async (text: string, provider: AgentProvider, selection: ModelSelection = {},
    afterReadback?: (enableConfirmation: () => void) => void): Promise<string | null> => {
    text = text.trim();
    if (!text || text.length > 8000 || operation.current || sending.current) return '';
    const command = observerCommand(text);
    if (command === 'stop') return 'Stopped listening.';
    if (command === 'send') {
      const delivery = current.current.delivery;
      return afterReadback && delivery && (delivery.readbackPending || observerDeliveryNeedsScreen(delivery)) ? null : confirm();
    }
    if (command === 'approve' || command === 'deny' || command === 'correct' || command === 'cancel-turn') return confirmAction({ command });
    if (command === 'cancel') return cancel();
    if (command === 'check') return check();
    const offset = command === 'more' ? current.current.nextOffset ?? 0 : 0;
    if (command !== 'more') pageFocus.current = text;
    const controller = operation.current = new AbortController();
    const owner = ++generation.current;
    const history = current.current.messages.slice(-6).map(({ role, text }) => ({ role, text: text.slice(0, 4000) }));
    const pending = current.current.delivery && !current.current.delivery.attempted
      ? { machineId: current.current.delivery.machineId, sessionId: current.current.delivery.sessionId, text: current.current.delivery.text } : undefined;
    edit(text); setBusy(true); setError(undefined);
    try {
      const response = await fetch('/api/observer', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, provider, ...selection, offset, focus: pageFocus.current, history, pending: pending?.text.trim() ? pending : undefined }), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(70_000)]) });
      const result = await response.json() as ObserverResult & { error?: string };
      if (!response.ok) throw new Error(result.error || 'Deputy could not answer. Retry your question.');
      if (!observerAnswerSchema.safeParse({ answer: result.answer, mentions: result.mentions, proposal: result.proposal, action: result.action }).success) throw new Error('Deputy returned an invalid answer.');
      if (controller.signal.aborted || owner !== generation.current) return '';
      let speech: string | null = result.answer;
      if (result.proposal || result.action) {
        const preview = await stage(result, controller.signal, containsCyrillic(text, result.answer), Boolean(afterReadback));
        if (controller.signal.aborted || owner !== generation.current) return '';
        if (preview?.delivery) {
          const { delivery } = preview;
          const { title, mode, text: message } = delivery;
          speech = observerDeliveryNeedsScreen(delivery) ? null
            : `${result.answer} ${title}. ${mode} mode. ${message} Say Send it to confirm, or Cancel.`;
          if (speech !== null) afterReadback?.(() => {
            if (current.current.delivery === delivery) saveDelivery({ ...delivery, readbackPending: undefined });
          });
        } else if (preview?.action) {
          const { action } = preview;
          speech += ` ${observerActionSpeech(action)}`;
          afterReadback?.(() => {
            if (current.current.actionPreview === action) saveAction({ ...action, readbackPending: undefined });
          });
        }
        if (result.action?.kind === 'build-and-restart' || result.action?.kind === 'new-session') speech = '';
      }
      const source = afterReadback ? 'voice' : 'text';
      append({ role: 'user', text, source }); append({ role: 'assistant', text: result.answer, result, source });
      setNextOffset(result.nextOffset); current.current.nextOffset = result.nextOffset; edit('');
      return speech;
    } catch (error) {
      if (controller.signal.aborted || owner !== generation.current) return '';
      const message = error instanceof Error ? error.message : 'Deputy could not answer. Retry your question.';
      setError(message); return message;
    } finally {
      if (operation.current === controller) { operation.current = undefined; setBusy(false); }
    }
  };
  return { draft, edit, messages, delivery, editDelivery, actionPreview, confirmAction, busy, error, nextOffset,
    ask, confirm, cancel, check, stageLive, confirmLive, append, reviewPermission };
}
