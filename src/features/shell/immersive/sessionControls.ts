import type { PendingPermission } from '@/features/agents/toolActivity';
import type { SessionLaunchMode } from '@/shared/agentModes';
import type { ImmersiveReportSummary } from '@/shared/immersiveReport';
import type { AgentMode, AgentProvider, ArenaMachineSnapshot, CheckoutSummary } from '@/shared/types';
import type { TurnCheckpointControls } from '@/features/conversation/useTurnCheckpoint';

export interface PermissionTarget extends PendingPermission {
  machineId: string;
  sessionId: string;
  runId: string;
  sessionTitle: string;
  machineLabel: string;
  agentLabel: string;
}

export function permissionKey(target: Pick<PermissionTarget, 'machineId' | 'sessionId' | 'runId' | 'requestId'>): string {
  return JSON.stringify([target.machineId, target.sessionId, target.runId, target.requestId]);
}

/**
 * Route an inbound permission request into the review once, when its key first resolves to a
 * pending request. The Arena poll rebuilds the permission array every two seconds; re-applying
 * would drop the reviewer back to the first page of a command they are still reading. A different
 * key applies again, and clearing the route re-arms the same key for a later visit.
 */
export function permissionRequestUpdate(applied: string | undefined, requestedKey: string | undefined, resolved: boolean): { applied?: string; apply: boolean } {
  if (!requestedKey) return { apply: false };
  if (!resolved) return { applied, apply: false };
  return { applied: requestedKey, apply: applied !== requestedKey };
}

export interface PermissionResult {
  pending: boolean;
  message: string;
  retryable?: boolean;
}

export interface SessionCreation {
  checkoutId?: string;
  checkoutMode?: 'current' | 'worktree';
  machineId: string;
  projectId?: string;
  provider: AgentProvider;
  mode: SessionLaunchMode;
}

/**
 * Where a deliberate capture went: pending in the session that was active when it was taken and
 * still is, pending in a session the user has since left, or only saved.
 */
export type ImmersiveReportPlacement = 'active' | 'attached' | 'saved';

/** The shared report owner as the headset sees it; present only in CodeAI's own project. */
export interface ImmersiveReportControls {
  projectId: string;
  reports: ImmersiveReportSummary[];
  loading: boolean;
  error?: string;
  /** Report ids pending for the active session's next message. */
  pendingIds: string[];
  /** False without an active session, or while the pending list is full. */
  canAttach: boolean;
  onRefresh(): void;
  onAttach(id: string): void;
  onRemove(id: string): void;
}

/** Build & restart as the headset sees it; present only where this server can do it (Story 64). */
export interface ImmersiveCodeAiControls {
  status: string;
  confirmation: string;
  confirming: boolean;
  canRequest: boolean;
  onAsk(): void;
  onConfirm(): void;
  onCancelRestart?(): void;
  onDismiss(): void;
}

export interface ImmersiveSessionControls {
  repositoryContext?: string;
  machines: ArenaMachineSnapshot[];
  machineId?: string;
  sessionId?: string;
  sessionTitle?: string;
  /** The open session's project; New session opens in it, and so with its repositories. */
  projectId?: string;
  creating: boolean;
  creationError?: string;
  status: string;
  permissions: PermissionTarget[];
  results: Record<string, PermissionResult>;
  online: boolean;
  checkouts: CheckoutSummary[];
  needsRepository: boolean;
  canAttach: boolean;
  canCancel: boolean;
  cancelKey?: string;
  /** False while the open session has a live turn, or its machine is offline. */
  canArchive: boolean;
  canRetry: boolean;
  requestedPermissionKey?: string;
  reports?: ImmersiveReportControls;
  codeai?: ImmersiveCodeAiControls;
  recovery?: TurnCheckpointControls;
  /** This device's last choices; New session opens at them when the machine can run them. */
  preferredProvider?: AgentProvider;
  preferredMode?: AgentMode;
  onNewSetup?(): void;
  onCodeAiSetup?(): void;
  codeAiSetupStatus?: string;
  onRefreshCodeAiSetup?(): void;
  onCreate(input: SessionCreation): Promise<boolean>;
  onAttach(checkoutId: string): Promise<void>;
  onDecide(target: PermissionTarget, decision: 'allow' | 'deny'): void;
  onRefresh(): void;
  onCancel(): void;
  /** Archives the session open when the controls were built; resolves true once it is archived. */
  onArchive(): Promise<boolean>;
  onRetry(): void;
  onReturn?(): void;
  onRevoke(): void;
}

export const SESSION_ACTIONS = {
  tools: 'Session tools', back: 'Back', launcher: 'New session', machine: 'Machine', project: 'Project',
  provider: 'Provider', mode: 'Mode', create: 'Write first message',
  'checkout-mode': 'Checkout choice', 'creation-repository': 'Source repository',
  checkout: 'Repository', attach: 'Attach primary', permissions: 'Permissions',
  previous: 'Previous request', next: 'Next request', older: 'Previous details', newer: 'More details',
  allow: 'Allow', deny: 'Deny', refresh: 'Refresh status', cancel: 'Cancel run', retry: 'Retry instruction', return: 'Return to prior session',
  archive: 'Archive session', 'confirm-archive': 'Confirm archive',
  undo: 'Undo this turn', 'confirm-undo': 'Confirm Undo', 'keep-changes': 'Keep changes',
  revoke: 'Forget this device', 'confirm-revoke': 'Confirm forget',
  reports: 'Reports', 'previous-report': 'Previous report', 'next-report': 'Next report',
  'attach-report': 'Attach report', 'remove-report': 'Remove report',
  'new-codeai': 'New CodeAI session', codeai: 'CodeAI', 'build-restart': 'Build & restart', 'confirm-build-restart': 'Confirm build & restart',
  'cancel-restart': 'Cancel restart',
} as const;
export type SessionActionName = keyof typeof SESSION_ACTIONS;
export type SessionAction = `session:${SessionActionName}`;
