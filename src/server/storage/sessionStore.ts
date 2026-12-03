import { pendingWorktreeSwitch } from '@/shared/worktreeHandoff';
import { randomUUID } from 'node:crypto';
import { hostname as systemHostname } from 'node:os';
import {
  chmod, mkdir, open, readFile, readdir, rename, rm, stat, unlink,
  type FileHandle,
} from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { MAX_ARENA_PREVIEW_CHARS, MAX_MESSAGE_TEXT_CHARS, MAX_SESSION_TEXT_FILE_BYTES } from '@/shared/limits';
import { validateTextFiles } from '@/shared/textFiles';
import type {
  AgentArchiveCheck, AgentContextUsage, AgentExecution, AgentProvider, AgentRole, ArenaSessionSummary, AssistantMessage, DiagramAnnotation, DurableProject, DurableSession,
  ChatMessage, GlobalInstructionsChoice, Participant, PublicSession, RepositoryBinding, ServerAgentParticipant, SessionWorktree, SketchCanvas, UserMessage,
} from '@/shared/types';
import {
  AUTO_MODE_SESSION_VERSION, IMAGE_ATTACHMENT_SESSION_VERSION, INSTRUCTIONS_SESSION_VERSION, MAX_READABLE_SESSION_VERSION,
  NATIVE_MODE_SESSION_VERSION, REPORT_EVIDENCE_SESSION_VERSION, SESSION_SETUP_VERSION, durableProjectSchema, durableSessionSchema,
  legacyDurableSessionSchema, previousDurableSessionSchema, publicSessionSchema, agentContextUsageSchema, CONTEXT_USAGE_SESSION_VERSION,
  projectLogoSchema, repositoryBindingSchema, AGENT_ARCHIVE_SESSION_VERSION, ACTIVE_FILE_SESSION_VERSION, SUSPENDED_TURN_SESSION_VERSION, MCP_SESSION_VERSION, STEERED_MESSAGE_SESSION_VERSION,
  hasSizedText, RESIZED_TEXT_SESSION_VERSION, BENCHED_SESSION_VERSION, HANDOFF_SESSION_VERSION, CLEANUP_WARNING_SESSION_VERSION,
} from '@/shared/sessionSchema';
import { LOCAL_CODEX_ISOLATION_MESSAGE, isolatesLocalCodex } from '@/shared/globalInstructions';
import { isNativeMessage } from '@/shared/agentModes';
import { boundSessionActivity, finishTurn, type TurnRecord } from '@/shared/turnActivity';
import { atomicWrite, syncDirectory } from './atomicWrite';
export { atomicWrite, syncDirectory } from './atomicWrite';
import { SuspendedTurns } from '@/server/lifecycle/suspendedTurns';
import { repairClaudeActivity } from './claudeActivityRepair';
import { workspaceChanged } from '@/server/workspace/workspaceChanges';
import { automaticActivityActor, type ActivityActor, type ActivityInput } from '@/shared/activityLog';
import { recordActivity } from './activityLog';
import { savedWorktreeName, worktreeNamePath } from './worktreeName';
import {
  AGENT_ROLE_DEFAULT_MODES, AGENT_ROLE_LABELS, PROVIDER_LABELS, humanParticipantId,
} from '@/shared/participants';

const STORE_FORMAT_VERSION = 1;
// New sessions stay at version 4 so builds without report or Auto support keep reading them. One
// created with its own global-instructions choice starts at the version that holds that field.
const SESSION_RECORD_VERSION = 4;
const PROJECT_RECORD_VERSION = 1;
const STORE_DIRECTORY = 'session-store-v2';
const PREVIOUS_STORE_DIRECTORY = 'session-store-v1';
const LEGACY_STORE_DIRECTORY = 'conversation-store-v1';
const LEGACY_RECORDS_DIRECTORY = ['th', 'reads'].join('');
const LOCK_STALE_MS = 30_000;
const HEARTBEAT_MS = 10_000;
const MAX_SESSIONS = 1_000;
const MAX_PROJECTS = 1_000;
const projectArchiveRecordSchema = z.object({
  archived: z.boolean(), updatedAt: z.string().datetime(), changes: z.number().int().positive(),
}).strict();
const projectLogoRecordSchema = z.object({ logo: projectLogoSchema, repository: repositoryBindingSchema }).strict()
  .refine(record => record.logo.repositoryId === record.repository.id);

function upgradeSession(session: DurableSession, needed: DurableSession['version']): void {
  if (session.version >= needed) return;
  if (session.version === 3) session.execution = 'local';
  session.version = needed;
}

function upgradeForMessage(session: DurableSession, message: ChatMessage): void {
  if (message.status === 'cleanup-unconfirmed') return upgradeSession(session, CLEANUP_WARNING_SESSION_VERSION);
  const resizedText = message.role === 'user' && message.diagramAttachments.some(attachment => hasSizedText(attachment.marksSnapshot));
  const needed = message.role === 'user' && message.mcpFingerprint ? MCP_SESSION_VERSION : message.role === 'user' && message.turn?.lifecycle === 'suspended' ? SUSPENDED_TURN_SESSION_VERSION : message.role === 'user' && message.activeFile ? ACTIVE_FILE_SESSION_VERSION : message.role === 'user' && message.turn ? 13 : message.role === 'user' && message.fileAttachments?.length ? SESSION_SETUP_VERSION : isNativeMessage(message) ? NATIVE_MODE_SESSION_VERSION
    : message.role === 'user' && message.imageAttachments?.length ? IMAGE_ATTACHMENT_SESSION_VERSION
    : message.mode === 'auto' ? AUTO_MODE_SESSION_VERSION
    : message.role === 'user' && message.reportAttachments?.length ? REPORT_EVIDENCE_SESSION_VERSION : session.version;
  upgradeSession(session, resizedText ? RESIZED_TEXT_SESSION_VERSION : needed);
}

const manifestSchema = z.object({
  version: z.literal(1),
  host: z.object({
    id: z.string().uuid(),
    label: z.string().trim().min(1).max(200),
  }).strict(),
}).strict();

const writerLockSchema = z.object({
  version: z.literal(1),
  ownerToken: z.string().uuid(),
  pid: z.number().int().positive(),
  hostname: z.string().trim().min(1).max(500),
  heartbeat: z.string().datetime(),
}).strict();

export type SessionStoreErrorCode = 'unknown' | 'conflict' | 'locked' | 'corrupt' | 'unsupported-format' | 'capacity';

const NEWER_FORMAT_MESSAGE = 'This session was written by a newer CodeAI. Open it with that version.';

export class SessionStoreError extends Error {
  constructor(public readonly code: SessionStoreErrorCode, message: string) {
    super(message);
    this.name = 'SessionStoreError';
  }
}

/** A completion decision applies only to the latest fully delivered question/reply pair. */
export function completedArchiveReply(session: DurableSession, messageId: string): AssistantMessage | undefined {
  const reply = session.messages.at(-1);
  const user = session.messages.findLast(message => message.role === 'user'
    && !(message.status === 'cancelled' && message.delivery === 'not-sent'));
  return reply?.role === 'assistant' && reply.id === messageId && reply.status === 'complete'
    && !reply.planProposed && user?.role === 'user' && user.status === 'sent'
    && user.addressedParticipantId === reply.authorId
    // Activity retention gaps do not undo a successfully committed question/reply pair.
    && (!user.turn || user.turn.lifecycle === 'completed')
    ? reply : undefined;
}

export interface SessionStoreOptions {
  hostLabel?: string;
  hostname?: string;
  pid?: number;
  now?: () => Date;
  lockStaleMs?: number;
  heartbeatMs?: number;
  /** Test hook used to prove a failed pre-rename write cannot damage the prior record. */
  beforeRename?: (targetPath: string, temporaryPath: string) => void | Promise<void>;
}

export interface AppendUserMessageResult {
  session: DurableSession;
  /** False when the stable message id had already been accepted with the same logical request. */
  appended: boolean;
}

interface StoreManifest {
  version: 1;
  host: { id: string; label: string };
}

interface WriterLock {
  version: 1;
  ownerToken: string;
  pid: number;
  hostname: string;
  heartbeat: string;
}

interface MutationResult<T> {
  result: T;
  changed: boolean;
  activity?: ActivityInput;
  /** Display history has its own turn sequence and cannot invalidate a canonical edit. */
  preserveRevision?: true;
  /** Metadata such as an automatic title is not conversation activity. */
  preserveUpdatedAt?: true;
}

