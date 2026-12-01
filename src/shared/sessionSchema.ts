import { checkoutHandoffSchema, worktreeSwitchSchema } from './worktreeHandoff';
import { turnRecordSchema } from './turnActivitySchema';
import { ACTIVITY_LIMITS, serializedBytes, type TurnRecord } from './turnActivity';
import { z } from 'zod';
import { AGENT_MODES, isNativeMessage, LAUNCH_MODES } from './agentModes';
import { IMMERSIVE_REPORT_ID } from './immersiveReport';
import { MAX_REPORTS_PER_MESSAGE, MAX_TEXT_FILES_PER_MESSAGE, TEXT_MARK_FONT_SIZE } from './limits';
import { textFileRecordSchema } from './textFiles';
import { activeFileContextSchema } from './activeFileContext';
import type { DrawingMark } from './types';

const finite = z.number().finite().min(-1_000_000).max(1_000_000);
const dateTime = z.string().datetime();
const participantId = z.string().trim().min(1).max(160);
const checkoutId = z.string().trim().min(1).max(128);
const agentProvider = z.enum(['claude', 'codex']);
const agentRole = z.enum(['orchestrator', 'coder', 'reviewer', 'tester', 'custom']);
const agentMode = z.enum(AGENT_MODES);
export const globalInstructionsChoiceSchema = z.enum(['global', 'isolated']);
/** A role default is never Auto. */
const roleDefaultMode = z.enum(LAUNCH_MODES);

const point = z.object({
  x: finite,
  y: finite,
  pressure: z.number().finite().min(0).max(1).optional(),
}).strict();

const markBase = {
  id: z.string().uuid(),
  origin: z.literal('user'),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  createdAt: dateTime,
};

export const textMarkFontSizeSchema = z.number().min(TEXT_MARK_FONT_SIZE.min).max(TEXT_MARK_FONT_SIZE.max);

export const drawingMarkSchema = z.discriminatedUnion('kind', [
  z.object({ ...markBase, kind: z.literal('pen'), points: z.array(point).min(1).max(5_000) }).strict(),
  z.object({ ...markBase, kind: z.literal('rectangle'), x: finite, y: finite, width: finite, height: finite }).strict(),
  z.object({ ...markBase, kind: z.literal('arrow'), start: point, end: point }).strict(),
  z.object({
    ...markBase, kind: z.literal('text'), x: finite, y: finite, text: z.string().trim().min(1).max(500),
    fontSize: textMarkFontSizeSchema.optional(),
  }).strict(),
]);

export function hasSizedText(marks: readonly DrawingMark[]): boolean {
  return marks.some((mark) => mark.kind === 'text' && mark.fontSize !== undefined);
}

export const diagramAnnotationSchema = z.object({
  version: z.literal(1),
  diagramId: z.string().uuid(),
  marks: z.array(drawingMarkSchema).max(500),
  updatedAt: dateTime,
}).strict();

export const sketchCanvasSchema = z.object({
  id: z.string().uuid(),
  sessionId: z.string().uuid(),
  ordinal: z.number().int().positive(),
  createdAt: dateTime,
  viewBox: z.tuple([finite, finite, finite.positive(), finite.positive()]),
}).strict();

export const repositoryBindingSchema = z.object({
  id: z.string().uuid(),
  hostId: z.string().uuid(),
  checkoutId,
  role: z.enum(['primary', 'reference']),
}).strict();

function validateRepositoryBindings(
  repositories: Array<{ id: string; hostId: string; checkoutId: string; role: string }>,
  ctx: z.RefinementCtx,
): void {
  const bindingIds = repositories.map((repository) => repository.id);
  const checkoutKeys = repositories.map((repository) => `${repository.hostId}\0${repository.checkoutId}`);
  if (new Set(bindingIds).size !== bindingIds.length) {
    ctx.addIssue({ code: 'custom', message: 'Repository binding ids must be unique.', path: ['repositories'] });
  }
  if (new Set(checkoutKeys).size !== checkoutKeys.length) {
    ctx.addIssue({ code: 'custom', message: 'A checkout may be bound only once per host.', path: ['repositories'] });
  }
  if (repositories.filter((repository) => repository.role === 'primary').length > 1) {
    ctx.addIssue({ code: 'custom', message: 'A record may have at most one primary repository.', path: ['repositories'] });
  }
}

