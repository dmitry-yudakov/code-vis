import { getConfig } from '@/server/config';
import path from 'node:path';
import type {
  AgentEvent, AgentExecution, AgentMode, RunDescriptor, RunDiscovery, RunOutcome, RunPermissionSummary, RunState, SteerTurn,
} from '@/shared/types';
import { changesCheckout } from '@/shared/agentModes';
import { CLEANUP_UNCONFIRMED_LABEL } from '@/shared/types';
import { boundedDisplay, type TurnRecord } from '@/shared/turnActivity';
import type { WorktreeCreationConflict } from '@/shared/worktreeCreation';
import type { PermissionBroker } from './permissionBroker';

export type PermissionDecisionOutcome = 'accepted' | 'unknown-run' | 'unknown-request';
export type RunCancelOutcome = 'accepted' | 'unknown-run' | 'started' | 'failed';
export type RunAccess = 'read' | 'write';
export type RunModeOutcome = { ok: true } | { ok: false; status: number; error: string };
type RunNowOutcome = { ok: true; queued: boolean } | Extract<RunModeOutcome, { ok: false }>;
type QueuedSteer = (activeRunId: string, expectedText: string, steer: SteerTurn) => Promise<RunModeOutcome>;

/** How long a finished run stays directly replayable after its result becomes canonical. */
const RETENTION_MS = 300_000;
export const MAX_QUEUED_RUNS = 32;
/** Replay bound. Tool activity and status are droppable; permissions and errors never are. */
const MAX_TRANSCRIPT = 1_000;
const DROPPABLE = new Set(['tool-activity', 'status']);

interface RunRecord {
  runId: string;
  sessionId: string;
  participantId: string;
  providerKey: string;
  checkoutId: string;
  checkoutPath?: string;
  access: RunAccess;
  queueIfBusy?: boolean;
  waitForCheckout?: boolean;
  skipArchiveWait?: true;
  saveRunNow?(): Promise<void>;
  blockedBySessions: Set<string>;
  provisionalBlockers: Set<string>;
  editQueued?(text: string, expectedText: string): Promise<void>;
  queueMutation?: Promise<void>;
  steerQueued?: QueuedSteer;
  steer?: SteerTurn;
  steering?: Promise<RunModeOutcome>;
  execution?: AgentExecution;
  mode?: AgentMode;
  changeMode?(mode: AgentMode): Promise<RunModeOutcome>;
  modeChange?: Promise<RunModeOutcome>;
  /** Resume the existing execute promise after upgrading its checkout access. */
  resumeAccess?(): void;
  state: RunState;
  enqueuedAt: number;
  startedAt?: number;
  finishedAt?: number;
  activated: boolean;
  cancelling: boolean;
  cancelBlocked: boolean;
  cancelPromise?: Promise<RunCancelOutcome>;
  cancel(): void;
  suspend?(cancel?: AbortSignal): Promise<void>;
  cancelQueued?(): Promise<void>;
  execute?(): Promise<void>;
  permissions?: PermissionBroker;
  pendingPermissions: Map<string, RunPermissionSummary>;
  status?: string;
  outcome?: RunOutcome;
  /** Required events and bounded display history; replaceable snapshots have separate slots. */
  transcript: AgentEvent[];
  deltaText: string;
  turn?: TurnRecord;
  contextUsage?: Extract<AgentEvent, { type: 'context-usage' }>;
  /** Full live review is separate from the compact Arena summaries and durable display budgets. */
  liveReviews?: Map<string, Extract<AgentEvent, { type: 'permission-request' }>>;
  subscribers: Map<string, (event: AgentEvent) => void>;
  lastQueuePosition?: number;
  completion: Promise<void>;
  resolveCompletion(): void;
}

export interface RunAttachment {
  runId: string;
  attachmentId: string;
  replay: AgentEvent[];
  finished: boolean;
}

export type RunReservation =
  | { accepted: true; runId: string }
  | { accepted: false; reason: 'queue-full' }
  | { accepted: false; reason: 'maintenance' }
  | { accepted: false; reason: 'session-archiving' }
  | { accepted: false; reason: 'session-conflict' | 'provider-conflict'; activeRun: RunDescriptor };

export type MaintenanceAdmission = 'acquired' | 'held' | 'live-runs';
export type WorktreeAdmissionConflict = Omit<WorktreeCreationConflict, 'machineId' | 'sourceCheckoutId'>;
type ScopeAdmission = { acquired: true } | { acquired: false; conflict: WorktreeAdmissionConflict };
interface CheckoutScopeProof {
  root: string; registered: string[]; independent?: string[];
  /** Freshly verified exact checkout roots; creation never changes their files or indices. */
  concurrentTurnRoots?: string[];
}
export interface WorktreeCreationLease {
  token: symbol;
  acquireScopes(paths: string[], proof?: CheckoutScopeProof): ScopeAdmission;
  release(): void;
}

/** What CodeAI's own build-and-restart needs from the scheduler (Story 64). */
export interface MaintenanceLease {
  acquireMaintenance(): MaintenanceAdmission;
  releaseMaintenance(): void;
  beginDrain?(): MaintenanceAdmission;
  drain?(cancel?: AbortSignal): Promise<string[]>;
}

export interface ReserveRunInput {
  runId: string;
  sessionId: string;
  participantId: string;
  providerKey: string;
  checkoutId: string;
  checkoutPath?: string;
  access: RunAccess;
  /** Keep exclusive checkout scheduling even when this turn uses a read-only mode. */
  waitForCheckout?: boolean;
  /** Earlier saved conversations on overlapping primary checkouts, including idle sessions. */
  blockedBySessions?: string[];
  queueIfBusy?: boolean;
  execution?: AgentExecution;
  mode?: AgentMode;
  changeMode?(mode: AgentMode): Promise<RunModeOutcome>;
  cancel(): void;
  suspend?(cancel?: AbortSignal): Promise<void>;
}

