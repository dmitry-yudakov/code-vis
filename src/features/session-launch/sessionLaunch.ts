import type { AgentExecution, AgentMode, AgentProvider, AgentRole, GlobalInstructionsChoice, ModelSelection, PublicSession } from '@/shared/types';
import { MAX_MESSAGE_TEXT_CHARS } from '@/shared/limits';
import type { PreparedCodeAiContext } from '@/shared/codeAiSession';
import type { TextFile } from '@/shared/textFiles';
import { validateTextFiles } from '@/shared/textFiles';
import { machineApiPath } from '@/features/machines/routes';
import { launchInstructions } from '@/features/shell/devicePreferences';

export interface LaunchSettings {
  machineId: string;
  projectId?: string;
  checkoutId?: string;
  existingWorktreeId?: string;
  execution: AgentExecution;
  checkoutMode: 'current' | 'worktree';
  waitForCheckout?: boolean;
  allowAgentArchive?: boolean;
  provider: AgentProvider;
  role?: AgentRole;
  mode: AgentMode;
  source?: Pick<PublicSession, 'id' | 'repositories'> & { context?: string; replaceView?: boolean };
  /** Remember the device choice; filter unsupported choices only at the wire/UI boundary. */
  instructions?: GlobalInstructionsChoice;
  modelSelection: ModelSelection;
  codeai?: PreparedCodeAiContext;
}
export interface LaunchContent {
  text: string;
  images: Array<{ dataUrl: string }>;
  files: TextFile[];
  reportIds: string[];
}
export interface SessionCreation {
  settings: LaunchSettings;
  creationRequestId: string;
  session?: PublicSession;
}
export interface LaunchAttempt extends SessionCreation {
  content: LaunchContent;
  messageId: string;
  messageAttempted?: boolean;
}
export class LaunchFailure extends Error {
  constructor(message: string, public readonly editable: boolean, public readonly uncertain = false,
    public readonly worktreeConflict?: unknown) { super(message); }
}
export interface LaunchResult { session: PublicSession; started: boolean; queued?: boolean; runId?: string }

export async function createLaunchSession(attempt: SessionCreation, localMachineId: string,
  request: typeof fetch = fetch, onCreated?: (session: PublicSession) => void): Promise<PublicSession> {
  const { settings } = attempt;
  const creating = !attempt.session;
  if (!attempt.session) {
    const instructions = launchInstructions(settings.instructions, settings.execution, settings.provider);
    let response: Response;
    try {
      response = await request(settings.codeai ? '/api/codeai-session' : machineApiPath('/api/sessions', settings.machineId, localMachineId), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings.codeai ? {
          action: 'create', preparedContext: settings.codeai, provider: settings.provider, role: settings.role, instructions,
          ...(settings.allowAgentArchive ? { allowAgentArchive: true } : {}),
          checkoutMode: settings.checkoutMode, creationRequestId: attempt.creationRequestId,
        } : { ...(settings.source ? { sourceSessionId: settings.source.id }
          : { projectId: settings.projectId, existingWorktreeId: settings.existingWorktreeId, checkoutId: settings.projectId ? undefined : settings.checkoutId }),
          provider: settings.provider, role: settings.role, instructions, execution: settings.execution,
          ...(settings.allowAgentArchive ? { allowAgentArchive: true } : {}),
          checkoutMode: settings.checkoutMode, creationRequestId: attempt.creationRequestId }),
      });
    } catch { throw new LaunchFailure('Creation status is unknown. Retry keeps this exact request.', false, true); }
    const data = await response.json().catch(() => ({})) as { session?: PublicSession; error?: string; creationState?: string; worktreeConflict?: unknown };
    if (response.status === 400 && data.creationState === undefined && !settings.codeai && settings.checkoutMode === 'current'
      && data.error === 'Choose valid session settings. Worktree creation requires one source repository and a creation request UUID.') {
      throw new LaunchFailure('This executor does not support durable session creation. Update CodeAI on that machine before starting this session.', true);
    }
    if (!response.ok || !data.session) throw new LaunchFailure(data.error || 'Could not create the session.', data.creationState === 'none', data.creationState !== 'none', data.worktreeConflict);
    attempt.session = data.session;
  }
  const session = attempt.session;
  if (settings.existingWorktreeId && (session.worktree?.id !== settings.existingWorktreeId || session.projectId !== settings.projectId)) {
    throw new LaunchFailure('The executor created a session in a different checkout. The first message was held. Discard setup and update CodeAI on that machine.', true);
  }
  if (creating) onCreated?.(session);
  if (session.archivedAt) throw new LaunchFailure('This session is archived. Open it in Archived to restore it, or clear setup.', true);
  if (session.benchedAt) throw new LaunchFailure('This session is benched. Resume it from Arena, or clear setup.', true);
  return session;
}