export const projectLogoSchema = z.object({
  repositoryId: z.string().uuid(),
  path: z.string().trim().min(1).max(4096).refine(value =>
    !/[\u0000-\u001f\u007f\\]/.test(value)
    && !value.split('/').some(part => ['', '.', '..', '.git'].includes(part))
    && !/^[a-z]:/i.test(value)
    && /\.(png|jpe?g|gif|webp|svg|ico)$/i.test(value),
  'Choose a PNG, JPEG, GIF, WebP, SVG or ICO path relative to the repository.'),
}).strict();

export const durableProjectSchema = z.object({
  version: z.literal(1),
  revision: z.number().int().nonnegative(),
  id: z.string().uuid(),
  name: z.string().trim().min(1).max(200),
  repositories: z.array(repositoryBindingSchema).max(32),
  logo: projectLogoSchema.optional(),
  archivedAt: dateTime.optional(),
  createdAt: dateTime,
  updatedAt: dateTime,
}).strict().superRefine((project, ctx) => {
  validateRepositoryBindings(project.repositories, ctx);
  if (project.logo && !project.repositories.some(binding => binding.id === project.logo!.repositoryId)) {
    ctx.addIssue({ code: 'custom', message: 'The logo must belong to a project repository.', path: ['logo'] });
  }
});

export const providerSessionRefSchema = z.discriminatedUnion('started', [
  z.object({ provider: agentProvider, started: z.literal(false) }).strict(),
  z.object({
    provider: agentProvider,
    started: z.literal(true),
    worktreeTool: z.boolean().optional(),
    sessionId: z.string().trim().min(1).max(1_000),
    hostId: z.string().uuid(),
  }).strict(),
]);

export const humanParticipantSchema = z.object({
  id: participantId,
  kind: z.literal('human'),
  displayName: z.string().trim().min(1).max(160),
}).strict();

export const agentContextUsageSchema = z.object({
  usedTokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  model: z.string().min(1).max(200).optional(),
  contextWindow: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
}).strict();

export const publicAgentParticipantSchema = z.object({
  id: participantId,
  kind: z.literal('agent'),
  displayName: z.string().trim().min(1).max(160),
  provider: agentProvider,
  role: agentRole,
  defaultMode: roleDefaultMode,
  contextUsage: agentContextUsageSchema.optional(),
}).strict();

export const serverAgentParticipantSchema = publicAgentParticipantSchema.extend({
  session: providerSessionRefSchema,
  lastObservedMessageId: z.string().uuid().optional(),
  creationRequestId: z.string().uuid().optional(),
}).strict().superRefine((participant, ctx) => {
  if (participant.session.provider !== participant.provider) {
    ctx.addIssue({ code: 'custom', message: 'Agent and session providers must match.', path: ['session', 'provider'] });
  }
});

export const participantSchema = z.discriminatedUnion('kind', [
  humanParticipantSchema,
  publicAgentParticipantSchema,
]);

export const serverParticipantSchema = z.union([
  humanParticipantSchema,
  serverAgentParticipantSchema,
]);

const diagramAttachmentRecordSchema = z.object({
  diagramId: z.string().uuid(),
  kind: z.enum(['diagram', 'sketch']).optional(),
  marksSnapshot: z.array(drawingMarkSchema).max(500),
  viewport: z.object({
    viewBox: z.tuple([finite, finite, finite.positive(), finite.positive()]),
  }).strict(),
  compositeIncluded: z.boolean(),
}).strict();

/** Bounded metadata only; the report's JSON and screenshot are the session's promoted copy. */
const reportAttachmentRecordSchema = z.object({
  reportId: z.string().regex(IMMERSIVE_REPORT_ID),
  receivedAt: dateTime,
  kind: z.enum(['capture', 'error']),
  screenshotIncluded: z.boolean(),
  errorCount: z.number().int().nonnegative().max(1_000),
}).strict();

/**
 * Metadata only: the image existed for that message's turn and is not kept. The bounds are fixed
 * here, not tied to the send limits, so lowering a limit never invalidates a stored record.
 */
const imageAttachmentRecordSchema = z.object({
  mediaType: z.enum(['image/png', 'image/jpeg']),
  bytes: z.number().int().positive().max(64 * 1024 * 1024),
}).strict();

const evidenceSchema = z.object({
  elementId: z.string().max(500).optional(),
  location: z.string().max(4_096).optional(),
  path: z.string().max(4_096).optional(),
  startLine: z.number().int().positive().optional(),
  endLine: z.number().int().positive().optional(),
  status: z.enum(['observed', 'inferred', 'invalid', 'missing-file', 'outside-repository', 'invalid-range']),
  message: z.string().max(4_096),
}).strict();