function deferred(): { promise: Promise<void>; resolve(): void } {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => { resolve = complete; });
  return { promise, resolve };
}

/**
 * Owns machine-local admission, checkout locks, and the lifetime of agent runs. A browser that
 * reloads mid-run only detaches its stream; provider execution and queued work continue here.
 */
export class RunRegistry implements MaintenanceLease {
  private readonly checkoutReaders = new Map<symbol, { path: string; creationCompatible: boolean }>();
  private readonly checkoutWriters = new Map<symbol, string>();
  private maintenance = false;
  /** A cancelled drain restores the same queue, including exactly which sessions each idea awaited. */
  private readonly drainBlockers = new Map<string, Set<string>>();
  private excludeMaintenanceReads = false;
  private creation?: { token: symbol; paths: string[]; proof?: CheckoutScopeProof };
  private readonly archivingSessions = new Set<string>();
  private readonly liveByRunId = new Map<string, RunRecord>();
  private readonly recentByRunId = new Map<string, RunRecord>();
  private readonly queue: string[] = [];
  private readonly changeListeners = new Set<() => void>();
  private expiryTimer?: ReturnType<typeof setTimeout>;

  /** Workspace discovery observes descriptor changes, independently of per-run transcript streams. */
  subscribeChanges(listener: () => void): () => void {
    this.changeListeners.add(listener);
    this.scheduleExpiry();
    return () => {
      this.changeListeners.delete(listener);
      if (!this.changeListeners.size && this.expiryTimer) clearTimeout(this.expiryTimer);
    };
  }

  private notifyChanges(): void {
    this.scheduleExpiry();
    for (const listener of this.changeListeners) {
      try { listener(); } catch { /* Presentation cannot affect execution ownership. */ }
    }
  }

  private scheduleExpiry(): void {
    if (this.expiryTimer) clearTimeout(this.expiryTimer);
    this.expiryTimer = undefined;
    if (!this.changeListeners.size || !this.recentByRunId.size) return;
    let next = Infinity;
    for (const run of this.recentByRunId.values()) next = Math.min(next, run.finishedAt! + RETENTION_MS + 1);
    this.expiryTimer = setTimeout(() => { this.evictExpired(); this.scheduleExpiry(); }, Math.max(1, next - Date.now()));
    this.expiryTimer.unref?.();
  }

  constructor(private readonly maxConcurrentRuns = 2) {
    if (!Number.isSafeInteger(maxConcurrentRuns) || maxConcurrentRuns < 1 || maxConcurrentRuns > 8) {
      throw new Error('maxConcurrentRuns must be an integer between 1 and 8');
    }
  }

  /** Protect a helper's bind source from an Agent in an enclosing checkout renaming it.
   * An existing writer at the exact root cannot rename its own mounted root; UI Git reads
   * can still observe that checkout while it runs. New overlapping writers wait for this read.
   * Only actual read-only operations are creation-compatible; a writable Docker worker retains
   * an incompatible lease even though its common Git root is mounted read-only.
   */
  acquireCheckoutRead(checkoutPath: string, writeLease?: symbol, creationCompatible = false): (() => void) | undefined {
    if (this.maintenance && this.excludeMaintenanceReads) return undefined;
    if (this.creation && this.creation.token !== writeLease && this.creationContains(checkoutPath)
      && !(creationCompatible && this.creationReaderCompatible(this.creation.proof, checkoutPath))) return undefined;
    if ([...this.checkoutWriters.entries()].some(([token, writer]) => token !== writeLease && pathsOverlap(writer, checkoutPath))) return undefined;
    if ([...this.liveByRunId.values()].some((run) => run.access === 'write'
      && (run.state === 'running' || run.state === 'needs-you') && run.checkoutPath
      && run.checkoutPath !== checkoutPath && pathContains(run.checkoutPath, checkoutPath))) return undefined;
    const token = Symbol();
    this.checkoutReaders.set(token, { path: checkoutPath, creationCompatible });
    return () => {
      this.checkoutReaders.delete(token);
      this.schedule();
      // The scheduler publishes starts. Maintenance also needs release notifications to drain leases.
      if (!creationCompatible || this.maintenance) this.notifyChanges();
    };
  }

  /** Recovery cannot reorder runnable accepted work. Ideas waiting for session archives yield. */
  acquireCheckoutWrite(checkoutPath: string): ((() => void) & { token: symbol }) | undefined {
    if (this.maintenance
      || this.creationContains(checkoutPath)
      || [...this.checkoutReaders.values()].some((held) => pathsOverlap(held.path, checkoutPath))
      || [...this.checkoutWriters.values()].some((held) => pathsOverlap(held, checkoutPath))
      || [...this.liveByRunId.values()].some((run) => this.sessionHead(run.sessionId) === run && !run.blockedBySessions.size && (run.checkoutPath
        ? pathsOverlap(run.checkoutPath, checkoutPath) : run.access === 'write'))) return undefined;
    const token = Symbol();
    this.checkoutWriters.set(token, checkoutPath);
    return Object.assign(() => { this.checkoutWriters.delete(token); this.schedule(); this.notifyChanges(); }, { token });
  }