/** Reads only the stable machine identity without acquiring the store's exclusive writer lock. */
export async function readStoredMachineIdentity(
  dataDirectory: string,
): Promise<Readonly<StoreManifest['host']> | undefined> {
  const manifestPath = path.join(dataDirectory, STORE_DIRECTORY, 'manifest.json');
  let raw: string;
  try { raw = await readFile(manifestPath, 'utf8'); } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
  if (Buffer.byteLength(raw) > 16_384) {
    throw new SessionStoreError('corrupt', `Session store manifest is invalid. Restore the whole ${STORE_DIRECTORY} directory from backup.`);
  }
  try {
    const manifest = manifestSchema.parse(JSON.parse(raw)) as StoreManifest;
    return { ...manifest.host };
  } catch {
    throw new SessionStoreError('corrupt', `Session store manifest is invalid. Restore the whole ${STORE_DIRECTORY} directory from backup.`);
  }
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function same(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

function isExists(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'EEXIST';
}

/** A newer CodeAI's record is recognised by its version and file identity alone; nothing else is read. */
function isNewerFormatSession(parsed: unknown, filePath: string): boolean {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  const { version, id } = parsed as { version?: unknown; id?: unknown };
  return Number.isInteger(version) && (version as number) > MAX_READABLE_SESSION_VERSION
    && typeof id === 'string' && path.basename(filePath) === `${id}.json`;
}

/** Lets scans pass over a newer CodeAI's session while every other failure still stops them. */
export function skipNewerFormat(error: unknown): undefined {
  if (sessionStoreErrorCode(error) === 'unsupported-format') return undefined;
  throw error;
}

function localProcessIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

export function publicParticipants(session: DurableSession): Participant[] {
  return session.participants.map((participant) => participant.kind === 'human' ? {
    id: participant.id,
    kind: participant.kind,
    displayName: participant.displayName,
  } : {
    id: participant.id,
    kind: participant.kind,
    displayName: participant.displayName,
    provider: participant.provider,
    role: participant.role,
    defaultMode: participant.defaultMode,
    ...(participant.contextUsage ? { contextUsage: { ...participant.contextUsage } } : {}),
  });
}

function publicWorktreeSwitch(session: DurableSession) {
  if (!session.checkoutHandoff) return {};
  const { requestId, state, error } = session.checkoutHandoff;
  return { worktreeSwitch: { requestId, state, ...(error ? { error } : {}) } };
}

export function publicSession(session: DurableSession): PublicSession {
  const snapshot = {
    ...structuredClone(session),
    ...publicWorktreeSwitch(session),
    participants: publicParticipants(session),
  };
  delete snapshot.checkoutHandoff;
  delete snapshot.creationReceipt;
  delete snapshot.lastResumedAt;
  for (const message of snapshot.messages) {
    if (message.role === 'user') delete message.mcpFingerprint;
    if (message.role === 'user' && message.turn) message.turn = repairClaudeActivity(message.turn);
  }
  return publicSessionSchema.parse(snapshot) as PublicSession;
}

/** Workspace subscriptions share this bounded projection; full transcripts stay behind session routes. */
export function arenaSessionSummary(session: DurableSession): ArenaSessionSummary {
  const latest = session.messages.at(-1);
  const user = session.messages.findLast(message => message.role === 'user' && (latest?.role !== 'assistant' || message.status === 'sent'));
  const runId = user?.role === 'user' ? user.steeredRunId ?? user.turn?.runId : undefined;
  const preview = latest?.role === 'user' ? latest.text : latest?.blocks.flatMap(block => block.kind === 'markdown' ? [block.markdown] : []).join('\n\n');
  return {
    ...publicWorktreeSwitch(session),
    ...(session.allowAgentArchive !== undefined ? { allowAgentArchive: session.allowAgentArchive } : {}),
    ...(session.agentArchiveCheck ? { agentArchiveCheck: { ...session.agentArchiveCheck } } : {}),
    ...(session.worktree ? { worktree: session.worktree } : {}),
    execution: session.execution,
    id: session.id,
    revision: session.revision,
    title: session.title,
    ...(session.archivedAt ? { archivedAt: session.archivedAt } : {}),
    ...(session.benchedAt ? { benchedAt: session.benchedAt } : {}),
    ...(session.projectId ? { projectId: session.projectId } : {}),
    repositoryCheckoutIds: session.repositories.map((repository) => repository.checkoutId),
    agents: session.participants.flatMap((participant) => participant.kind === 'agent' ? [{
      id: participant.id,
      displayName: participant.displayName,
      provider: participant.provider,
      role: participant.role,
      ...(participant.contextUsage ? { contextUsage: { ...participant.contextUsage } } : {}),
    }] : []),
    primaryAgentId: session.primaryAgentId,
    ...(latest ? { lastMessage: {
      author: latest.role === 'user' ? latest.worktreeContinuationOf ? 'Worktree continuation' : 'You' : session.participants.find(participant => participant.id === latest.authorId)?.displayName || 'Agent',
      role: latest.role,
      text: (preview || '').slice(0, MAX_ARENA_PREVIEW_CHARS),
      truncated: (preview?.length || 0) > MAX_ARENA_PREVIEW_CHARS
        || latest.role === 'assistant' && latest.blocks.some(block => block.kind !== 'markdown'),
    } } : {}),
    updatedAt: session.updatedAt,
    ...(latest ? {
      lastActivity: {
        messageId: latest.id,
        ...(runId ? { runId } : {}),
        createdAt: latest.createdAt,
        status: latest.status,
      },
    } : {}),
  };
}

/** Repository bindings stay server-local for recent-checkout ordering. Only the bounded excerpt is retained. */
type StoredSessionSummary = ArenaSessionSummary & Pick<DurableSession, 'repositories'> & { queuePredecessorSince?: string };

export function serverAgent(
  session: DurableSession,
  participantId: string,
): ServerAgentParticipant | undefined {
  const participant = session.participants.find((item) => item.id === participantId);
  return participant?.kind === 'agent' ? participant : undefined;
}

export function primaryRepository(
  session: Pick<DurableSession, 'repositories'>,
): RepositoryBinding | undefined {
  return session.repositories.find((repository) => repository.role === 'primary');
}

export class SessionStore {
  readonly storeDirectory: string;
  readonly sessionsDirectory: string;
  readonly archivedSessionsDirectory: string;
  readonly projectsDirectory: string;
  readonly manifestPath: string;
  readonly lockPath: string;

  private readonly ownerToken = randomUUID();
  private readonly hostLabel: string;
  private readonly lockHostname: string;
  private readonly lockPid: number;
  private readonly now: () => Date;
  private readonly lockStaleMs: number;
  private readonly heartbeatMs: number;
  private readonly beforeRename?: SessionStoreOptions['beforeRename'];
  private lockHandle?: FileHandle;
  private heartbeat?: ReturnType<typeof setInterval>;
  private manifest?: StoreManifest;
  private opening?: Promise<void>;
  private mutationQueue: Promise<void> = Promise.resolve();
  private readonly sessionSummaries = new Map<string, {
    stamp: string; value: Promise<StoredSessionSummary | undefined>;
  }>();

  constructor(readonly dataDirectory: string, options: SessionStoreOptions = {}) {
    this.storeDirectory = path.join(dataDirectory, STORE_DIRECTORY);
    this.sessionsDirectory = path.join(this.storeDirectory, 'sessions');
    this.archivedSessionsDirectory = path.join(this.storeDirectory, 'archived-sessions');
    this.projectsDirectory = path.join(this.storeDirectory, 'projects');
    this.manifestPath = path.join(this.storeDirectory, 'manifest.json');
    this.lockPath = path.join(this.storeDirectory, 'writer.lock');
    this.hostLabel = options.hostLabel?.trim() || systemHostname();
    this.lockHostname = options.hostname?.trim() || systemHostname();
    this.lockPid = options.pid ?? process.pid;
    this.now = options.now || (() => new Date());
    this.lockStaleMs = options.lockStaleMs ?? LOCK_STALE_MS;
    this.heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS;
    this.beforeRename = options.beforeRename;
  }

  async host(): Promise<Readonly<StoreManifest['host']>> {
    await this.openStore();
    return { ...this.manifest!.host };
  }

  async listProjects(): Promise<DurableProject[]> {
    await this.openStore();
    const entries = await readdir(this.projectsDirectory, { withFileTypes: true });
    const names = entries
      .filter((entry) => entry.isFile() && /^[0-9a-f-]{36}\.json$/i.test(entry.name))
      .map((entry) => entry.name)
      .sort();
    if (names.length > MAX_PROJECTS) {
      throw new SessionStoreError('corrupt', `Project store exceeds its ${MAX_PROJECTS}-file safety bound.`);
    }
    const projects = await Promise.all(names.map((name) => this.readProjectFile(path.join(this.projectsDirectory, name))));
    return projects.sort((left, right) => (
      right.updatedAt.localeCompare(left.updatedAt) || left.name.localeCompare(right.name)
    ));
  }

  async getProject(id: string): Promise<DurableProject> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new SessionStoreError('unknown', 'Unknown project');
    await this.openStore();
    try {
      return await this.readProjectFile(this.projectPath(id));
    } catch (error) {
      if (isMissing(error)) throw new SessionStoreError('unknown', 'Unknown project');
      throw error;
    }
  }

  async createProject(name: string, checkoutIds: string[] = [], options?: { reusePrimary?: boolean; activityActor?: ActivityActor }): Promise<DurableProject> {
    return this.enqueue(async () => {
      await this.openStore();
      if (options?.reusePrimary && checkoutIds.length === 1) {
        const existing = (await this.listProjects()).filter((project) => {
          const primary = primaryRepository(project);
          return primary?.checkoutId === checkoutIds[0] && primary.hostId === this.manifest!.host.id;
        }).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))[0];
        if (existing) return existing;
      }
      await this.refuseManagedProjectBindings(checkoutIds);
      const currentCount = (await readdir(this.projectsDirectory, { withFileTypes: true }))
        .filter((entry) => entry.isFile() && entry.name.endsWith('.json')).length;
      if (currentCount >= MAX_PROJECTS) throw new Error(`A host can contain at most ${MAX_PROJECTS} projects.`);
      if (new Set(checkoutIds).size !== checkoutIds.length) throw new Error('A repository may be added to a project only once.');
      const now = this.now().toISOString();
      const project: DurableProject = {
        version: PROJECT_RECORD_VERSION,
        revision: 0,
        id: randomUUID(),
        name: name.trim(),
        repositories: checkoutIds.map((checkoutId, index) => ({
          id: randomUUID(),
          hostId: this.manifest!.host.id,
          checkoutId,
          role: index === 0 ? 'primary' : 'reference',
        })),
        createdAt: now,
        updatedAt: now,
      };
      durableProjectSchema.parse(project);
      await this.writeProject(project);
      if (options?.activityActor) await recordActivity(this.dataDirectory, { actor: options.activityActor, action: 'project.create', projectId: project.id });
      return structuredClone(project);
    });
  }

  async updateProject(id: string, input: {
    expectedRevision: number;
    name?: string;
    repositories?: RepositoryBinding[];
    logo?: DurableProject['logo'] | null;
    expectedLogo?: DurableProject['logo'] | null;
  }, actor?: ActivityActor): Promise<DurableProject> {
    return this.enqueue(async () => {
      const project = await this.getProject(id);
      this.expectProjectRevision(project, input.expectedRevision);
      if (input.logo !== undefined) {
        if (input.expectedLogo === undefined || input.name !== undefined || input.repositories !== undefined) {
          throw new Error('Change a logo separately, comparing its previous value.');
        }
        if (!same(project.logo ?? null, input.expectedLogo)) {
          throw new SessionStoreError('conflict', 'Project logo changed on another client. Refetch and retry.');
        }
        if (same(project.logo ?? null, input.logo)) return structuredClone(project);
        const logoPath = this.projectLogoPath(id);
        if (input.logo === null) {
          await unlink(logoPath).catch(error => { if (!isMissing(error)) throw error; });
          await syncDirectory(path.dirname(logoPath));
          delete project.logo;
        } else {
          const repository = project.repositories.find(binding => binding.id === input.logo!.repositoryId);
          const record = projectLogoRecordSchema.parse({ logo: input.logo, repository });
          await mkdir(path.dirname(logoPath), { recursive: true, mode: 0o700 });
          await atomicWrite(logoPath, record, this.beforeRename);
          project.logo = record.logo;
        }
        workspaceChanged(this.dataDirectory);
        if (actor) await recordActivity(this.dataDirectory, { actor, action: 'project.update', projectId: id });
        return structuredClone(project);
      }
      if (input.repositories) await this.refuseManagedProjectBindings(input.repositories.map((binding) => binding.checkoutId));
      const before = structuredClone(project);
      if (input.name !== undefined) project.name = input.name.trim();
      if (input.repositories !== undefined) project.repositories = structuredClone(input.repositories);
      if (project.logo && !project.repositories.some(binding => same(binding,
        before.repositories.find(previous => previous.id === project.logo!.repositoryId)))) delete project.logo;
      if (same(before, project)) return structuredClone(project);
      const next = structuredClone(project);
      next.revision += 1;
      next.updatedAt = this.now().toISOString();
      durableProjectSchema.parse(next);
      await this.writeProject(next);
      if (actor) await recordActivity(this.dataDirectory, { actor, action: 'project.update', projectId: id });
      return structuredClone(next);
    });
  }

  async renameProjectWorktree(projectId: string, worktreeId: string, input: { name: string; expectedName: string }, actor?: ActivityActor) {
    return this.enqueue(async () => {
      await this.getProject(projectId);
      const { readWorktreeRecords } = await import('@/server/repository/managedWorktrees');
      const record = (await readWorktreeRecords(this.dataDirectory)).find(item =>
        item.session.projectId === projectId && item.session.worktree?.id === worktreeId);
      if (!record) throw new SessionStoreError('unknown', 'This worktree is no longer registered to this project.');
      const tree = record.session.worktree!;
      const currentName = await savedWorktreeName(this.dataDirectory, tree);
      if (currentName === input.name) return { name: currentName };
      // The branch or short-ID fallback is only a suggestion until the first explicit rename.
      if (currentName && currentName !== input.expectedName) return { currentName };
      await atomicWrite(await worktreeNamePath(this.dataDirectory, tree), input.name, this.beforeRename);
      workspaceChanged(this.dataDirectory);
      if (actor) await recordActivity(this.dataDirectory, { actor, action: 'project.update', projectId, checkoutId: record.checkoutId });
      return { name: input.name };
    });
  }

  async setProjectArchived(id: string, expectedRevision: number, archived: boolean, actor?: ActivityActor): Promise<DurableProject> {
    return this.enqueue(async () => {
      const project = await this.getProject(id);
      this.expectProjectRevision(project, expectedRevision);
      if (Boolean(project.archivedAt) === archived) return project;
      const now = this.now().toISOString();
      const updatedAt = now > project.updatedAt ? now : project.updatedAt;
      const previous = await this.readProjectArchive(id);
      const file = this.projectArchivePath(id);
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await atomicWrite(file, { archived, updatedAt, changes: (previous?.changes ?? 0) + 1 }, this.beforeRename);
      workspaceChanged(this.dataDirectory);
      if (actor) await recordActivity(this.dataDirectory, { actor, action: archived ? 'project.archive' : 'project.restore', projectId: id });
      if (archived) project.archivedAt = updatedAt;
      else delete project.archivedAt;
      return { ...project, revision: project.revision + 1, updatedAt };
    });
  }

  async deleteProject(id: string, expectedRevision: number, actor?: ActivityActor): Promise<{ detachedSessionCount: number }> {
    return this.enqueue(async () => {
      const project = await this.getProject(id);
      this.expectProjectRevision(project, expectedRevision);
      // Detaching cannot reach a newer CodeAI's session, and deleting would orphan its project link.
      if (await this.newerFormatSessionCount()) {
        throw new SessionStoreError(
          'unsupported-format',
          'A session written by a newer CodeAI may belong to this project. Delete the project from that version.',
        );
      }
      const [activeSessions, archivedSessions] = await Promise.all([
        this.listSessions({ includeBenched: true }),
        this.listArchivedSessions(),
      ]);
      const sessions = [...activeSessions, ...archivedSessions].filter((session) => session.projectId === id);
      const updatedAt = this.now().toISOString();
      for (const session of sessions) {
        delete session.projectId;
        session.revision += 1;
        session.updatedAt = updatedAt;
        durableSessionSchema.parse(session);
      }
      for (const session of sessions) {
        if (session.archivedAt) await this.writeArchivedSession(session);
        else await this.writeSession(session);
      }
      await unlink(this.projectPath(id));
      await unlink(this.projectLogoPath(id)).catch(() => undefined);
      await unlink(this.projectArchivePath(id)).catch(() => undefined);
      await syncDirectory(this.projectsDirectory);
      workspaceChanged(this.dataDirectory);
      if (actor) await recordActivity(this.dataDirectory, { actor, action: 'project.delete', projectId: id });
      return { detachedSessionCount: sessions.length };
    });
  }

  async listSessions(filter: { projectId?: string; loose?: boolean; includeBenched?: boolean } = {}): Promise<DurableSession[]> {
    await this.openStore();
    const sessions = await this.listSessionDirectory(this.sessionsDirectory, false);
    return sessions
      .filter(session => filter.includeBenched || !session.benchedAt)
      .filter((session) => (
        filter.loose ? !session.projectId : !filter.projectId || session.projectId === filter.projectId
      ))
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  async listArchivedSessions(filter: { projectId?: string; loose?: boolean } = {}): Promise<DurableSession[]> {
    await this.openStore();
    const sessions = await this.listSessionDirectory(this.archivedSessionsDirectory, true);
    return sessions
      .filter((session) => (
        filter.loose ? !session.projectId : !filter.projectId || session.projectId === filter.projectId
      ))
      .sort((left, right) => (
        (right.archivedAt || right.updatedAt).localeCompare(left.archivedAt || left.updatedAt)
      ));
  }

  /** Each poll stats files, reading and validating only changed histories. Concurrent polls share reads. */
  async listSessionSummaries({ archived = false, includeBenched = false } = {}): Promise<StoredSessionSummary[]> {
    await this.openStore();
    const directory = archived ? this.archivedSessionsDirectory : this.sessionsDirectory;
    const names = await this.boundedSessionFileNames(directory);
    const files = new Set(names.map(name => path.join(directory, name)));
    for (const file of this.sessionSummaries.keys()) {
      if (path.dirname(file) === directory && !files.has(file)) this.sessionSummaries.delete(file);
    }
    const summaries = await Promise.all([...files].map(async file => {
      try {
        const metadata = await stat(file, { bigint: true });
        const stamp = `${metadata.dev}:${metadata.ino}:${metadata.size}:${metadata.mtimeNs}:${metadata.ctimeNs}`;
        let cached = this.sessionSummaries.get(file);
        if (cached?.stamp !== stamp) {
          const value = this.readSessionFile(file).then(session => {
            const first = session.messages.find(message => message.role === 'user');
            const firstAcceptedAt = first?.turn?.acceptedAt ?? first?.createdAt;
            return { ...arenaSessionSummary(session), repositories: session.repositories,
              queuePredecessorSince: session.lastResumedAt && firstAcceptedAt && session.lastResumedAt > firstAcceptedAt
                ? session.lastResumedAt : firstAcceptedAt };
          }).catch(skipNewerFormat).catch(error => {
            // Do not let one failed read poison retries, or evict a newer in-flight version.
            if (this.sessionSummaries.get(file)?.value === value) this.sessionSummaries.delete(file);
            throw error;
          });
          cached = { stamp, value };
          this.sessionSummaries.set(file, cached);
        }
        return await cached.value;
      } catch (error) {
        // A manual archive/restore may move a file after listing or stat.
        if (isMissing(error)) return undefined;
        throw error;
      }
    }));
    return structuredClone(summaries.filter((session): session is StoredSessionSummary => (
      session !== undefined && Boolean(session.archivedAt) === archived && (includeBenched || !session.benchedAt)
    )).sort((left, right) => (
      (right.archivedAt || right.updatedAt).localeCompare(left.archivedAt || left.updatedAt)
    )));
  }

  /** Session files in active or archived storage that only a newer CodeAI can open. */
  async newerFormatSessionCount(): Promise<number> {
    await this.openStore();
    const scans = await Promise.all([
      this.scanSessionDirectory(this.sessionsDirectory),
      this.scanSessionDirectory(this.archivedSessionsDirectory),
    ]);
    return scans.reduce((total, scan) => total + scan.newerFormat, 0);
  }

  async getSession(id: string, { includeBenched = false } = {}): Promise<DurableSession> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new SessionStoreError('unknown', 'Unknown session');
    await this.openStore();
    try {
      const session = await this.readSessionFile(this.sessionPath(id));
      if (session.archivedAt) throw new SessionStoreError('unknown', 'Unknown session');
      if (session.benchedAt && !includeBenched) throw new SessionStoreError('conflict', 'This session is benched. Resume it from Arena.');
      return session;
    } catch (error) {
      if (isMissing(error)) throw new SessionStoreError('unknown', 'Unknown session');
      throw error;
    }
  }

  async getArchivedSession(id: string): Promise<DurableSession> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new SessionStoreError('unknown', 'Unknown archived session');
    await this.openStore();
    try {
      const session = await this.readSessionFile(this.archivedSessionPath(id));
      if (!session.archivedAt) throw new SessionStoreError('unknown', 'Unknown archived session');
      return session;
    } catch (error) {
      if (isMissing(error)) throw new SessionStoreError('unknown', 'Unknown archived session');
      throw error;
    }
  }

  async archiveSession(id: string, expectedRevision: number, agentCheckId?: string, beforeSave?: () => Promise<void>, actor?: ActivityActor): Promise<DurableSession> {
    return this.enqueue(async () => {
      const session = await this.getSession(id);
      this.expectRevision(session, expectedRevision);
      if (pendingWorktreeSwitch(session)) throw new SessionStoreError('conflict', 'Finish or cancel the worktree switch before archiving.');
      if (agentCheckId && (!session.allowAgentArchive || session.agentArchiveCheck?.id !== agentCheckId
        || session.agentArchiveCheck.status !== 'checking' || !completedArchiveReply(session, session.agentArchiveCheck.messageId))) {
        throw new SessionStoreError('conflict', 'This completion check is no longer current.');
      }
      await this.expectNoSessionAt(this.archivedSessionPath(id), 'Archive already contains this session.');
      const archived = structuredClone(session);
      for (const message of archived.messages) {
        if (message.role === 'user' && message.turn?.lifecycle === 'suspended') {
          message.status = 'cancelled';
          message.turn = { ...finishTurn(message.turn, 'cancelled'), history: 'saved' };
        }
      }
      if (agentCheckId) archived.agentArchiveCheck!.status = 'archived';
      else delete archived.agentArchiveCheck;
      archived.archivedAt = this.now().toISOString();
      archived.updatedAt = archived.archivedAt;
      archived.revision += 1;
      durableSessionSchema.parse(archived);
      await beforeSave?.();
      // The marker is written before the move so startup can finish an interrupted transition.
      await atomicWrite(this.sessionPath(id), archived, this.beforeRename);
      try {
        await rename(this.sessionPath(id), this.archivedSessionPath(id));
      } catch (error) {
        await atomicWrite(this.sessionPath(id), session, this.beforeRename).catch(() => undefined);
        throw error;
      }
      await Promise.all([syncDirectory(this.sessionsDirectory), syncDirectory(this.archivedSessionsDirectory)]);
      workspaceChanged(this.dataDirectory);
      const activityActor = agentCheckId ? automaticActivityActor : actor;
      if (activityActor) await recordActivity(this.dataDirectory, { actor: activityActor, sessionId: id, projectId: session.projectId,
        action: agentCheckId ? 'session.archive.completed' : activityActor.source === 'automatic' ? 'session.archive.inactive' : 'session.archive',
        requestId: agentCheckId });
      return structuredClone(archived);
    });
  }

  async setSessionBenched(id: string, expectedRevision: number, benched: boolean, actor?: ActivityActor): Promise<DurableSession> {
    return this.mutate(id, session => {
      this.expectRevision(session, expectedRevision);
      if (Boolean(session.benchedAt) === benched) return { result: session, changed: false };
      if (benched) {
        if (pendingWorktreeSwitch(session)) throw new SessionStoreError('conflict', 'Finish or cancel the worktree switch before benching.');
        if (session.messages.some(message => message.role === 'user' && message.turn?.lifecycle === 'suspended')) {
          throw new SessionStoreError('conflict', 'Wait for the suspended turn to finish before benching this session.');
        }
        upgradeSession(session, BENCHED_SESSION_VERSION);
        session.benchedAt = this.now().toISOString();
        delete session.agentArchiveCheck;
      } else {
        delete session.benchedAt;
        session.lastResumedAt = this.now().toISOString();
      }
      return { result: session, changed: true, activity: actor && { actor, sessionId: id, projectId: session.projectId,
        action: benched ? 'session.bench' : 'session.resume' } };
    }, { includeBenched: true });
  }

  /** Admission sees a settled snapshot and reserves before any archive/restore can change it. */
  withActiveSessionSnapshot<T>(admit: (sessions: StoredSessionSummary[]) => Promise<T>): Promise<T> {
    return this.enqueue(async () => admit(await this.listSessionSummaries()));
  }

  /** Pinned integrations must observe archive/Restore moves wholly before or after the snapshot. */
  withWorkspaceSummarySnapshot<T>(read: (snapshot: {
    projects: DurableProject[]; sessions: StoredSessionSummary[]; archivedSessions: StoredSessionSummary[];
  }) => T): Promise<T> {
    return this.enqueue(async () => read({ projects: await this.listProjects(),
      sessions: await this.listSessionSummaries(), archivedSessions: await this.listSessionSummaries({ archived: true }) }));
  }

  async restoreSession(id: string, expectedRevision: number, actor?: ActivityActor): Promise<DurableSession> {
    return this.enqueue(async () => {
      const session = await this.getArchivedSession(id);
      this.expectRevision(session, expectedRevision);
      await this.expectNoSessionAt(this.sessionPath(id), 'Active sessions already contain this session.');
      const restored = structuredClone(session);
      delete restored.archivedAt;
      delete restored.agentArchiveCheck;
      restored.updatedAt = this.now().toISOString();
      restored.revision += 1;
      durableSessionSchema.parse(restored);
      // Clearing the marker first lets startup finish an interrupted restore in the safe direction.
      await atomicWrite(this.archivedSessionPath(id), restored, this.beforeRename);
      try {
        await rename(this.archivedSessionPath(id), this.sessionPath(id));
      } catch (error) {
        await atomicWrite(this.archivedSessionPath(id), session, this.beforeRename).catch(() => undefined);
        throw error;
      }
      await Promise.all([syncDirectory(this.archivedSessionsDirectory), syncDirectory(this.sessionsDirectory)]);
      workspaceChanged(this.dataDirectory);
      if (actor) await recordActivity(this.dataDirectory, { actor, action: 'session.restore', sessionId: id, projectId: session.projectId });
      return structuredClone(restored);
    });
  }

  async findCreationReceipt(requestId: string): Promise<DurableSession | undefined> {
    return this.enqueue(() => this.readCreationReceipt(requestId));
  }

  private async readCreationReceipt(requestId: string): Promise<DurableSession | undefined> {
    await this.openStore();
    for (const directory of [this.sessionsDirectory, this.archivedSessionsDirectory]) {
      for (const name of await this.sessionFileNames(directory)) {
        const session = await this.readSessionFile(path.join(directory, name)).catch(skipNewerFormat);
        if (session?.creationReceipt?.requestId === requestId) return session;
      }
    }
  }

  async createSession(input: {
    execution?: AgentExecution;
    creationReceipt?: DurableSession['creationReceipt'];
    expectedProjectBindings?: string;
    sourceSessionId?: string;
    expectedSourceRevision?: number;
    expectedProjectRevision?: number;
    checkoutId?: string;
    projectId?: string;
    provider: AgentProvider;
    role?: AgentRole;
    instructions?: GlobalInstructionsChoice;
    allowAgentArchive?: boolean;
    /** Server-only preparation used by the recoverable worktree journal. */
    id?: string;
    worktree?: SessionWorktree;
    repositories?: RepositoryBinding[];
    persistWorktreeIntent?: (session: DurableSession) => Promise<void>;
    beforeSave?: () => Promise<void>;
    activityActor?: ActivityActor;
  }): Promise<DurableSession> {
    return this.enqueue(async () => {
      await this.openStore();
      if (input.creationReceipt) {
        const prior = await this.readCreationReceipt(input.creationReceipt.requestId);
        if (prior) {
          if (prior.creationReceipt!.fingerprint !== input.creationReceipt.fingerprint) {
            throw new SessionStoreError('conflict', 'Creation request id was already used with different choices.');
          }
          return structuredClone(prior);
        }
      }
      const names = (await Promise.all([
        this.sessionFileNames(this.sessionsDirectory),
        this.sessionFileNames(this.archivedSessionsDirectory),
      ])).flat();
      const { readWorktreeRecords, worktreeSessionReservations, worktreeSummary } = await import('@/server/repository/managedWorktrees');
      const records = await readWorktreeRecords(this.dataDirectory);
      const currentCount = names.length + await worktreeSessionReservations(this.dataDirectory, names);
      if (currentCount >= MAX_SESSIONS) throw new Error(`A host can contain at most ${MAX_SESSIONS} sessions.`);
      const now = this.now().toISOString();
      const id = input.id || randomUUID();
      const agentId = randomUUID();
      const role = input.role || 'coder';
      const source = input.sourceSessionId ? await this.getSession(input.sourceSessionId) : undefined;
      if (source && (input.projectId || input.checkoutId || !input.execution)) {
        throw new Error('A continuation requires an execution and inherits its source session bindings.');
      }
      if (source && input.expectedSourceRevision !== undefined && source.revision !== input.expectedSourceRevision) {
        throw new SessionStoreError('conflict', 'The source session changed. Refetch and retry the continuation.');
      }
      const project = input.projectId ? await this.getProject(input.projectId) : undefined;
      if (input.expectedProjectBindings) {
        const { projectBindingsFingerprint } = await import('./creationRequests');
        if (!project || projectBindingsFingerprint(project) !== input.expectedProjectBindings) {
          throw new SessionStoreError('conflict', 'The prepared project repositories changed. Prepare the session again.');
        }
      }
      if (input.expectedProjectRevision !== undefined && project?.revision !== input.expectedProjectRevision) {
        throw new SessionStoreError('conflict', 'The project changed before worktree creation. Refetch and retry.');
      }
      const projectId = source?.projectId || project?.id;
      if (project && input.checkoutId && !input.worktree) throw new Error('Choose a project or a checkout, not both.');
      const repositories = structuredClone(input.repositories || source?.repositories || (input.worktree ? undefined : project?.repositories) || (input.checkoutId ? [{
        id: randomUUID(), hostId: this.manifest!.host.id, checkoutId: input.checkoutId, role: 'primary' as const,
      }] : []));
      const managed = repositories.length === 1 ? records.find((record) => record.checkoutId === repositories[0].checkoutId) : undefined;
      const worktree = input.worktree || source?.worktree || (managed && (await worktreeSummary(managed, this.dataDirectory)).worktree);
      if (managed && !source && !input.persistWorktreeIntent) {
        const { resolveManagedWorktree } = await import('@/server/repository/managedWorktrees');
        await resolveManagedWorktree(managed, (await import('@/server/config')).getConfig());
      }
      if (input.execution === 'docker' && (repositories.length !== 1
        || repositories[0].role !== 'primary' || repositories[0].hostId !== this.manifest!.host.id)) {
        throw new Error('Docker requires exactly one primary repository on this machine.');
      }
      // A continuation keeps its source's choice unless the request names its own.
      const instructions = input.instructions ?? source?.instructions;
      if (isolatesLocalCodex(instructions, input.execution, input.provider)) {
        throw new SessionStoreError('conflict', LOCAL_CODEX_ISOLATION_MESSAGE);
      }
      const session: DurableSession = {
        version: worktree?.name ? HANDOFF_SESSION_VERSION : input.creationReceipt?.mcpLaunchFingerprint ? MCP_SESSION_VERSION : input.allowAgentArchive ? AGENT_ARCHIVE_SESSION_VERSION : input.creationReceipt ? SESSION_SETUP_VERSION : worktree ? input.execution === 'docker' ? 11 : 10 : instructions ? INSTRUCTIONS_SESSION_VERSION : SESSION_RECORD_VERSION,
        ...(input.allowAgentArchive ? { allowAgentArchive: true } : {}),
        ...(input.creationReceipt ? { creationReceipt: input.creationReceipt } : {}),
        ...(worktree ? { worktree } : {}),
        execution: input.execution || 'local',
        ...(instructions ? { instructions } : {}),
        revision: 0,
        id,
        title: `Session ${currentCount + 1}`,
        ...(projectId ? { projectId } : {}),
        repositories,
        createdAt: now,
        updatedAt: now,
        primaryAgentId: agentId,
        participants: [
          { id: humanParticipantId(id), kind: 'human', displayName: 'You' },
          {
            id: agentId,
            kind: 'agent',
            displayName: PROVIDER_LABELS[input.provider],
            provider: input.provider,
            role,
            defaultMode: AGENT_ROLE_DEFAULT_MODES[role],
            session: { provider: input.provider, started: false },
          },
        ],
        messages: [],
        pinnedDiagramIds: [],
        annotations: {},
        sketches: [],
      };
      durableSessionSchema.parse(session);
      await input.beforeSave?.();
      if (input.persistWorktreeIntent) await input.persistWorktreeIntent(session);
      else {
        await this.writeSession(session);
        await this.recordSessionCreation(session, input.activityActor);
      }
      return structuredClone(session);
    });
  }

  async prepareWorktreeSession(input: Parameters<SessionStore['createSession']>[0], persistIntent: (session: DurableSession) => Promise<void>): Promise<DurableSession> {
    // Preparation and its durable capacity reservation share the ordinary session creation queue.
    return this.createSession({ ...input, persistWorktreeIntent: persistIntent });
  }

  /** An intent owns this identity. Reconciliation must never overwrite a saved conversation. */
  async savePreparedWorktreeSession(prepared: DurableSession, actor?: ActivityActor): Promise<DurableSession> {
    return this.enqueue(async () => {
      await this.openStore();
      let existing: DurableSession | undefined;
      try { existing = await this.getSession(prepared.id, { includeBenched: true }); }
      catch (error) { if (sessionStoreErrorCode(error) !== 'unknown') throw error; }
      if (!existing) {
        try { existing = await this.getArchivedSession(prepared.id); }
        catch (error) { if (sessionStoreErrorCode(error) !== 'unknown') throw error; }
      }
      if (existing) {
        if (!same(existing.worktree, prepared.worktree) || !same(existing.repositories, prepared.repositories)) {
          throw new SessionStoreError('conflict', 'The recorded worktree session identity conflicts with a saved session.');
        }
        return structuredClone(existing);
      }
      durableSessionSchema.parse(prepared);
      if (!prepared.worktree) throw new Error('A prepared worktree session needs its provenance.');
      await this.writeSession(prepared);
      await this.recordSessionCreation(prepared, actor);
      return structuredClone(prepared);
    });
  }

  private async recordSessionCreation(session: DurableSession, actor?: ActivityActor): Promise<void> {
    if (actor) await recordActivity(this.dataDirectory, { actor, action: 'session.create',
      sessionId: session.id, projectId: session.projectId, participantId: session.primaryAgentId,
      requestId: session.creationReceipt?.requestId });
  }

  private async refuseManagedProjectBindings(checkoutIds: string[]): Promise<void> {
    if (!checkoutIds.length) return;
    const { readWorktreeRecords } = await import('@/server/repository/managedWorktrees');
    const records = await readWorktreeRecords(this.dataDirectory);
    if (records.some((record) => checkoutIds.includes(record.checkoutId))) {
      throw new SessionStoreError('conflict', 'Managed worktrees belong to sessions and cannot be added to a project’s ordinary repositories.');
    }
  }

  async updateWorktreeHandoff(id: string, update: (session: DurableSession) => boolean | Promise<boolean>): Promise<DurableSession> {
    return this.mutate(id, async session => {
      const changed = await update(session);
      if (changed) upgradeSession(session, HANDOFF_SESSION_VERSION);
      return { result: session, changed };
    });
  }

  async appendUserMessage(id: string, message: UserMessage, beforeSave?: (session: Readonly<DurableSession>) => Promise<void>, handoffId?: string): Promise<AppendUserMessageResult> {
    return this.mutate<AppendUserMessageResult>(id, async (session) => {
      const prior = session.messages.find((item) => item.id === message.id);
      if (prior) {
        const sameLogicalRequest = prior.role === 'user'
          && prior.authorId === message.authorId
          && prior.addressedParticipantId === message.addressedParticipantId
          && prior.text === message.text
          && prior.mode === message.mode
          && prior.level === message.level
          && prior.mcpFingerprint === message.mcpFingerprint
          && same(prior.diagramAttachments, message.diagramAttachments)
          && same(prior.reportAttachments ?? [], message.reportAttachments ?? [])
          && same(prior.imageAttachments ?? [], message.imageAttachments ?? [])
          && same(prior.fileAttachments ?? [], message.fileAttachments ?? [])
          && same(prior.activeFile ?? null, message.activeFile ?? null);
        if (!sameLogicalRequest) throw new Error('Message id was already used with different content');
        return { result: { session, appended: false }, changed: false };
      }
      const files = message.fileAttachments ?? [];
      validateTextFiles(files.map(({ name, text }) => ({ name, text })));
      const existingBytes = session.messages.reduce((sum, item) => sum + (item.role === 'user'
        ? (item.fileAttachments ?? []).reduce((total, file) => total + file.bytes, 0) : 0), 0);
      if (existingBytes + files.reduce((sum, file) => sum + file.bytes, 0) > MAX_SESSION_TEXT_FILE_BYTES) {
        throw new SessionStoreError('capacity', 'This session holds 8 MiB of text-file evidence. Start a new session to attach more files.');
      }
      const author = session.participants.find((participant) => participant.id === message.authorId);
      if (author?.kind !== 'human') throw new Error('The user message author is not a human in this session');
      if (!serverAgent(session, message.addressedParticipantId)) {
        throw new Error('The addressed participant is not an agent in this session');
      }
      upgradeForMessage(session, message);
      delete session.agentArchiveCheck;
      session.messages.push(structuredClone(message));
      session.messages = boundSessionActivity(session.messages, message.turn?.runId);
      if (session.messages.length === 1) session.title = message.text.trim().slice(0, 56) || 'Sketch session';
      durableSessionSchema.parse(session);
      await beforeSave?.(session);
      if (handoffId && session.checkoutHandoff?.requestId === handoffId && session.checkoutHandoff.state === 'bound') {
        session.checkoutHandoff.state = 'complete';
      }
      return { result: { session, appended: true }, changed: true };
    });
  }

  /** Registry admission holds execution while the canonical queued text is compared and saved. */
  async editQueuedMessage(id: string, runId: string, messageId: string, text: string, expectedText: string): Promise<DurableSession> {
    if (!text.trim() || text.length > MAX_MESSAGE_TEXT_CHARS) throw new SessionStoreError('conflict', 'Enter a message within the text limit.');
    return this.mutate(id, session => {
      const message = session.messages.find(item => item.id === messageId);
      if (!message || message.role !== 'user' || message.status !== 'sending'
        || message.turn?.runId !== runId || message.turn.lifecycle !== 'queued') {
        throw new SessionStoreError('conflict', 'This message is no longer queued. Reload the session.');
      }
      if (message.text === text) return { result: session, changed: false };
      if (message.text !== expectedText) throw new SessionStoreError('conflict', 'This queued message changed on another device. Reload the session before editing it again.');
      message.text = text;
      if (session.messages.length === 1) session.title = text.trim().slice(0, 56);
      return { result: session, changed: true };
    });
  }

  /** Serialized with transcript mutations; only the newest bounded display snapshot is retained. */
  async saveTurnActivity(id: string, turn: TurnRecord): Promise<DurableSession> {
    return this.mutate(id, session => {
      const message = session.messages.find(item => item.id === turn.userMessageId);
      if (!message || message.role !== 'user' || message.addressedParticipantId !== turn.participantId
        || message.turn && message.turn.runId !== turn.runId) throw new Error('Unknown turn owner');
      if (message.turn && message.turn.sequence > turn.sequence) return { result: session, changed: false };
      message.turn = { ...structuredClone(turn), history: 'saved' };
      upgradeForMessage(session, message);
      session.messages = boundSessionActivity(session.messages, turn.runId);
      return { result: session, changed: true, preserveRevision: true };
    });
  }

  async markMessageSteered(id: string, messageId: string, activeRunId: string): Promise<void> {
    await this.mutate(id, session => {
      const index = session.messages.findIndex(item => item.id === messageId);
      const message = session.messages[index];
      if (message?.role === 'user' && message.steeredRunId === activeRunId) return { result: undefined, changed: false };
      const activeIndex = session.messages.findIndex(item => item.role === 'user' && item.turn?.runId === activeRunId);
      if (activeIndex < 0 || index <= activeIndex || message?.role !== 'user' || message.turn?.lifecycle !== 'queued') {
        throw new SessionStoreError('conflict', 'That steering message is unavailable.');
      }
      message.status = 'sent';
      message.steeredRunId = activeRunId;
      delete message.turn;
      session.messages.splice(index, 1);
      let after = activeIndex + 1;
      for (const item of session.messages.slice(after)) {
        if (item.role !== 'user' || item.steeredRunId !== activeRunId) break;
        after += 1;
      }
      session.messages.splice(after, 0, message);
      if (session.version < STEERED_MESSAGE_SESSION_VERSION) session.version = STEERED_MESSAGE_SESSION_VERSION;
      return { result: undefined, changed: true };
    });
  }

  async failUserMessage(
    id: string,
    messageId: string,
    status: 'cancelled' | 'failed',
    delivery: 'not-sent' | 'possibly-sent',
  ): Promise<DurableSession> {
    return this.mutate(id, (session) => {
      const message = session.messages.find((item) => item.id === messageId);
      if (!message || message.role !== 'user') throw new Error('Unknown user message');
      if (message.status === status && message.delivery === delivery) return { result: session, changed: false };
      if (session.checkoutHandoff?.state === 'requested' && session.checkoutHandoff.continuation?.sourceMessageId === messageId) {
        delete session.checkoutHandoff;
      }
      message.status = status;
      message.delivery = delivery;
      if (message.turn) message.turn = { ...finishTurn(message.turn, status), history: 'saved' };
      session.messages = boundSessionActivity(session.messages, message.turn?.runId);
      return { result: session, changed: true };
    });
  }

  async suspendUserMessage(id: string, messageId: string): Promise<void> {
    await this.mutate(id, session => {
      const message = session.messages.find(item => item.id === messageId);
      if (!message || message.role !== 'user' || message.status !== 'sending' || !message.turn) throw new SessionStoreError('conflict', 'That turn can no longer be suspended.');
      message.turn = { ...finishTurn(message.turn, 'suspended'), history: 'saved' };
      upgradeForMessage(session, message);
      return { result: undefined, changed: true };
    });
  }

  async resumeSuspendedMessage(id: string, messageId: string, runId: string): Promise<DurableSession> {
    return this.mutate(id, session => {
      const message = session.messages.find(item => item.id === messageId);
      if (session.archivedAt || !message || message.role !== 'user' || message.status !== 'sending'
        || message.turn?.runId !== runId || message.turn.lifecycle !== 'suspended') throw new SessionStoreError('conflict', 'That suspended turn is no longer available.');
      message.turn = { ...message.turn, lifecycle: 'queued', sequence: message.turn.sequence + 1 };
      return { result: session, changed: true };
    });
  }

  /** Commits the assistant answer, user delivery state, and participant cursor in one revision. */
  async completeAssistantMessage(
    id: string,
    participantId: string,
    userMessageId: string,
    assistant: AssistantMessage,
    finalTurn?: TurnRecord,
  ): Promise<DurableSession> {
    return this.mutate(id, (session) => {
      const prior = session.messages.find((message) => message.id === assistant.id);
      if (prior) {
        if (!same(prior, assistant)) throw new Error('Assistant message id was already used with different content');
        return { result: session, changed: false };
      }
      const participant = serverAgent(session, participantId);
      if (!participant || assistant.authorId !== participantId) throw new Error('Unknown assistant message author');
      const user = session.messages.find((message) => message.id === userMessageId);
      if (!user || user.role !== 'user' || user.addressedParticipantId !== participantId) {
        throw new Error('Unknown addressed user message');
      }
      user.status = 'sent';
      if (finalTurn) {
        if (finalTurn.userMessageId !== user.id || finalTurn.participantId !== participantId || user.turn && user.turn.runId !== finalTurn.runId) throw new Error('Unknown final turn owner');
        user.turn = { ...structuredClone(finalTurn), history: 'saved' };
        upgradeForMessage(session, user);
      }
      const lifecycle = assistant.status === 'cleanup-unconfirmed' ? 'failed' : 'completed';
      if (user.turn && user.turn.lifecycle !== lifecycle) {
        user.turn = { ...finishTurn(user.turn, lifecycle), history: 'saved', incomplete: true };
      }
      delete user.delivery;
      upgradeForMessage(session, assistant);
      const userIndex = session.messages.indexOf(user);
      const nextTurn = session.messages.findIndex((item, index) => index > userIndex && item.role === 'user' && item.status === 'sending');
      session.messages.splice(nextTurn < 0 ? session.messages.length : nextTurn, 0, structuredClone(assistant));
      participant.lastObservedMessageId = assistant.id;
      session.messages = boundSessionActivity(session.messages, user.turn?.runId);
      return { result: session, changed: true };
    });
  }

  async saveGeneratedTitle(id: string, expectedTitle: string, firstReplyId: string, title: string): Promise<boolean> {
    return this.mutate(id, session => {
      if (session.title !== expectedTitle || session.messages.find(message => message.role === 'assistant')?.id !== firstReplyId
        || !title.trim() || title.length > 72 || session.title === title) return { result: false, changed: false };
      session.title = title;
      return { result: true, changed: true, preserveUpdatedAt: true };
    });
  }

  async setAgentArchiveAllowed(id: string, allowed: boolean, expectedAllowed: boolean, actor?: ActivityActor): Promise<DurableSession> {
    return this.mutate(id, session => {
      if (Boolean(session.allowAgentArchive) !== expectedAllowed) {
        throw new SessionStoreError('conflict', 'Archive permission changed on another device. Reload and try again.');
      }
      if (Boolean(session.allowAgentArchive) === allowed) return { result: session, changed: false };
      if (session.version === 3) session.execution = 'local';
      if (session.version < AGENT_ARCHIVE_SESSION_VERSION) session.version = AGENT_ARCHIVE_SESSION_VERSION;
      session.allowAgentArchive = allowed;
      delete session.agentArchiveCheck;
      return { result: session, changed: true, activity: actor && { actor, sessionId: id, projectId: session.projectId,
        action: allowed ? 'session.autoclose.enable' : 'session.autoclose.disable' } };
    });
  }

  async beginAgentArchiveCheck(id: string, check: AgentArchiveCheck): Promise<DurableSession> {
    return this.mutate(id, session => {
      if (pendingWorktreeSwitch(session) || !session.allowAgentArchive || !completedArchiveReply(session, check.messageId)) {
        throw new SessionStoreError('conflict', 'Only the latest completed reply can be checked with archive permission.');
      }
      session.agentArchiveCheck = { ...check, status: 'checking' };
      return { result: session, changed: true, preserveUpdatedAt: true };
    });
  }

  async finishAgentArchiveCheck(id: string, checkId: string, status: 'kept-open' | 'failed'): Promise<boolean> {
    return this.mutate(id, session => {
      if (!session.allowAgentArchive || session.agentArchiveCheck?.id !== checkId
        || !completedArchiveReply(session, session.agentArchiveCheck.messageId)) return { result: false, changed: false };
      session.agentArchiveCheck.status = status;
      return { result: true, changed: true, preserveUpdatedAt: true };
    });
  }

  async addAgent(
    id: string,
    provider: AgentProvider,
    role: AgentRole,
    requestId: string,
    beforeSave?: () => Promise<void>,
    actor?: ActivityActor,
  ): Promise<DurableSession> {
    return this.mutate(id, async (session) => {
      const prior = session.participants.find((item): item is ServerAgentParticipant => (
        item.kind === 'agent' && item.creationRequestId === requestId
      ));
      if (prior) {
        if (prior.provider !== provider || prior.role !== role) {
          throw new Error('Participant request id was already used with different parameters');
        }
        return { result: session, changed: false };
      }
      if (isolatesLocalCodex(session.instructions, session.execution, provider)) {
        throw new SessionStoreError('conflict', LOCAL_CODEX_ISOLATION_MESSAGE);
      }
      if (session.participants.filter((item) => item.kind === 'agent').length >= 8) {
        throw new Error('A session can contain at most 8 agents');
      }
      const rootName = session.participants.some((item) => item.displayName === PROVIDER_LABELS[provider])
        ? `${PROVIDER_LABELS[provider]} ${AGENT_ROLE_LABELS[role]}`
        : PROVIDER_LABELS[provider];
      let displayName = rootName;
      let suffix = 2;
      while (session.participants.some((item) => item.displayName === displayName)) displayName = `${rootName} ${suffix++}`;
      await beforeSave?.();
      const participantId = randomUUID();
      session.participants.push({
        id: participantId,
        kind: 'agent',
        displayName,
        provider,
        role,
        defaultMode: AGENT_ROLE_DEFAULT_MODES[role],
        session: { provider, started: false },
        creationRequestId: requestId,
      });
      return { result: session, changed: true, activity: actor && { actor, action: 'participant.add',
        sessionId: id, projectId: session.projectId, participantId, requestId } };
    });
  }

  async setPrimaryAgent(id: string, participantId: string, expectedRevision: number, actor?: ActivityActor): Promise<DurableSession> {
    return this.mutate(id, (session) => {
      this.expectRevision(session, expectedRevision);
      if (!serverAgent(session, participantId)) throw new Error('The main participant must be an agent in this session');
      if (session.primaryAgentId === participantId) return { result: session, changed: false };
      session.primaryAgentId = participantId;
      return { result: session, changed: true, activity: actor && { actor, action: 'participant.primary',
        sessionId: id, projectId: session.projectId, participantId } };
    });
  }

  async putAnnotation(
    id: string,
    annotation: DiagramAnnotation,
    expectedRevision: number,
  ): Promise<DurableSession> {
    return this.mutate(id, (session) => {
      this.expectRevision(session, expectedRevision);
      if (same(session.annotations[annotation.diagramId], annotation)) return { result: session, changed: false };
      if (hasSizedText(annotation.marks)) upgradeSession(session, RESIZED_TEXT_SESSION_VERSION);
      session.annotations[annotation.diagramId] = structuredClone(annotation);
      return { result: session, changed: true };
    });
  }

  async createSketch(id: string, sketch: SketchCanvas): Promise<DurableSession> {
    return this.mutate(id, (session) => {
      const prior = session.sketches.find((item) => item.id === sketch.id);
      if (prior) {
        if (!same(prior, sketch)) throw new Error('Sketch id was already used with different content');
        return { result: session, changed: false };
      }
      if (sketch.sessionId !== id || sketch.ordinal !== session.sketches.length + 1) {
        throw new Error('Sketch identity or ordinal is invalid for this session');
      }
      session.sketches.push(structuredClone(sketch));
      return { result: session, changed: true };
    });
  }

  async setPins(id: string, pinnedDiagramIds: string[], expectedRevision: number): Promise<DurableSession> {
    return this.mutate(id, (session) => {
      this.expectRevision(session, expectedRevision);
      if (same(session.pinnedDiagramIds, pinnedDiagramIds)) return { result: session, changed: false };
      session.pinnedDiagramIds = [...pinnedDiagramIds];
      return { result: session, changed: true };
    });
  }

  async setSessionRepositories(
    id: string,
    repositories: RepositoryBinding[],
    expectedRevision: number,
    actor?: ActivityActor,
  ): Promise<DurableSession> {
    return this.enqueue(async () => {
      const session = await this.getSession(id);
      this.expectRevision(session, expectedRevision);
      const repositoriesChanged = !same(session.repositories, repositories);
      if (repositoriesChanged && pendingWorktreeSwitch(session)) throw new SessionStoreError('conflict', 'Finish or cancel the worktree switch before changing repositories.');
      if (session.worktree) {
        if (repositoriesChanged) throw new SessionStoreError('conflict', 'Use the worktree action in Session actions to change this checkout.');
        return structuredClone(session);
      }
      await this.refuseManagedProjectBindings(repositories.map((binding) => binding.checkoutId));
      if (repositoriesChanged && session.execution === 'docker') {
        throw new Error('A Docker session’s repository binding is fixed. Create a new session to change it.');
      }
      const updatedAt = this.now().toISOString();

      let nextProject: DurableProject | undefined;
      if (session.projectId) {
        const project = await this.getProject(session.projectId);
        const known = new Set(project.repositories.map((repository) => `${repository.hostId}\0${repository.checkoutId}`));
        const additions = repositories.filter((repository) => !known.has(`${repository.hostId}\0${repository.checkoutId}`));
        if (additions.length) {
          nextProject = structuredClone(project);
          for (const addition of additions) {
            nextProject.repositories.push({
              ...structuredClone(addition),
              role: nextProject.repositories.some((repository) => repository.role === 'primary')
                ? 'reference'
                : addition.role,
            });
          }
          nextProject.revision += 1;
          nextProject.updatedAt = updatedAt;
          durableProjectSchema.parse(nextProject);
        }
      }

      if (nextProject) await this.writeProject(nextProject);
      if (!repositoriesChanged) return structuredClone(session);

      const nextSession = structuredClone(session);
      nextSession.repositories = structuredClone(repositories);
      nextSession.revision += 1;
      nextSession.updatedAt = updatedAt;
      durableSessionSchema.parse(nextSession);
      await this.writeSession(nextSession);
      if (actor) await recordActivity(this.dataDirectory, { actor, action: 'session.repositories', sessionId: id, projectId: session.projectId });
      return structuredClone(nextSession);
    });
  }

  async saveContextUsage(id: string, participantId: string, usage: AgentContextUsage): Promise<void> {
    const parsed = agentContextUsageSchema.parse(usage);
    await this.mutate(id, (session) => {
      const participant = serverAgent(session, participantId);
      if (!participant) throw new Error('Unknown agent participant');
      if (same(participant.contextUsage, parsed)) return { result: undefined, changed: false };
      participant.contextUsage = parsed;
      if (session.version === 3) session.execution = 'local';
      if (session.version < CONTEXT_USAGE_SESSION_VERSION) session.version = CONTEXT_USAGE_SESSION_VERSION;
      return { result: undefined, changed: true };
    });
  }

  async markProviderSessionStarted(
    id: string,
    participantId: string,
    provider: AgentProvider,
    sessionId: string,
    worktreeTool = false,
  ): Promise<DurableSession> {
    if (!sessionId.trim()) throw new Error('Agent initialized an invalid session');
    return this.mutate(id, (session) => {
      const participant = serverAgent(session, participantId);
      if (!participant) throw new Error('Unknown agent participant');
      if (participant.provider !== provider) throw new Error('Agent initialized the wrong provider session');
      if (participant.session.started && participant.session.sessionId !== sessionId
        && !(provider === 'codex' && Boolean(participant.session.worktreeTool) !== worktreeTool)) {
        throw new Error('Agent initialized an unexpected session');
      }
      const next = { provider, started: true as const, sessionId, hostId: this.manifest!.host.id, ...(worktreeTool ? { worktreeTool: true } : {}) };
      if (worktreeTool) upgradeSession(session, HANDOFF_SESSION_VERSION);
      if (same(participant.session, next)) return { result: session, changed: false };
      participant.session = next;
      return { result: session, changed: true };
    });
  }

  async close(): Promise<void> {
    await this.releaseWriterLock();
    this.opening = undefined;
    this.manifest = undefined;
    this.sessionSummaries.clear();
  }

  private async releaseWriterLock(): Promise<void> {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = undefined;
    const handle = this.lockHandle;
    this.lockHandle = undefined;
    if (!handle) return;
    await handle.close().catch(() => undefined);
    try {
      const current = writerLockSchema.parse(JSON.parse(await readFile(this.lockPath, 'utf8'))) as WriterLock;
      if (current.ownerToken === this.ownerToken) await unlink(this.lockPath);
    } catch {
      // A stale owner must never remove a successor's lock, and a missing lock is already released.
    }
  }

  private sessionPath(id: string): string {
    return path.join(this.sessionsDirectory, `${id}.json`);
  }

  private archivedSessionPath(id: string): string {
    return path.join(this.archivedSessionsDirectory, `${id}.json`);
  }

  private projectPath(id: string): string {
    return path.join(this.projectsDirectory, `${id}.json`);
  }

  private expectRevision(session: DurableSession, expectedRevision: number): void {
    if (session.revision !== expectedRevision) {
      throw new SessionStoreError(
        'conflict',
        `Session changed on another client (expected revision ${expectedRevision}, current revision ${session.revision}). Refetch and retry.`,
      );
    }
  }

  private expectProjectRevision(project: DurableProject, expectedRevision: number): void {
    if (project.revision !== expectedRevision) {
      throw new SessionStoreError(
        'conflict',
        `Project changed on another client (expected revision ${expectedRevision}, current revision ${project.revision}). Refetch and retry.`,
      );
    }
  }

  private async readProjectFile(filePath: string): Promise<DurableProject> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(filePath, 'utf8')) as unknown;
    } catch (error) {
      if (isMissing(error)) throw error;
      throw new SessionStoreError(
        'corrupt',
        `Project store contains an unreadable project file (${path.basename(filePath)}). Restore the whole ${STORE_DIRECTORY} directory from backup.`,
      );
    }
    const result = durableProjectSchema.safeParse(parsed);
    if (!result.success) {
      throw new SessionStoreError(
        'corrupt',
        `Project store contains an invalid project file (${path.basename(filePath)}). Restore the whole ${STORE_DIRECTORY} directory from backup.`,
      );
    }
    const project = result.data as DurableProject;
    // Both files contribute to the public revision, even when a rollback edits only the v1 base.
    const archive = await this.readProjectArchive(project.id);
    if (archive) {
      if (archive.archived) project.archivedAt = archive.updatedAt;
      project.revision += archive.changes;
      if (archive.updatedAt > project.updatedAt) project.updatedAt = archive.updatedAt;
    }
    // Decorative metadata stays outside the strict v1 record so a managed rollback can read it.
    try {
      const record = projectLogoRecordSchema.parse(JSON.parse(await readFile(this.projectLogoPath(project.id), 'utf8')));
      if (project.repositories.some(binding => same(binding, record.repository))) project.logo = record.logo;
    } catch { /* Missing, stale or damaged decoration must not hide the project. */ }
    return project;
  }

  private async readSessionFile(filePath: string): Promise<DurableSession> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(filePath, 'utf8')) as unknown;
    } catch (error) {
      if (isMissing(error)) throw error;
      throw new SessionStoreError(
        'corrupt',
        `Session store contains an unreadable session file (${path.basename(filePath)}). Restore the whole ${STORE_DIRECTORY} directory from backup.`,
      );
    }
    if (isNewerFormatSession(parsed, filePath)) throw new SessionStoreError('unsupported-format', NEWER_FORMAT_MESSAGE);
    const result = durableSessionSchema.safeParse(parsed);
    if (!result.success) {
      throw new SessionStoreError(
        'corrupt',
        `Session store contains an invalid session file (${path.basename(filePath)}). Restore the whole ${STORE_DIRECTORY} directory from backup.`,
      );
    }
    return result.data as DurableSession;
  }

  private async writeSession(session: DurableSession): Promise<void> {
    durableSessionSchema.parse(session);
    await atomicWrite(this.sessionPath(session.id), session, this.beforeRename);
    workspaceChanged(this.dataDirectory);
  }

  private async writeArchivedSession(session: DurableSession): Promise<void> {
    durableSessionSchema.parse(session);
    if (!session.archivedAt) throw new SessionStoreError('corrupt', 'An archived session requires archivedAt.');
    await atomicWrite(this.archivedSessionPath(session.id), session, this.beforeRename);
    workspaceChanged(this.dataDirectory);
  }

  private async expectNoSessionAt(filePath: string, message: string): Promise<void> {
    const existing = await stat(filePath).catch((error: unknown) => {
      if (isMissing(error)) return undefined;
      throw error;
    });
    if (existing) throw new SessionStoreError('corrupt', message);
  }

  private async sessionFileNames(directory: string): Promise<string[]> {
    const entries = await readdir(directory, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && /^[0-9a-f-]{36}\.json$/i.test(entry.name))
      .map((entry) => entry.name)
      .sort();
  }

  private async listSessionDirectory(directory: string, archived: boolean): Promise<DurableSession[]> {
    const { sessions } = await this.scanSessionDirectory(directory);
    return sessions.filter((session) => archived ? Boolean(session.archivedAt) : !session.archivedAt);
  }

  private async boundedSessionFileNames(directory: string): Promise<string[]> {
    const [activeNames, archivedNames] = await Promise.all([
      this.sessionFileNames(this.sessionsDirectory),
      this.sessionFileNames(this.archivedSessionsDirectory),
    ]);
    if (activeNames.length + archivedNames.length > MAX_SESSIONS) {
      throw new SessionStoreError('corrupt', `Session store exceeds its ${MAX_SESSIONS}-file safety bound.`);
    }
    return directory === this.sessionsDirectory ? activeNames : archivedNames;
  }

  /** Reads one directory under the whole store's file bound; newer-format files are counted, not read. */
  private async scanSessionDirectory(directory: string): Promise<{ sessions: DurableSession[]; newerFormat: number }> {
    const names = await this.boundedSessionFileNames(directory);
    const read = await Promise.all(names.map((name) => (
      // An archive/restore can move a file between the directory listing and its read.
      this.readSessionFile(path.join(directory, name)).catch((error) => isMissing(error) ? null : skipNewerFormat(error))
    )));
    const sessions = read.filter((session) => session != null);
    return { sessions, newerFormat: read.filter((session) => session === undefined).length };
  }

  private async writeProject(project: DurableProject): Promise<void> {
    durableProjectSchema.parse(project);
    const { logo: _logo, archivedAt: _archivedAt, ...base } = project;
    base.revision -= (await this.readProjectArchive(project.id))?.changes ?? 0;
    await atomicWrite(this.projectPath(project.id), base, this.beforeRename);
    if (!_logo) await unlink(this.projectLogoPath(project.id)).catch(() => undefined);
    workspaceChanged(this.dataDirectory);
  }

  private projectLogoPath(id: string): string {
    return path.join(this.storeDirectory, 'project-logos', `${id}.json`);
  }

  private projectArchivePath(id: string): string {
    return path.join(this.storeDirectory, 'project-archives', `${id}.json`);
  }

  private async readProjectArchive(id: string) {
    try {
      return projectArchiveRecordSchema.parse(JSON.parse(await readFile(this.projectArchivePath(id), 'utf8')));
    } catch (error) {
      if (!isMissing(error)) throw new SessionStoreError('corrupt', 'Could not read the project archive state.');
    }
  }

  private async mutate<T>(
    id: string,
    operation: (session: DurableSession) => MutationResult<T> | Promise<MutationResult<T>>,
    options?: { includeBenched: boolean },
  ): Promise<T> {
    return this.enqueue(async () => {
      const session = await this.getSession(id, options);
      const outcome = await operation(session);
      if (outcome.changed) {
        if (!outcome.preserveRevision) session.revision += 1;
        if (!outcome.preserveUpdatedAt) session.updatedAt = this.now().toISOString();
        await this.writeSession(session);
        if (outcome.activity) await recordActivity(this.dataDirectory, outcome.activity);
      }
      return structuredClone(outcome.result);
    });
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mutationQueue.then(operation);
    this.mutationQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  private async openStore(): Promise<void> {
    if (this.manifest && this.lockHandle) return;
    this.opening ??= this.initialize().catch(async (error) => {
      this.opening = undefined;
      await this.close();
      throw error;
    });
    await this.opening;
  }

  private async initialize(): Promise<void> {
    await mkdir(this.dataDirectory, { recursive: true, mode: 0o700 });
    await chmod(this.dataDirectory, 0o700).catch(() => undefined);
    let createdStore = false;
    try {
      await mkdir(this.storeDirectory, { mode: 0o700 });
      createdStore = true;
    } catch (error) {
      if (!isExists(error)) throw error;
    }
    await chmod(this.storeDirectory, 0o700);

    try {
      await this.acquireWriterLock();
      if (createdStore) await this.initializeNewStore();
      else await this.openExistingStore();
    } catch (error) {
      if (createdStore) {
        await this.releaseWriterLock();
        await rm(this.storeDirectory, { recursive: true, force: true });
      }
      throw error;
    }
  }

  private async initializeNewStore(): Promise<void> {
    const previousStoreDirectory = path.join(this.dataDirectory, PREVIOUS_STORE_DIRECTORY);
    const legacyStoreDirectory = path.join(this.dataDirectory, LEGACY_STORE_DIRECTORY);
    const previousStore = await stat(previousStoreDirectory).catch((error: unknown) => {
      if (isMissing(error)) return undefined;
      throw error;
    });
    const legacyStore = previousStore ? undefined : await stat(legacyStoreDirectory).catch((error: unknown) => {
      if (isMissing(error)) return undefined;
      throw error;
    });
    const sourceStore = previousStore ? previousStoreDirectory : legacyStore ? legacyStoreDirectory : undefined;

    if (!sourceStore) {
      const manifest: StoreManifest = {
        version: STORE_FORMAT_VERSION,
        host: { id: randomUUID(), label: this.hostLabel },
      };
      await mkdir(this.sessionsDirectory, { mode: 0o700 });
      await mkdir(this.archivedSessionsDirectory, { mode: 0o700 });
      await mkdir(this.projectsDirectory, { mode: 0o700 });
      await atomicWrite(this.manifestPath, manifest, this.beforeRename);
      this.manifest = manifest;
      return;
    }
    if (!(previousStore || legacyStore)!.isDirectory()) {
      throw new SessionStoreError('corrupt', `${path.basename(sourceStore)} exists but is not a directory.`);
    }

    let parsedSourceManifest: unknown;
    try {
      parsedSourceManifest = JSON.parse(await readFile(path.join(sourceStore, 'manifest.json'), 'utf8'));
    } catch {
      throw new SessionStoreError('corrupt', `Previous session store manifest is invalid in ${path.basename(sourceStore)}.`);
    }
    const sourceManifest = manifestSchema.safeParse(parsedSourceManifest);
    if (!sourceManifest.success) {
      throw new SessionStoreError('corrupt', `Previous session store manifest is invalid in ${path.basename(sourceStore)}.`);
    }

    const sourceRecordsDirectory = previousStore
      ? path.join(previousStoreDirectory, 'sessions')
      : path.join(legacyStoreDirectory, LEGACY_RECORDS_DIRECTORY);
    const entries = await readdir(sourceRecordsDirectory, { withFileTypes: true }).catch((error: unknown) => {
      if (isMissing(error)) return [];
      throw error;
    });
    const names = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      .map((entry) => entry.name)
      .sort();
    if (names.length > MAX_SESSIONS) {
      throw new SessionStoreError('corrupt', `Previous session store exceeds its ${MAX_SESSIONS}-file safety bound.`);
    }

    await mkdir(this.sessionsDirectory, { mode: 0o700 });
    await mkdir(this.archivedSessionsDirectory, { mode: 0o700 });
    await mkdir(this.projectsDirectory, { mode: 0o700 });
    for (const name of names) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(await readFile(path.join(sourceRecordsDirectory, name), 'utf8'));
      } catch {
        throw new SessionStoreError('corrupt', `Previous session store contains an unreadable record (${name}).`);
      }
      const migrated = previousStore
        ? previousDurableSessionSchema.safeParse(parsed)
        : legacyDurableSessionSchema.safeParse(parsed);
      if (!migrated.success || name !== `${migrated.data.id}.json`) {
        throw new SessionStoreError('corrupt', `Previous session store contains an invalid record (${name}).`);
      }
      await atomicWrite(this.sessionPath(migrated.data.id), migrated.data, this.beforeRename);
    }

    const manifest = sourceManifest.data as StoreManifest;
    await atomicWrite(this.manifestPath, manifest, this.beforeRename);
    this.manifest = manifest;
    console.info(`CodeAI upgraded ${names.length} session record${names.length === 1 ? '' : 's'} from ${path.basename(sourceStore)} to ${STORE_DIRECTORY}.`);
  }

  private async openExistingStore(): Promise<void> {
    let parsedManifest: unknown;
    try {
      parsedManifest = JSON.parse(await readFile(this.manifestPath, 'utf8'));
    } catch {
      throw new SessionStoreError(
        'corrupt',
        `Session store manifest is invalid. Restore the whole ${STORE_DIRECTORY} directory from backup.`,
      );
    }
    const manifest = manifestSchema.safeParse(parsedManifest);
    if (!manifest.success) {
      throw new SessionStoreError(
        'corrupt',
        `Session store manifest is invalid. Restore the whole ${STORE_DIRECTORY} directory from backup.`,
      );
    }
    this.manifest = manifest.data as StoreManifest;
    await mkdir(this.sessionsDirectory, { recursive: true, mode: 0o700 });
    await mkdir(this.archivedSessionsDirectory, { recursive: true, mode: 0o700 });
    await mkdir(this.projectsDirectory, { recursive: true, mode: 0o700 });
    await chmod(this.sessionsDirectory, 0o700);
    await chmod(this.archivedSessionsDirectory, 0o700);
    await chmod(this.projectsDirectory, 0o700);
    await this.finishInterruptedSessionTransitions();
    // Only a waiting request with a durable, unclaimed journal can safely survive process exit.
    const journal = new SuspendedTurns(this.dataDirectory);
    for (const name of await this.sessionFileNames(this.sessionsDirectory)) {
      const session = await this.readSessionFile(path.join(this.sessionsDirectory, name)).catch(skipNewerFormat);
      if (!session) continue;
      let changed = false;
      for (const message of session.messages) {
        if (message.role !== 'user' || !message.turn || !['queued', 'running'].includes(message.turn.lifecycle)) continue;
        const pending = message.turn.lifecycle === 'queued' ? await journal.get(message.turn.runId) : undefined;
        const waiting = pending?.state === 'ready' && pending.request.sessionId === session.id
          && pending.request.messageId === message.id;
        message.turn = { ...finishTurn(message.turn, waiting ? 'suspended' : 'interrupted'), history: 'saved' };
        if (waiting) upgradeForMessage(session, message);
        else { message.status = 'failed'; message.delivery = 'possibly-sent'; }
        changed = true;
      }
      if (changed) { session.revision += 1; session.messages = boundSessionActivity(session.messages); await this.writeSession(session); }
    }
  }

  private async finishInterruptedSessionTransitions(): Promise<void> {
    const [activeNames, archivedNames] = await Promise.all([
      this.sessionFileNames(this.sessionsDirectory),
      this.sessionFileNames(this.archivedSessionsDirectory),
    ]);
    if (activeNames.length + archivedNames.length > MAX_SESSIONS) {
      throw new SessionStoreError('corrupt', `Session store exceeds its ${MAX_SESSIONS}-file safety bound.`);
    }
    const duplicate = activeNames.find((name) => archivedNames.includes(name));
    if (duplicate) {
      throw new SessionStoreError('corrupt', `Session exists in both active and archived storage (${duplicate}).`);
    }
    for (const name of activeNames) {
      const session = await this.readSessionFile(path.join(this.sessionsDirectory, name)).catch(skipNewerFormat);
      if (session?.archivedAt) await rename(this.sessionPath(session.id), this.archivedSessionPath(session.id));
    }
    for (const name of archivedNames) {
      const session = await this.readSessionFile(path.join(this.archivedSessionsDirectory, name)).catch(skipNewerFormat);
      if (session && !session.archivedAt) await rename(this.archivedSessionPath(session.id), this.sessionPath(session.id));
    }
    await Promise.all([syncDirectory(this.sessionsDirectory), syncDirectory(this.archivedSessionsDirectory)]);
  }

  private lockRecord(): WriterLock {
    return {
      version: STORE_FORMAT_VERSION,
      ownerToken: this.ownerToken,
      pid: this.lockPid,
      hostname: this.lockHostname,
      heartbeat: this.now().toISOString(),
    };
  }

  private async acquireWriterLock(): Promise<void> {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        const handle = await open(this.lockPath, 'wx+', 0o600);
        this.lockHandle = handle;
        await this.writeHeartbeat();
        this.heartbeat = setInterval(() => { void this.writeHeartbeat().catch(() => undefined); }, this.heartbeatMs);
        this.heartbeat.unref?.();
        return;
      } catch (error) {
        if (!isExists(error)) throw error;
      }

      const existing = await this.readExistingLock();
      const ownerIsDead = existing?.hostname === this.lockHostname && !localProcessIsAlive(existing.pid);
      if (existing && !ownerIsDead && this.now().getTime() - Date.parse(existing.heartbeat) <= this.lockStaleMs) {
        throw new SessionStoreError(
          'locked',
          `Session store is already open by pid ${existing.pid} on ${existing.hostname} (heartbeat ${existing.heartbeat}).`,
        );
      }
      const staleName = path.join(this.storeDirectory, `.writer.lock.stale-${existing?.ownerToken || randomUUID()}`);
      try {
        await rename(this.lockPath, staleName);
      } catch (error) {
        if (isMissing(error)) continue;
        throw error;
      }
      await unlink(staleName).catch(() => undefined);
    }
    throw new SessionStoreError('locked', 'Session store lock changed repeatedly; retry after the other writer stops.');
  }

  private async readExistingLock(): Promise<WriterLock | undefined> {
    try {
      const raw = await readFile(this.lockPath, 'utf8');
      const parsed = writerLockSchema.safeParse(JSON.parse(raw));
      if (parsed.success) return parsed.data as WriterLock;
    } catch (error) {
      if (isMissing(error)) return undefined;
    }
    const metadata = await stat(this.lockPath).catch(() => undefined);
    if (metadata && this.now().getTime() - metadata.mtimeMs <= this.lockStaleMs) {
      throw new SessionStoreError('locked', 'Session store has a recent unreadable writer lock; retry after its owner exits.');
    }
    return undefined;
  }

  private async writeHeartbeat(): Promise<void> {
    if (!this.lockHandle) return;
    const contents = json(this.lockRecord());
    await this.lockHandle.write(contents, 0, 'utf8');
    await this.lockHandle.truncate(Buffer.byteLength(contents));
    await this.lockHandle.sync();
  }
}