export const diagramArtifactSchema = z.object({
  id: z.string().uuid(),
  sessionId: z.string().uuid(),
  messageId: z.string().uuid(),
  ordinal: z.number().int().positive(),
  source: z.string().max(200_000),
  createdAt: dateTime,
  status: z.enum(['ready', 'policy-error', 'parse-error', 'render-error']),
  error: z.string().max(4_096).optional(),
  derivedFromDiagramIds: z.array(z.string().uuid()).max(32),
  evidence: z.array(evidenceSchema).max(5_000),
}).strict();

const assistantBlockSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('markdown'), markdown: z.string().max(2_000_000) }).strict(),
  z.object({
    kind: z.literal('code'),
    language: z.string().max(100).optional(),
    source: z.string().max(2_000_000),
    warning: z.string().max(4_096).optional(),
  }).strict(),
  z.object({ kind: z.literal('diagram'), artifact: diagramArtifactSchema }).strict(),
]);

export const userMessageSchema = z.object({
  worktreeContinuationOf: z.string().uuid().optional(),
  mcpFingerprint: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  steeredRunId: z.string().uuid().optional(),
  turn: turnRecordSchema.optional(),
  id: z.string().uuid(),
  role: z.literal('user'),
  authorId: participantId,
  addressedParticipantId: participantId,
  text: z.string().max(200_000),
  createdAt: dateTime,
  status: z.enum(['sending', 'sent', 'cancelled', 'failed']),
  delivery: z.enum(['not-sent', 'possibly-sent']).optional(),
  diagramAttachments: z.array(diagramAttachmentRecordSchema).max(12),
  // Only a session at version 5 or later may hold these; `validateSession` enforces that.
  reportAttachments: z.array(reportAttachmentRecordSchema).min(1).max(MAX_REPORTS_PER_MESSAGE).optional(),
  // Only a version 8 session may hold these; `validateSession` enforces that.
  imageAttachments: z.array(imageAttachmentRecordSchema).min(1).max(16).optional(),
  fileAttachments: z.array(textFileRecordSchema).min(1).max(MAX_TEXT_FILES_PER_MESSAGE).optional(),
  activeFile: activeFileContextSchema.optional(),
  // `auto` needs a version 6 session; `validateSession` enforces that for both roles.
  mode: agentMode.optional(),
  level: z.literal('native').optional(),
}).strict();

export const assistantMessageSchema = z.object({
  id: z.string().uuid(),
  role: z.literal('assistant'),
  authorId: participantId,
  createdAt: dateTime,
  status: z.enum(['complete', 'cancelled', 'failed', 'cleanup-unconfirmed']),
  rawMarkdown: z.string().max(2_000_000),
  blocks: z.array(assistantBlockSchema).max(10_000),
  metrics: z.object({
    durationMs: z.number().finite().nonnegative(),
    outputBytes: z.number().int().nonnegative(),
  }).strict().optional(),
  mode: agentMode.optional(),
  level: z.literal('native').optional(),
  planProposed: z.boolean().optional(),
}).strict();

export const chatMessageSchema = z.discriminatedUnion('role', [userMessageSchema, assistantMessageSchema]);

/** The newest session format this build reads. A higher version belongs to a newer CodeAI. */
export const RESIZED_TEXT_SESSION_VERSION = 20;
export const BENCHED_SESSION_VERSION = 21;
export const HANDOFF_SESSION_VERSION = 22;
export const CLEANUP_WARNING_SESSION_VERSION = 23;
export const MAX_READABLE_SESSION_VERSION = CLEANUP_WARNING_SESSION_VERSION;
export const STEERED_MESSAGE_SESSION_VERSION = 19;
export const MCP_SESSION_VERSION = 18;
export const SUSPENDED_TURN_SESSION_VERSION = 17;
export const ACTIVE_FILE_SESSION_VERSION = 16;
export const AGENT_ARCHIVE_SESSION_VERSION = 15;