  /**
   * Atomically claims the session/provider identity before the durable message append. Reserved
   * records are not discoverable or runnable until `activate` confirms that append succeeded.
   */
  reserve(input: ReserveRunInput, restartRecovery = false): RunReservation {
    this.evictExpired();
    if (this.maintenance && !restartRecovery) return { accepted: false, reason: 'maintenance' };
    if (this.archivingSessions.has(input.sessionId)) return { accepted: false, reason: 'session-archiving' };
    const sessionConflict = this.sessionHead(input.sessionId);
    if (sessionConflict && (!input.queueIfBusy || input.waitForCheckout)) {
      return { accepted: false, reason: 'session-conflict', activeRun: this.descriptor(sessionConflict) };
    }
    const providerConflict = [...this.liveByRunId.values()].find((run) => run.providerKey === input.providerKey && run.sessionId !== input.sessionId);
    if (providerConflict) {
      return { accepted: false, reason: 'provider-conflict', activeRun: this.descriptor(providerConflict) };
    }
    // Reserved records are already waiting work even before their canonical append finishes. Count
    // them with activated queue entries instead of inferring the queue from machine capacity: a
    // checkout lock can leave capacity idle while all 32 waiting places are still occupied.
    const waiting = [...this.liveByRunId.values()].filter((run) => run.state === 'queued').length;
    // Startup holds dispatch while restoring ownership. Previously running entries also look
    // queued here, so reserve room for the eight supported executing slots as well as the queue.
    if (waiting >= MAX_QUEUED_RUNS + (restartRecovery ? 8 : 0)) return { accepted: false, reason: 'queue-full' };

    const completion = deferred();
    const originalBlockers = restartRecovery ? this.drainBlockers.get(input.runId) : undefined;
    const blockedBySessions = new Set(originalBlockers ?? input.blockedBySessions);
    this.recentByRunId.delete(input.runId);
    const provisionalBlockers = new Set<string>();
    if (input.waitForCheckout && !originalBlockers) {
      for (const earlier of this.liveByRunId.values()) {
        if (!sameCheckout(input, earlier)) continue;
        if (!earlier.activated && !blockedBySessions.has(earlier.sessionId)) provisionalBlockers.add(earlier.sessionId);
        blockedBySessions.add(earlier.sessionId);
      }
    }
    this.liveByRunId.set(input.runId, {
      ...input,
      blockedBySessions,
      provisionalBlockers,
      access: input.waitForCheckout ? 'write' : input.access,
      state: 'queued',
      enqueuedAt: Date.now(),
      activated: false,
      cancelling: false,
      cancelBlocked: false,
      pendingPermissions: new Map(),
      transcript: [],
      deltaText: '',
      subscribers: new Map(),
      completion: completion.promise,
      resolveCompletion: completion.resolve,
    });
    return { accepted: true, runId: input.runId };
  }

  /**
   * Held while CodeAI builds a release of itself and may stop this server. Granted only when no
   * run is reserved, queued, or live, and in the same synchronous step, so no turn can slip in
   * between the check and the grant; while held, every reservation is refused. The holder releases
   * it when the build fails; otherwise the process holding it ends.
   */
  acquireMaintenance(): MaintenanceAdmission {
    if (this.maintenance) return 'held';
    if (this.creation || this.liveByRunId.size || this.archivingSessions.size || this.checkoutWriters.size || this.checkoutReaders.size) return 'live-runs';
    this.maintenance = true;
    this.excludeMaintenanceReads = true;
    return 'acquired';
  }

  holdStartupRecovery(): MaintenanceAdmission {
    const admission = this.acquireMaintenance();
    if (admission === 'acquired') this.excludeMaintenanceReads = false;
    return admission;
  }

  releaseMaintenance(): void {
    this.drainBlockers.clear();
    this.maintenance = false;
    this.excludeMaintenanceReads = false;
    this.schedule();
  }

  /** Close admission and queue dispatch atomically, retaining ownership until cleanup ends. */
  beginDrain(): MaintenanceAdmission {
    if (this.maintenance) return 'held';
    if (this.creation || this.archivingSessions.size || [...this.liveByRunId.values()].some(run => !run.suspend)) return 'live-runs';
    this.maintenance = true;
    this.excludeMaintenanceReads = false; // Current turns still need read leases for checkpoint finalization.
    return 'acquired';
  }

  async drain(cancel?: AbortSignal): Promise<string[]> {
    if (!this.maintenance) throw new Error('Maintenance must own admission before draining.');
    // Admission and dispatch are closed. Include reservations whose durable append is in flight.
    const runs = [...this.liveByRunId.values()];
    while (runs.some(run => !run.activated && this.liveByRunId.has(run.runId))) {
      if (cancel?.aborted) return [];
      await this.nextChange(cancel);
    }
    await Promise.all(runs.map(async run => {
      await run.queueMutation;
      await run.steering;
      await run.modeChange;
      await run.cancelPromise;
      if (this.liveByRunId.get(run.runId) === run) await run.suspend!(cancel);
    }));
    while (!cancel?.aborted && (this.liveByRunId.size || this.checkoutReaders.size || this.checkoutWriters.size)) {
      await this.nextChange(cancel);
    }
    this.excludeMaintenanceReads = !cancel?.aborted;
    for (const run of runs) {
      if (run.waitForCheckout && run.outcome === 'suspended') this.drainBlockers.set(run.runId, run.blockedBySessions);
    }
    return runs.filter(run => run.outcome === 'suspended').map(run => run.runId);
  }

  private nextChange(cancel?: AbortSignal): Promise<void> {
    return new Promise(resolve => {
      const wake = () => {
        this.changeListeners.delete(wake);
        cancel?.removeEventListener('abort', wake);
        resolve();
      };
      this.changeListeners.add(wake);
      cancel?.addEventListener('abort', wake, { once: true });
    });
  }