/** Explicit captured target throughout. Never reads or selects the open conversation. */
export async function launchSession(attempt: LaunchAttempt, localMachineId: string,
  request: typeof fetch = fetch, onCreated?: (session: PublicSession) => void): Promise<LaunchResult> {
  const { settings, content } = attempt;
  const instruction = content.text.trim();
  if (!instruction) throw new LaunchFailure('Enter a first message.', true);
  const text = settings.source?.context ? instruction + '\n\n' + settings.source.context : instruction;
  if (text.length > MAX_MESSAGE_TEXT_CHARS) throw new LaunchFailure('Shorten the first message or its continuation context before starting.', true);
  validateTextFiles(content.files);
  const payloadBytes = new TextEncoder().encode(JSON.stringify({ ...content, text, settings,
    sessionId: '00000000-0000-0000-0000-000000000000', participantId: '00000000-0000-0000-0000-000000000000', messageId: attempt.messageId })).length;
  if (payloadBytes > 5_999_000) throw new LaunchFailure('The complete message is too large. Remove evidence before starting.', true);

  const api = (path: string) => machineApiPath(path, settings.machineId, localMachineId);
  const session = await createLaunchSession(attempt, localMachineId, request, onCreated);
  if (!session.repositories.some((binding) => binding.role === 'primary')) {
    throw new LaunchFailure('The session was created. Choose a repository in it before sending an instruction.', true);
  }
  const reconcile = async (): Promise<PublicSession | undefined> => {
    const response = await request(api(`/api/sessions/${encodeURIComponent(session.id)}`), { cache: 'no-store' });
    const data = await response.json() as { session?: PublicSession };
    if (!response.ok || !data.session) throw new Error('Could not read the saved session.');
    return data.session.messages.some((message) => message.id === attempt.messageId && message.role === 'user') ? data.session : undefined;
  };
  if (attempt.messageAttempted) {
    try { const saved = await reconcile(); if (saved) return { session: saved, started: true }; }
    catch { throw new LaunchFailure('Could not confirm delivery. Retry checks the same session and message.', false, true); }
  }
  attempt.messageAttempted = true;
  let response: Response | undefined;
  try {
    response = await request(api('/api/agent/message'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, messageId: attempt.messageId, participantId: session.primaryAgentId,
        text, mode: settings.mode, ...settings.modelSelection, ...(settings.waitForCheckout ? { waitForCheckout: true } : {}), diagramAttachments: [],
        reportAttachments: content.reportIds.map((reportId) => ({ reportId })), imageAttachments: content.images, ...(content.files.length ? { fileAttachments: content.files } : {}) }),
    });
    const runId = response.headers.get('X-CodeAI-Run-Id');
    if (response.ok && runId) {
      // Detach the response only. The server-owned run continues independently of its subscribers.
      await response.body?.cancel().catch(() => undefined);
      return { session, started: true, runId, queued: response.headers.get('X-CodeAI-Run-State') === 'queued' };
    }
    if (response.ok) {
      // Older executors have a live NDJSON response but no acceptance header. Never wait for it.
      await response.body?.cancel().catch(() => undefined);
      const saved = await reconcile();
      if (saved) return { session: saved, started: true };
      throw new LaunchFailure('Delivery status is unknown. Retry checks the same message.', false, true);
    }
    const data = await response.json().catch(() => ({})) as { error?: string; activeRun?: unknown };
    const saved = await reconcile();
    if (saved) return { session: saved, started: true };
    if (data.activeRun) throw new LaunchFailure('The original turn may still be accepting this message. Retry keeps its UUID and checks delivery.', false, true);
    if (!response.ok) throw new LaunchFailure(data.error || 'The first message was not accepted. Your session and draft are kept.', true);
  } catch (error) {
    if (error instanceof LaunchFailure) throw error;
    try { const saved = await reconcile(); if (saved) return { session: saved, started: true }; } catch { /* keep frozen */ }
  }
  throw new LaunchFailure('Delivery status is unknown. Retry checks the same message; do not create another session.', false, true);
}