export const agentArchiveCheckSchema = z.object({
  id: z.string().uuid(), messageId: z.string().uuid(),
  status: z.enum(['checking', 'kept-open', 'failed', 'archived']),
  model: z.string().min(1).max(128).optional(),
  effort: z.string().min(1).max(32).optional(),
}).strict();
export const CONTEXT_USAGE_SESSION_VERSION = 14;
export const TURN_ACTIVITY_SESSION_VERSION = 13;
export const SESSION_SETUP_VERSION = 12;
export const WORKTREE_SESSION_VERSION = 10;
/** Older builds must hide Docker worktrees, which format 10 permits only on Local. */
export const DOCKER_WORKTREE_SESSION_VERSION = 11;
export const sessionWorktreeSchema = z.object({
  id: z.string().uuid(),
  originCheckoutId: z.string().min(1).max(128),
  baseCommit: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
  branch: z.string().min(1).max(1024),
  name: z.string().min(1).max(255).optional(),
}).strict();
/**
 * Version 5 is version 4 plus report evidence on user messages. A session is upgraded to it only by
 * the mutation that first appends a report, so builds without report support keep reading the rest.
 */
export const REPORT_EVIDENCE_SESSION_VERSION = 5;
/**
 * Version 6 is version 5 plus Auto messages. A session is upgraded to it only by its first Auto
 * message, so a build without Auto keeps reading every other session. No upgrade lowers a version.
 */
export const AUTO_MODE_SESSION_VERSION = 6;
/** Format 9 keeps Native messages hidden from the preceding image-aware build. */
export const NATIVE_MODE_SESSION_VERSION = 9;
/**
 * Version 7 is version 6 plus the session's own global-instructions choice. Only a session created
 * with that choice is written at it, so a build without the choice keeps reading every other session.
 */
export const INSTRUCTIONS_SESSION_VERSION = 7;
/**
 * Version 8 is version 7 plus images on user messages. A session is upgraded to it only by its
 * first message that carries one, so a build without them keeps reading every other session.
 */
export const IMAGE_ATTACHMENT_SESSION_VERSION = 8;

const sessionBase = {
  version: z.union([
    z.literal(3), z.literal(4), z.literal(REPORT_EVIDENCE_SESSION_VERSION), z.literal(AUTO_MODE_SESSION_VERSION),
    z.literal(INSTRUCTIONS_SESSION_VERSION), z.literal(IMAGE_ATTACHMENT_SESSION_VERSION), z.literal(NATIVE_MODE_SESSION_VERSION),
    z.literal(WORKTREE_SESSION_VERSION), z.literal(DOCKER_WORKTREE_SESSION_VERSION), z.literal(SESSION_SETUP_VERSION), z.literal(TURN_ACTIVITY_SESSION_VERSION),
    z.literal(CONTEXT_USAGE_SESSION_VERSION),
    z.literal(AGENT_ARCHIVE_SESSION_VERSION),
    z.literal(ACTIVE_FILE_SESSION_VERSION), z.literal(SUSPENDED_TURN_SESSION_VERSION), z.literal(MCP_SESSION_VERSION), z.literal(STEERED_MESSAGE_SESSION_VERSION),
    z.literal(RESIZED_TEXT_SESSION_VERSION), z.literal(BENCHED_SESSION_VERSION), z.literal(HANDOFF_SESSION_VERSION),
    z.literal(CLEANUP_WARNING_SESSION_VERSION),
  ]),
  allowAgentArchive: z.boolean().optional(),
  agentArchiveCheck: agentArchiveCheckSchema.optional(),
  worktree: sessionWorktreeSchema.optional(),
  execution: z.enum(['local', 'docker']).optional(),
  // Only a version 7 session may hold this; `validateSession` enforces that.
  instructions: globalInstructionsChoiceSchema.optional(),
  revision: z.number().int().nonnegative(),
  id: z.string().uuid(),
  title: z.string().trim().min(1).max(200),
  archivedAt: dateTime.optional(),
  benchedAt: dateTime.optional(),
  projectId: z.string().uuid().optional(),
  repositories: z.array(repositoryBindingSchema).max(32),
  createdAt: dateTime,
  updatedAt: dateTime,
  primaryAgentId: participantId,
  messages: z.array(chatMessageSchema).max(10_000),
  pinnedDiagramIds: z.array(z.string().uuid()).max(100),
  annotations: z.record(z.string(), diagramAnnotationSchema),
  sketches: z.array(sketchCanvasSchema).max(100),
};