  /** Reserve journal mutation before reading dependencies, then grant all affected scopes atomically.
   * The reservation excludes restart/other creation, but unrelated turns and recovery keep running. */
  acquireWorktreeCreation(): { acquired: true; lease: WorktreeCreationLease } | { acquired: false; conflict: WorktreeAdmissionConflict } {
    if (this.maintenance) return { acquired: false, conflict: { kind: 'maintenance' } };
    if (this.creation) return { acquired: false, conflict: { kind: 'creation' } };
    const creation: NonNullable<RunRegistry['creation']> = { token: Symbol(), paths: [] };
    this.creation = creation;
    return { acquired: true, lease: {
      token: creation.token,
      acquireScopes: (paths, proof) => {
        if (this.creation !== creation || creation.paths.length || !paths.length) throw new Error('Invalid worktree scope grant');
        const overlaps = (held: string) => paths.some((target) => pathsOverlap(held, target));
        const conflicts = (held: string) => overlaps(held) || unknownCheckoutPath(proof, held);
        const runs = [...this.liveByRunId.values()].filter((run) => {
          if (run.blockedBySessions.size || this.sessionHead(run.sessionId)?.blockedBySessions.size) return false;
          const compatible = run.checkoutPath && proof?.concurrentTurnRoots?.includes(run.checkoutPath)
            && !(run.execution === 'docker' && run.access === 'write');
          return !compatible && (!run.checkoutPath || conflicts(run.checkoutPath));
        });
        if (runs.length) return { acquired: false, conflict: { kind: 'turn', blockingTurns: runs.slice(0, 8).map((run) => ({
          sessionId: run.sessionId, ...(run.activated ? { runId: run.runId } : {}),
          state: run.activated ? run.state as 'queued' | 'running' | 'needs-you' : 'preparing',
        })), ...(runs.length > 8 ? { additionalTurns: runs.length - 8 } : {}) } };
        if ([...this.checkoutWriters.values()].some(conflicts)) return { acquired: false, conflict: { kind: 'recovery' } };
        if ([...this.checkoutReaders.values()].some((reader) => conflicts(reader.path)
          && !(reader.creationCompatible && this.creationReaderCompatible(proof, reader.path)))) {
          return { acquired: false, conflict: { kind: 'git-read' } };
        }
        creation.paths = [...new Set(paths)];
        if (proof) creation.proof = { root: proof.root, registered: [...proof.registered],
          ...(proof.independent ? { independent: [...proof.independent] } : {}),
          ...(proof.concurrentTurnRoots ? { concurrentTurnRoots: [...proof.concurrentTurnRoots] } : {}) };
        return { acquired: true };
      },
      release: () => { if (this.creation === creation) { this.creation = undefined; this.schedule(); } },
    } };
  }

  /** Claims only this session until its durable archive move finishes. Admission and acquisition
   * are synchronous, so a reserved turn and an archive cannot pass each other during file I/O. */
  acquireSessionArchive(sessionId: string): (() => void) | undefined {
    if (this.maintenance || this.archivingSessions.has(sessionId) || this.hasLiveSession(sessionId)) return undefined;
    this.archivingSessions.add(sessionId);
    return () => { this.archivingSessions.delete(sessionId); };
  }

  /** Makes a successfully appended reservation runnable and schedules it when eligible. */
  activate(runId: string, input: {
    execute(): Promise<void>;
    cancelQueued(): Promise<void>;
    saveRunNow?(): Promise<void>;
    editQueued?(text: string, expectedText: string): Promise<void>;
    steerQueued?: QueuedSteer;
  }): boolean {
    const run = this.liveByRunId.get(runId);
    if (!run || run.activated) return false;
    run.activated = true;
    run.execute = input.execute;
    run.cancelQueued = input.cancelQueued;
    run.saveRunNow = input.saveRunNow;
    run.editQueued = input.editQueued;
    run.steerQueued = input.steerQueued;
    for (const other of this.liveByRunId.values()) other.provisionalBlockers.delete(run.sessionId);
    this.queue.push(runId);
    this.schedule();
    this.notifyChanges();
    return true;
  }

  /** Releases a reservation whose canonical append failed. */
  release(runId: string): boolean {
    const run = this.liveByRunId.get(runId);
    if (!run || run.activated) return false;
    this.liveByRunId.delete(runId);
    let hasEarlierReservation = false;
    for (const other of this.liveByRunId.values()) {
      if (!hasEarlierReservation && other.provisionalBlockers.delete(run.sessionId) && other.blockedBySessions.delete(run.sessionId)) {
        other.lastQueuePosition = undefined;
      }
      if (other.sessionId === run.sessionId) hasEarlierReservation = true;
    }
    run.resolveCompletion();
    this.schedule();
    this.notifyChanges();
    return true;
  }

  /**
   * Compatibility helper for focused registry/route tests. It starts immediately and never queues;
   * production admission uses reserve/activate so canonical persistence brackets the scheduler.
   */
  start(input: {
    runId: string;
    sessionId: string;
    participantId: string;
    cancel(): void;
    providerKey?: string;
    checkoutId?: string;
    access?: RunAccess;
  }): boolean {
    if (this.archivingSessions.has(input.sessionId) || this.runningCount() >= this.maxConcurrentRuns) return false;
    const completion = deferred();
    const now = Date.now();
    this.liveByRunId.set(input.runId, {
      ...input,
      providerKey: input.providerKey || `legacy:${input.participantId}:${input.runId}`,
      checkoutId: input.checkoutId || `legacy:${input.runId}`,
      access: input.access || 'read',
      blockedBySessions: new Set(),
      provisionalBlockers: new Set(),
      state: 'running',
      enqueuedAt: now,
      startedAt: now,
      activated: true,
      cancelling: false,
      cancelBlocked: false,
      pendingPermissions: new Map(),
      transcript: [],
      deltaText: '',
      subscribers: new Map(),
      completion: completion.promise,
      resolveCompletion: completion.resolve,
    });
    this.notifyChanges();
    return true;
  }