type SessionStoreGlobal = typeof globalThis & {
  __codeAiSessionStores?: Map<string, SessionStore>;
};

/** Route handlers are compiled separately; this map makes the writer queue process-wide. */
export function getSessionStore(
  dataDirectory: string,
  hostLabel?: string,
): SessionStore {
  const scope = globalThis as SessionStoreGlobal;
  const stores = (scope.__codeAiSessionStores ??= new Map());
  let store = stores.get(dataDirectory);
  if (!store) {
    store = new SessionStore(dataDirectory, { hostLabel });
    stores.set(dataDirectory, store);
  }
  return store;
}

export function sessionStoreErrorCode(error: unknown): SessionStoreErrorCode | undefined {
  // Route handlers may be compiled into separate bundles, so an error thrown by the process-wide
  // store is not guaranteed to share this bundle's class identity.
  return error instanceof Error && error.name === 'SessionStoreError'
    ? (error as SessionStoreError).code
    : undefined;
}

export function sessionStoreStatus(error: unknown): number {
  const code = sessionStoreErrorCode(error);
  if (!code) return 400;
  if (code === 'unknown') return 404;
  if (code === 'capacity') return 413;
  if (code === 'conflict' || code === 'locked' || code === 'unsupported-format') return 409;
  return 500;
}