function validateSession(
  value: {
    version: z.infer<typeof sessionBase.version>;
    archivedAt?: string;
    benchedAt?: string;
    lastResumedAt?: string;
    allowAgentArchive?: boolean;
    agentArchiveCheck?: { messageId: string };
    creationReceipt?: { mcpLaunchFingerprint?: string };
    checkoutHandoff?: unknown;
    worktreeSwitch?: unknown;
    worktree?: { name?: string; branch: string };
    execution?: 'local' | 'docker';
    instructions?: string;
    id: string;
    repositories: Array<{ id: string; hostId: string; checkoutId: string; role: string }>;
    participants: Array<{ id: string; kind: string; displayName: string; lastObservedMessageId?: string; contextUsage?: unknown; session?: { started: boolean; worktreeTool?: boolean } }>;
    primaryAgentId: string;
    messages: Array<{
      id: string; role: string; authorId: string; addressedParticipantId?: string; worktreeContinuationOf?: string; mcpFingerprint?: string; steeredRunId?: string;
      status: string; turn?: TurnRecord; reportAttachments?: unknown; imageAttachments?: unknown; fileAttachments?: unknown; activeFile?: unknown; mode?: string; level?: string;
      diagramAttachments?: Array<{ marksSnapshot: DrawingMark[] }>;
    }>;
    pinnedDiagramIds: string[];
    annotations: Record<string, { diagramId: string; marks: DrawingMark[] }>;
    sketches: Array<{ id: string; sessionId: string }>;
  },
  ctx: z.RefinementCtx,
): void {
  if (value.version < CLEANUP_WARNING_SESSION_VERSION && value.messages.some(message => message.status === 'cleanup-unconfirmed')) {
    ctx.addIssue({ code: 'custom', message: 'A reply with unconfirmed cleanup requires format 23.', path: ['version'] });
  }
  if (value.version < HANDOFF_SESSION_VERSION && (value.messages.some(message => message.worktreeContinuationOf) || value.checkoutHandoff || value.worktreeSwitch || value.worktree?.name !== undefined
    || value.worktree && !/^codeai\/session-[0-9a-f-]{36}$/.test(value.worktree.branch)
    || value.participants.some(person => person.session?.worktreeTool))) {
    ctx.addIssue({ code: 'custom', message: 'Session worktree handoffs require format 22.', path: ['version'] });
  }
  if ((value.benchedAt || value.lastResumedAt) && value.version < BENCHED_SESSION_VERSION) {
    ctx.addIssue({ code: 'custom', message: 'Session bench state requires format 21.', path: ['version'] });
  }
  if (value.benchedAt && value.archivedAt) {
    ctx.addIssue({ code: 'custom', message: 'A benched session cannot also be archived.', path: ['benchedAt'] });
  }
  if (value.version < AGENT_ARCHIVE_SESSION_VERSION && (value.allowAgentArchive !== undefined || value.agentArchiveCheck !== undefined)) {
    ctx.addIssue({ code: 'custom', message: 'Agent archiving requires format 15.', path: ['allowAgentArchive'] });
  }
  if (value.agentArchiveCheck && (!value.allowAgentArchive || !value.messages.some(message =>
    message.role === 'assistant' && message.id === value.agentArchiveCheck!.messageId))) {
    ctx.addIssue({ code: 'custom', message: 'An archive check requires permission and a saved reply.', path: ['agentArchiveCheck'] });
  }
  if (value.version < CONTEXT_USAGE_SESSION_VERSION && value.participants.some(participant => participant.contextUsage !== undefined)) {
    ctx.addIssue({ code: 'custom', message: 'Participant context usage requires format 14.', path: ['participants'] });
  }
  if (value.worktree !== undefined && (value.version < WORKTREE_SESSION_VERSION
    || value.execution === 'docker' && value.version < DOCKER_WORKTREE_SESSION_VERSION
    || value.repositories.length !== 1 || value.repositories[0].role !== 'primary')) {
    ctx.addIssue({ code: 'custom', message: 'Managed worktrees require format 10 (11 for Docker) and one primary repository.', path: ['worktree'] });
  }
  if (value.version === 3 ? Object.hasOwn(value, 'execution') : value.execution === undefined) {
    ctx.addIssue({
      code: 'custom',
      message: 'Version 3 has no execution field; later versions require an execution environment.',
      path: ['execution'],
    });
  }
  if (value.version < INSTRUCTIONS_SESSION_VERSION && value.instructions !== undefined) {
    ctx.addIssue({ code: 'custom', message: 'Only a version 7 session holds its own global-instructions choice.', path: ['instructions'] });
  }
  if (value.version < MCP_SESSION_VERSION && (value.creationReceipt?.mcpLaunchFingerprint || value.messages.some(m => m.role === 'user' && m.mcpFingerprint))) {
    ctx.addIssue({ code: 'custom', message: 'MCP acceptance metadata requires format 18.', path: ['version'] });
  }
  if (value.creationReceipt !== undefined && value.version < SESSION_SETUP_VERSION) {
    ctx.addIssue({ code: 'custom', message: 'Creation receipts require format 12.', path: ['creationReceipt'] });
  }
  if (value.messages.reduce((bytes, message) => bytes + (message.turn ? serializedBytes(message.turn) : 0), 0) > ACTIVITY_LIMITS.sessionBytes) {
    ctx.addIssue({ code: 'custom', message: 'Session activity exceeds byte limit.', path: ['messages'] });
  }
  value.messages.forEach((message, index) => {
    if (value.version < RESIZED_TEXT_SESSION_VERSION && message.diagramAttachments?.some(attachment => hasSizedText(attachment.marksSnapshot))) {
      ctx.addIssue({ code: 'custom', message: 'Resized text requires format 20.', path: ['messages', index, 'diagramAttachments'] });
    }
    if (message.steeredRunId && value.version < STEERED_MESSAGE_SESSION_VERSION) {
      ctx.addIssue({ code: 'custom', message: 'Steered messages require format 19.', path: ['messages', index, 'steeredRunId'] });
    }
    if (message.turn?.lifecycle === 'suspended' && value.version < SUSPENDED_TURN_SESSION_VERSION) {
      ctx.addIssue({ code: 'custom', message: 'Suspended turns require format 17.', path: ['messages', index, 'turn'] });
    }
    if (message.activeFile !== undefined && value.version < ACTIVE_FILE_SESSION_VERSION) {
      ctx.addIssue({ code: 'custom', message: 'Active-file context requires format 16.', path: ['messages', index, 'activeFile'] });
    }
    if (message.turn && (value.version < TURN_ACTIVITY_SESSION_VERSION || message.role !== 'user'
      || message.turn.userMessageId !== message.id || message.turn.participantId !== message.addressedParticipantId)) {
      ctx.addIssue({ code: 'custom', message: 'Turn activity requires format 13 and its owning user message.', path: ['messages', index, 'turn'] });
    }
    if (message.fileAttachments !== undefined && value.version < SESSION_SETUP_VERSION) {
      ctx.addIssue({ code: 'custom', message: 'Text-file evidence requires format 12.', path: ['messages', index, 'fileAttachments'] });
    }
    if (isNativeMessage(message) && value.version < NATIVE_MODE_SESSION_VERSION) {
      ctx.addIssue({ code: 'custom', message: 'Only a version 9 session holds Native writing messages.', path: ['messages', index] });
    }
    if (message.level !== undefined && message.mode !== 'agent' && message.mode !== 'auto') {
      ctx.addIssue({ code: 'custom', message: 'Only Native Agent and Auto messages carry a level.', path: ['messages', index, 'level'] });
    }
    if (value.version < REPORT_EVIDENCE_SESSION_VERSION && message.reportAttachments !== undefined) {
      ctx.addIssue({ code: 'custom', message: 'Only a session at version 5 or later holds report evidence.', path: ['messages', index, 'reportAttachments'] });
    }
    if (value.version < AUTO_MODE_SESSION_VERSION && message.mode === 'auto') {
      ctx.addIssue({ code: 'custom', message: 'Only a version 6 session holds Auto messages.', path: ['messages', index, 'mode'] });
    }
    if (value.version < IMAGE_ATTACHMENT_SESSION_VERSION && message.imageAttachments !== undefined) {
      ctx.addIssue({ code: 'custom', message: 'Only a version 8 session holds message images.', path: ['messages', index, 'imageAttachments'] });
    }
  });
  validateRepositoryBindings(value.repositories, ctx);
  if (value.execution === 'docker' && (value.repositories.length !== 1 || value.repositories[0].role !== 'primary')) {
    ctx.addIssue({ code: 'custom', message: 'A Docker session requires exactly one primary repository.', path: ['repositories'] });
  }

  const participantIds = value.participants.map((participant) => participant.id);
  const participantNames = value.participants.map((participant) => participant.displayName);
  if (new Set(participantIds).size !== participantIds.length || new Set(participantNames).size !== participantNames.length) {
    ctx.addIssue({ code: 'custom', message: 'Participant ids and display names must be unique.', path: ['participants'] });
  }
  if (!value.participants.some((participant) => participant.kind === 'human')) {
    ctx.addIssue({ code: 'custom', message: 'A session requires at least one human.', path: ['participants'] });
  }
  if (!value.participants.some((participant) => participant.kind === 'agent' && participant.id === value.primaryAgentId)) {
    ctx.addIssue({ code: 'custom', message: 'The primary participant must be an agent in this session.', path: ['primaryAgentId'] });
  }

  const participantSet = new Set(participantIds);
  const humanSet = new Set(value.participants.filter((participant) => participant.kind === 'human').map((participant) => participant.id));
  const agentSet = new Set(value.participants.filter((participant) => participant.kind === 'agent').map((participant) => participant.id));
  const messageIds = value.messages.map((message) => message.id);
  if (new Set(messageIds).size !== messageIds.length) {
    ctx.addIssue({ code: 'custom', message: 'Message ids must be unique.', path: ['messages'] });
  }
  value.messages.forEach((message, index) => {
    if (!participantSet.has(message.authorId)) {
      ctx.addIssue({ code: 'custom', message: 'A message author must belong to the session.', path: ['messages', index, 'authorId'] });
    }
    if (message.role === 'user' && !humanSet.has(message.authorId)) {
      ctx.addIssue({ code: 'custom', message: 'A user message author must be a human.', path: ['messages', index, 'authorId'] });
    }
    if (message.role === 'assistant' && !agentSet.has(message.authorId)) {
      ctx.addIssue({ code: 'custom', message: 'An assistant message author must be an agent.', path: ['messages', index, 'authorId'] });
    }
    if (message.role === 'user' && !value.participants.some((participant) => (
      participant.kind === 'agent' && participant.id === message.addressedParticipantId
    ))) {
      ctx.addIssue({ code: 'custom', message: 'A user message must address an agent in the session.', path: ['messages', index, 'addressedParticipantId'] });
    }
  });
  const messageSet = new Set(messageIds);
  value.participants.forEach((participant, index) => {
    if (participant.lastObservedMessageId && !messageSet.has(participant.lastObservedMessageId)) {
      ctx.addIssue({ code: 'custom', message: 'A participant cursor must reference a stored message.', path: ['participants', index, 'lastObservedMessageId'] });
    }
  });

  const canvasIdList = value.sketches.map((sketch) => sketch.id);
  const canvasIds = new Set(canvasIdList);
  value.sketches.forEach((sketch, index) => {
    if (sketch.sessionId !== value.id) {
      ctx.addIssue({ code: 'custom', message: 'A sketch must belong to its session.', path: ['sketches', index, 'sessionId'] });
    }
  });
  for (const message of value.messages) {
    if (message.role !== 'assistant') continue;
    const blocks = (message as unknown as { blocks: Array<{ kind: string; artifact?: { id: string; sessionId: string; messageId: string } }> }).blocks;
    for (const block of blocks) {
      if (block.kind !== 'diagram' || !block.artifact) continue;
      canvasIdList.push(block.artifact.id);
      canvasIds.add(block.artifact.id);
      if (block.artifact.sessionId !== value.id || block.artifact.messageId !== message.id) {
        ctx.addIssue({ code: 'custom', message: 'A diagram must belong to its session and message.', path: ['messages'] });
      }
    }
  }
  if (canvasIds.size !== canvasIdList.length) {
    ctx.addIssue({ code: 'custom', message: 'Canvas ids must be unique across diagrams and sketches.', path: ['messages'] });
  }
  for (const [key, annotation] of Object.entries(value.annotations)) {
    if (key !== annotation.diagramId || !canvasIds.has(key)) {
      ctx.addIssue({ code: 'custom', message: 'Annotations must reference a canvas in this session.', path: ['annotations', key] });
    }
    if (value.version < RESIZED_TEXT_SESSION_VERSION && hasSizedText(annotation.marks)) {
      ctx.addIssue({ code: 'custom', message: 'Resized text requires format 20.', path: ['annotations', key] });
    }
  }
  if (new Set(value.pinnedDiagramIds).size !== value.pinnedDiagramIds.length
    || value.pinnedDiagramIds.some((id) => !canvasIds.has(id))) {
    ctx.addIssue({ code: 'custom', message: 'Pins must uniquely reference canvases in this session.', path: ['pinnedDiagramIds'] });
  }
}