  attachPermissions(runId: string, permissions: PermissionBroker | undefined): void {
    const run = this.liveByRunId.get(runId);
    if (run) run.permissions = permissions;
  }

  attachSteering(runId: string, steer?: SteerTurn): Promise<RunModeOutcome> | undefined {
    const run = this.liveByRunId.get(runId);
    if (!run) return;
    if (run.steer !== steer) {
      run.steer = steer;
      this.notifyChanges();
    }
    return run.steering;
  }

  async steerQueuedMessage(runId: string, activeRunId: string, expectedText: string): Promise<RunModeOutcome> {
    const queued = this.liveByRunId.get(runId);
    const active = this.liveByRunId.get(activeRunId);
    if (!queued || !active || !this.canSteer(queued, active)) {
      return { ok: false, status: 409, error: 'That message can no longer steer this turn. Check its current state.' };
    }
    const steer = active.steer!;
    const operation = Promise.resolve().then(() => queued.steerQueued!(activeRunId, expectedText, steer))
      .catch((): RunModeOutcome => ({ ok: false, status: 503, error: 'Could not save the steering request. The message is still queued.' }));
    queued.steering = active.steering = operation;
    this.notifyChanges();
    try {
      return await operation;
    } finally {
      queued.steering = active.steering = undefined;
      this.schedule();
      this.notifyChanges();
    }
  }

  private canSteer(queued: RunRecord, active: RunRecord): boolean {
    return !this.maintenance && queued.activated && queued.startedAt === undefined && Boolean(queued.steerQueued)
      && !queued.cancelling && !queued.cancelBlocked && !queued.queueMutation && !queued.modeChange && !queued.steering
      && active.sessionId === queued.sessionId && active.participantId === queued.participantId
      && active.mode === queued.mode && (active.state === 'running' || active.state === 'needs-you')
      && Boolean(active.steer) && !active.cancelling && !active.modeChange && !active.steering;
  }

  /** Serialize validation and selection; a rejected change leaves the provider untouched. */
  async changeMode(runId: string, mode: AgentMode): Promise<RunModeOutcome> {
    const run = this.liveByRunId.get(runId);
    const unavailable: RunModeOutcome = { ok: false, status: 409, error: 'That turn can no longer change mode.' };
    if (this.maintenance || !run?.activated || !run.changeMode || run.steering || run.queueMutation) return unavailable;
    const operation = (run.modeChange ?? Promise.resolve({ ok: true } as const)).then(async () => {
      if (this.liveByRunId.get(runId) !== run || run.cancelling) return unavailable;
      const result = await run.changeMode!(mode);
      if (!result.ok) return result;
      if (this.liveByRunId.get(runId) !== run || run.cancelling) return unavailable;
      if (run.mode === mode) return result;
      this.record(runId, { type: 'mode-changed', runId, mode });
      if (run.state === 'queued') {
        run.access = changesCheckout(mode) || run.waitForCheckout ? 'write' : 'read';
        this.schedule();
      } else {
        this.record(runId, { type: 'status', runId, phase: 'resuming', label: `Changing mode to ${mode}…` });
      }
      return result;
    });
    // An unexpected validation failure must not poison later attempts.
    const changing = operation.catch(() => unavailable);
    run.modeChange = changing;
    try {
      return await changing;
    } finally {
      if (run.modeChange === changing) run.modeChange = undefined;
      this.schedule();
    }
  }

  /** Called only after the read-only provider has stopped. Writing access is kept until finish. */
  async upgradeToWrite(runId: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const run = this.liveByRunId.get(runId);
    if (!run) throw new Error('Unknown run');
    if (run.access === 'write') return;
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => { signal.removeEventListener('abort', abort); run.resumeAccess = undefined; };
      const abort = () => {
        cleanup();
        run.cancelling = true;
        reject(signal.reason);
      };
      run.resumeAccess = () => { cleanup(); resolve(); };
      signal.addEventListener('abort', abort, { once: true });
      run.access = 'write';
      run.state = 'queued';
      run.lastQueuePosition = undefined;
      this.queue.push(runId);
      this.schedule();
    });
  }

  /** Buffers an event for replay, updates lifecycle state, and forwards it to the attached stream. */
  record(runId: string, event: AgentEvent): void {
    const run = this.liveByRunId.get(runId);
    if (run) {
      if (event.type === 'mode-changed') {
        run.mode = event.mode;
      } else if (event.type === 'permission-request') {
        (run.liveReviews ??= new Map()).set(event.requestId, event);
        run.pendingPermissions.set(event.requestId, {
          requestId: event.requestId,
          participantId: event.participantId,
          tool: event.tool,
          detail: event.detail,
        });
        run.status = event.detail
          ? `Waiting for approval — ${event.tool}: ${event.detail}`
          : `Waiting for approval — ${event.tool}`;
        if (run.state === 'running') run.state = 'needs-you';
      } else if (event.type === 'permission-resolved') {
        run.liveReviews?.delete(event.requestId);
        run.pendingPermissions.delete(event.requestId);
        if (run.state === 'needs-you' && !run.pendingPermissions.size) {
          run.state = 'running';
          run.status = 'Continuing agent turn';
        }
      } else if (event.type === 'status') {
        run.status = event.label;
      } else if (event.type === 'tool-activity') {
        run.status = event.detail ? `${event.tool}: ${event.detail}` : event.tool;
      } else if (event.type === 'assistant-message' && event.message.status === 'cleanup-unconfirmed') {
        run.status = CLEANUP_UNCONFIRMED_LABEL;
        run.outcome = 'failed';
      } else if (event.type === 'error') {
        run.status = event.message;
        run.outcome = event.code === 'cancelled' ? 'cancelled' : 'failed';
      } else if (event.type === 'done') {
        run.outcome = event.suspended ? 'suspended' : event.cancelled ? 'cancelled' : run.outcome || 'completed';
        if (event.suspended) run.status = 'Suspended for CodeAI restart';
        if (run.outcome === 'completed') run.status = 'Turn completed';
      }
      if (event.type === 'context-usage') {
        run.contextUsage = event;
      } else if (event.type === 'turn-activity') {
        if (!run.turn || event.turn.sequence >= run.turn.sequence) run.turn = event.turn;
      } else if (event.type === 'assistant-delta') {
        run.deltaText = boundedDisplay(run.deltaText + event.delta, 256 * 1024).text;
      } else {
        // Full review is recovered only for requests that are still live.
        run.transcript.push(event.type === 'permission-request' ? { ...event, review: undefined } : event);
        if (run.transcript.length > MAX_TRANSCRIPT) {
          const index = run.transcript.findIndex((item) => DROPPABLE.has(item.type));
          run.transcript.splice(index < 0 ? 0 : index, 1);
        }
      }
    }
    for (const subscriber of run?.subscribers.values() || []) {
      try { subscriber(event); } catch { /* a broken attachment must not starve the others */ }
    }
    if (run && ['mode-changed', 'permission-request', 'permission-resolved', 'status', 'tool-activity', 'error', 'done'].includes(event.type)) {
      this.notifyChanges();
    }
  }

  /** Attaches a stream directly to a live or retained run, replaying what it has missed. */
  subscribe(runId: string, subscriber: (event: AgentEvent) => void): RunAttachment | undefined {
    this.evictExpired();
    const run = this.liveByRunId.get(runId) || this.recentByRunId.get(runId);
    if (!run || !run.activated) return undefined;
    const attachmentId = crypto.randomUUID();
    run.subscribers.set(attachmentId, subscriber);
    const replay = run.transcript.map(event => event.type === 'permission-request' && run.liveReviews?.has(event.requestId)
      ? run.liveReviews.get(event.requestId)! : event);
    if (run.deltaText) replay.push({ type: 'assistant-delta', runId: run.runId, delta: run.deltaText });
    if (run.turn) replay.push({ type: 'turn-activity', runId: run.runId, turn: run.turn });
    if (run.contextUsage) replay.push(run.contextUsage);
    for (const [requestId, event] of run.liveReviews ?? []) {
      if (!replay.some(item => item.type === 'permission-request' && item.requestId === requestId)) replay.push(event);
    }
    return { runId: run.runId, attachmentId, replay, finished: Boolean(run.finishedAt) };
  }

  unsubscribe(runId: string, attachmentId: string): void {
    const run = this.liveByRunId.get(runId) || this.recentByRunId.get(runId);
    run?.subscribers.delete(attachmentId);
  }

  wait(runId: string): Promise<void> | undefined {
    return (this.liveByRunId.get(runId) || this.recentByRunId.get(runId))?.completion;
  }

  decide(runId: string, requestId: string, decision: 'allow' | 'deny'): PermissionDecisionOutcome {
    const run = this.liveByRunId.get(runId);
    if (!run?.permissions) return 'unknown-run';
    return run.permissions.decide(requestId, decision) ? 'accepted' : 'unknown-request';
  }

  async cancel(runId: string, queuedOnly = false): Promise<RunCancelOutcome> {
    const run = this.liveByRunId.get(runId);
    if (!run) return 'unknown-run';
    if (queuedOnly && run.startedAt !== undefined) return 'started';
    if (run.cancelPromise) return run.cancelPromise;
    if (run.queueMutation || run.startedAt === undefined && (run.modeChange || run.steering)) {
      run.cancelling = true;
      const cancellation = Promise.allSettled([run.queueMutation, run.modeChange, run.steering]).then(() => {
        run.cancelPromise = undefined;
        run.cancelling = false;
        return this.cancel(runId, queuedOnly);
      });
      // All callers share the save wait; none can clear another cancellation's promotion guard.
      run.cancelPromise = cancellation;
      return cancellation;
    }
    if (run.cancelling) return 'accepted';
    // A started turn can requeue for writing access; its execution still owns cleanup.
    if (run.startedAt !== undefined) {
      run.cancelling = true;
      run.cancel();
      return 'accepted';
    }
    if (!run.activated || !run.cancelQueued) return 'unknown-run';
    run.cancelling = true;
    run.cancelBlocked = false;
    const cancellation = run.cancelQueued()
      .then((): RunCancelOutcome => {
        this.finish(runId);
        return 'accepted';
      })
      .catch((): RunCancelOutcome => {
        const current = this.liveByRunId.get(runId);
        if (current === run) {
          // The canonical message still says `sending`, so do not publish a false terminal event or
          // let the provider start. Leave the original queue entry parked for an explicit retry,
          // but do not let that parked entry hold the checkout execution lock.
          run.cancelling = false;
          run.cancelBlocked = true;
          run.cancelPromise = undefined;
          this.emitQueuePositions();
          const position = this.queue.indexOf(runId) + 1;
          this.record(runId, {
            type: 'status',
            runId,
            phase: 'queued',
            label: `Queued · position ${position} · cancellation must be retried`,
          });
          this.schedule();
        }
        return 'failed';
      });
    run.cancelPromise = cancellation;
    return cancellation;
  }

  /** Frees a machine slot while keeping the record reattachable for a while. */
  finish(runId: string, retainForReplay = true): void {
    const run = this.liveByRunId.get(runId);
    if (!run) return;
    const index = this.queue.indexOf(runId);
    if (index >= 0) this.queue.splice(index, 1);
    run.state = 'finished';
    run.finishedAt = Date.now();
    run.pendingPermissions.clear();
    run.liveReviews?.clear();
    run.subscribers.clear();
    this.liveByRunId.delete(runId);
    if (retainForReplay) this.recentByRunId.set(runId, run);
    run.resolveCompletion();
    this.evictExpired();
    this.schedule();
    this.notifyChanges();
  }

  list(sessionId?: string): RunDiscovery {
    this.evictExpired();
    const descriptors = (runs: Iterable<RunRecord>) => [...runs]
      .filter((run) => run.activated && (!sessionId || run.sessionId === sessionId))
      .map((run) => this.descriptor(run));
    const active: RunDescriptor[] = [];
    const followUps: RunDescriptor[] = [];
    const heads = new Map<string, RunRecord>();
    for (const run of this.liveByRunId.values()) {
      if (sessionId && run.sessionId !== sessionId) continue;
      const head = heads.get(run.sessionId);
      if (!head) heads.set(run.sessionId, run);
      if (!run.activated) continue;
      const descriptor = this.descriptor(run);
      if (head) followUps.push({ ...descriptor, ...(this.canSteer(run, head) ? { steerRunId: head.runId } : {}) });
      else active.push(descriptor);
    }
    return { active, recent: descriptors(this.recentByRunId.values()), ...(followUps.length ? { followUps } : {}) };
  }

  /** Includes the pre-activation reservation window, which normal discovery intentionally hides. */
  hasLiveSession(sessionId: string): boolean {
    this.evictExpired();
    return [...this.liveByRunId.values()].some((run) => run.sessionId === sessionId);
  }

  hasLiveRun(runId: string): boolean {
    return this.liveByRunId.has(runId);
  }

  get currentRuns(): readonly RunDescriptor[] {
    const { active, followUps } = this.list();
    return [...active, ...(followUps ?? [])];
  }

  /** Called after archiving or benching is durable. */
  releaseSessionBlockers(sessionId: string): void {
    for (const run of this.liveByRunId.values()) {
      if (run.blockedBySessions.delete(sessionId)) run.lastQueuePosition = undefined;
      run.provisionalBlockers.delete(sessionId);
    }
    this.schedule();
    this.notifyChanges();
  }

  /** Release the archive dependency only. The normal scheduler still owns dispatch. */
  async runNow(runId: string): Promise<RunNowOutcome> {
    const run = this.liveByRunId.get(runId) ?? this.recentByRunId.get(runId);
    if (!run?.activated) return { ok: false, status: 404, error: 'That queued turn is no longer available.' };
    if (run.cancelling || run.cancelBlocked || run.state === 'finished' && run.startedAt === undefined) {
      return { ok: false, status: 409, error: 'That queued turn was cancelled or is no longer available.' };
    }
    if (run.skipArchiveWait) return { ok: true, queued: run.state === 'queued' && run.startedAt === undefined };
    if (this.maintenance || !this.canRunNow(run) || run.queueMutation || run.modeChange) {
      return { ok: false, status: 409, error: 'Run now is unavailable for this turn. Check its current state and try again.' };
    }
    const saving = Promise.resolve().then(async () => {
      await run.saveRunNow!();
      run.skipArchiveWait = true;
      run.waitForCheckout = false;
      run.blockedBySessions.clear();
      run.provisionalBlockers.clear();
      if (run.mode) run.access = changesCheckout(run.mode) ? 'write' : 'read';
      run.lastQueuePosition = undefined;
    }).catch(() => undefined);
    run.queueMutation = saving;
    await saving;
    run.queueMutation = undefined;
    this.schedule();
    this.notifyChanges();
    return run.skipArchiveWait ? { ok: true, queued: run.state === 'queued' }
      : { ok: false, status: 503, error: 'Could not confirm Run now. Check the session and try again.' };
  }

  private canRunNow(run: RunRecord): boolean {
    return run.state === 'queued' && run.startedAt === undefined && !run.cancelling && !run.cancelBlocked
      && Boolean(run.waitForCheckout && run.saveRunNow);
  }

  async editQueuedMessage(runId: string, text: string, expectedText: string): Promise<RunModeOutcome> {
    const run = this.liveByRunId.get(runId);
    if (this.maintenance || !run?.activated || !run.editQueued || run.startedAt !== undefined || run.cancelling || run.cancelBlocked || run.queueMutation || run.steering) {
      return { ok: false, status: 409, error: 'This message can only be edited before its queued turn starts. Reload the session to check its state.' };
    }
    const editing = Promise.resolve().then(() => run.editQueued!(text, expectedText));
    run.queueMutation = editing;
    try {
      await editing;
      return { ok: true };
    } finally {
      run.queueMutation = undefined;
      this.schedule();
    }
  }

  private runningCount(): number {
    return [...this.liveByRunId.values()].filter((run) => (
      run.activated && (run.state === 'running' || run.state === 'needs-you')
    )).length;
  }

  private eligible(candidate: RunRecord): boolean {
    if (this.sessionHead(candidate.sessionId) !== candidate) return false;
    if (candidate.blockedBySessions.size) return false;
    if (this.creationContains(candidate.checkoutPath)) return false;
    if (candidate.checkoutPath
      && [...this.checkoutWriters.values()].some((writer) => pathsOverlap(writer, candidate.checkoutPath!))) return false;
    if (candidate.access === 'write' && candidate.checkoutPath
      && [...this.checkoutReaders.values()].some((reader) => pathsOverlap(candidate.checkoutPath!, reader.path))) return false;
    const running = [...this.liveByRunId.values()].filter((run) => (
      run.runId !== candidate.runId && (run.state === 'running' || run.state === 'needs-you')
    ));
    if (candidate.access === 'write') {
      return !running.some(other => sameCheckout(candidate, other));
    }
    if (running.some((run) => sameCheckout(candidate, run) && run.access === 'write')) return false;
    // Once a writer waits, later readers on that checkout wait behind it instead of starving it.
    const candidateIndex = this.queue.indexOf(candidate.runId);
    return !this.queue.slice(0, candidateIndex).some((runId) => {
      const earlier = this.liveByRunId.get(runId);
      return earlier && sameCheckout(candidate, earlier)
        && earlier.access === 'write'
        && this.sessionHead(earlier.sessionId) === earlier
        && !earlier.blockedBySessions.size
        && !earlier.cancelBlocked;
    });
  }

  private sessionHead(sessionId: string): RunRecord | undefined {
    return [...this.liveByRunId.values()].find(run => run.sessionId === sessionId);
  }

  private creationContains(checkoutPath?: string): boolean {
    const held = this.creation;
    return Boolean(held?.paths.length && (!checkoutPath || held.paths.some((scope) => pathsOverlap(scope, checkoutPath))
      || unknownCheckoutPath(held.proof, checkoutPath)));
  }

  private creationReaderCompatible(proof: CheckoutScopeProof | undefined, checkoutPath: string): boolean {
    return Boolean(proof?.concurrentTurnRoots?.some((root) => checkoutPath === root || checkoutPath === path.join(root, '.git')));
  }

  private schedule(): void {
    if (this.maintenance) return;
    const starting: RunRecord[] = [];
    while (this.runningCount() < this.maxConcurrentRuns) {
      const index = this.queue.findIndex((runId) => {
        const run = this.liveByRunId.get(runId);
        return Boolean(run?.activated && !run.cancelling && !run.cancelBlocked && !run.queueMutation && !run.modeChange && !run.steering && run.execute && this.eligible(run));
      });
      if (index < 0) break;
      const [runId] = this.queue.splice(index, 1);
      const run = this.liveByRunId.get(runId);
      if (!run?.execute) continue;
      run.state = 'running';
      run.startedAt ??= Date.now();
      run.lastQueuePosition = undefined;
      starting.push(run);
    }
    this.emitQueuePositions();
    if (starting.length) this.notifyChanges();
    for (const run of starting) {
      if (run.resumeAccess) {
        run.resumeAccess();
        continue;
      }
      void Promise.resolve()
        .then(() => run.execute!())
        .catch(() => undefined)
        .finally(() => this.finish(run.runId));
    }
  }

  private emitQueuePositions(): void {
    this.queue.forEach((runId, index) => {
      const run = this.liveByRunId.get(runId);
      if (!run || run.cancelling) return;
      const position = index + 1;
      if (run.lastQueuePosition === position) return;
      run.lastQueuePosition = position;
      this.record(runId, {
        type: 'status',
        runId,
        phase: 'queued',
        label: run.cancelBlocked
          ? `Queued · position ${position} · cancellation must be retried`
          : `Queued · position ${position}${run.blockedBySessions.size ? ' · waiting for earlier sessions to be benched or archived' : run.skipArchiveWait ? ' · waiting for checkout or capacity' : ''}`,
      });
    });
  }

  private descriptor(run: RunRecord): RunDescriptor {
    const queuePosition = run.state === 'queued' ? this.queue.indexOf(run.runId) + 1 : undefined;
    return {
      runId: run.runId,
      sessionId: run.sessionId,
      participantId: run.participantId,
      ...(run.queueIfBusy ? { followUp: true as const } : {}),
      ...(run.mode ? { mode: run.mode } : {}),
      state: run.state,
      enqueuedAt: run.enqueuedAt,
      ...(run.startedAt === undefined ? {} : { startedAt: run.startedAt }),
      ...(run.finishedAt === undefined ? {} : { finishedAt: run.finishedAt }),
      ...(queuePosition && queuePosition > 0 ? { queuePosition } : {}),
      ...(this.canRunNow(run) ? { canRunNow: true as const } : {}),
      pendingPermissionCount: run.pendingPermissions.size,
      pendingPermissions: [...run.pendingPermissions.values()],
      ...(run.status ? { status: run.status } : {}),
      ...(run.state === 'finished' && run.outcome ? { outcome: run.outcome } : {}),
    };
  }

  private evictExpired(): void {
    const cutoff = Date.now() - RETENTION_MS;
    let changed = false;
    for (const [runId, run] of this.recentByRunId) {
      if ((run.finishedAt ?? 0) < cutoff) { this.recentByRunId.delete(runId); changed = true; }
    }
    if (changed) this.notifyChanges();
  }
}