export const durableSessionSchema = z.object({
  checkoutHandoff: checkoutHandoffSchema.optional(),
  lastResumedAt: dateTime.optional(),
  creationReceipt: z.object({ requestId: z.string().uuid(), fingerprint: z.string().regex(/^[0-9a-f]{64}$/), mcpLaunchFingerprint: z.string().regex(/^[0-9a-f]{64}$/).optional() }).strict().optional(),
  ...sessionBase,
  participants: z.array(serverParticipantSchema).min(2).max(32),
}).strict().superRefine(validateSession);

export const publicSessionSchema = z.object({
  worktreeSwitch: worktreeSwitchSchema.optional(),
  ...sessionBase,
  participants: z.array(participantSchema).min(2).max(32),
}).strict().superRefine(validateSession);

const legacyContainerIdKey = ['th', 'readId'].join('');

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function migrateLegacyContainerId(
  value: unknown,
  ctx: z.RefinementCtx,
  path: Array<string | number>,
): unknown {
  const source = record(value);
  if (!source) return value;
  if (!Object.hasOwn(source, legacyContainerIdKey) || Object.hasOwn(source, 'sessionId')) {
    ctx.addIssue({ code: 'custom', message: 'A legacy canvas must carry its legacy container id only.', path });
    return value;
  }
  const migrated: Record<string, unknown> = { ...source, sessionId: source[legacyContainerIdKey] };
  delete migrated[legacyContainerIdKey];
  return migrated;
}