function pathContains(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function pathsOverlap(left: string, right: string): boolean {
  return pathContains(left, right) || pathContains(right, left);
}

function sameCheckout(left: { checkoutId: string; checkoutPath?: string }, right: { checkoutId: string; checkoutPath?: string }): boolean {
  return left.checkoutId === right.checkoutId
    || Boolean(left.checkoutPath && right.checkoutPath && pathsOverlap(left.checkoutPath, right.checkoutPath));
}

function unknownCheckoutPath(proof: CheckoutScopeProof | undefined, target: string): boolean {
  if (!proof) return false;
  if (proof.registered.some((root) => pathContains(root, target))) return false;
  if (proof.independent) {
    // An unseen nested checkout could be a linked worktree of the affected source. Only the
    // proved ordinary root and its own Git metadata inherit this disjointness proof.
    return !proof.independent.some((root) => target === root || pathContains(path.join(root, '.git'), target));
  }
  return pathContains(proof.root, target);
}

/**
 * Route handlers are compiled as separate bundles, so a plain module-level singleton gives each
 * route its own registry — approvals, queued promotion, and reattach would otherwise diverge.
 */
const globalScope = globalThis as typeof globalThis & { __codeAiWeb2RunRegistry?: RunRegistry };
export const runRegistry = (globalScope.__codeAiWeb2RunRegistry ??= new RunRegistry(getConfig().maxConcurrentRuns));