function migrateEvidenceStatuses(messages: unknown): unknown {
  if (!Array.isArray(messages)) return messages;
  return messages.map((message) => {
    const messageRecord = record(message);
    if (!messageRecord || !Array.isArray(messageRecord.blocks)) return message;
    return {
      ...messageRecord,
      blocks: messageRecord.blocks.map((block) => {
        const blockRecord = record(block);
        const artifact = record(blockRecord?.artifact);
        if (!blockRecord || !artifact || !Array.isArray(artifact.evidence)) return block;
        return {
          ...blockRecord,
          artifact: {
            ...artifact,
            evidence: artifact.evidence.map((item) => {
              const evidence = record(item);
              return evidence?.status === 'outside-project'
                ? { ...evidence, status: 'outside-repository' }
                : item;
            }),
          },
        };
      }),
    };
  });
}

function migrateBindings(source: Record<string, unknown>): Record<string, unknown> {
  const migrated: Record<string, unknown> = { ...source, version: 4, execution: 'local', repositories: source.attachments };
  delete migrated.attachments;
  delete migrated.projectId;
  return migrated;
}

/** Validates a v2 durable record while returning its current Local session equivalent. */
export const previousDurableSessionSchema = z.unknown().transform((value, ctx) => {
  const source = record(value);
  if (!source || source.version !== 2) {
    ctx.addIssue({ code: 'custom', message: 'A previous session record must have version 2.', path: ['version'] });
    return z.NEVER;
  }
  return { ...migrateBindings(source), messages: migrateEvidenceStatuses(source.messages) };
}).pipe(durableSessionSchema);

/** Validates a v1 durable record while returning its current Local session equivalent. */
export const legacyDurableSessionSchema = z.unknown().transform((value, ctx) => {
  const source = record(value);
  if (!source || source.version !== 1) {
    ctx.addIssue({ code: 'custom', message: 'A legacy session record must have version 1.', path: ['version'] });
    return z.NEVER;
  }

  const sketches = Array.isArray(source.sketches)
    ? source.sketches.map((sketch, index) => migrateLegacyContainerId(sketch, ctx, ['sketches', index]))
    : source.sketches;
  const messages = Array.isArray(source.messages) ? source.messages.map((message, messageIndex) => {
    const messageRecord = record(message);
    if (!messageRecord || !Array.isArray(messageRecord.blocks)) return message;
    return {
      ...messageRecord,
      blocks: messageRecord.blocks.map((block, blockIndex) => {
        const blockRecord = record(block);
        if (!blockRecord || blockRecord.kind !== 'diagram') return block;
        return {
          ...blockRecord,
          artifact: migrateLegacyContainerId(
            blockRecord.artifact,
            ctx,
            ['messages', messageIndex, 'blocks', blockIndex, 'artifact'],
          ),
        };
      }),
    };
  }) : source.messages;

  return { ...migrateBindings(source), sketches, messages: migrateEvidenceStatuses(messages) };
}).pipe(durableSessionSchema);
