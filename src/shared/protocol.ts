import { z } from 'zod';
import { AGENT_MODES } from './agentModes';
import { textFileSchema } from './textFiles';
import { activeFileContextSchema } from './activeFileContext';
import { MAX_TEXT_FILES_PER_MESSAGE } from './limits';
import { IMMERSIVE_REPORT_ID } from './immersiveReport';
import { MAX_MESSAGE_TEXT_CHARS, MODEL_EFFORT_PATTERN, MODEL_ID_PATTERN } from './limits';
import {
  diagramAnnotationSchema, drawingMarkSchema, globalInstructionsChoiceSchema, projectLogoSchema, repositoryBindingSchema, sketchCanvasSchema,
} from './sessionSchema';

export {
  assistantMessageSchema, chatMessageSchema, diagramAnnotationSchema, drawingMarkSchema,
  durableProjectSchema, durableSessionSchema, participantSchema, providerSessionRefSchema,
  publicSessionSchema, serverParticipantSchema, sketchCanvasSchema, userMessageSchema,
  repositoryBindingSchema,
} from './sessionSchema';

const finite = z.number().finite().min(-1_000_000).max(1_000_000);
/**
 * One attached canvas. A diagram carries immutable Mermaid source; a sketch has none, so its
 * marks and composite PNG are the whole payload. `kind` defaults to `diagram` so a browser tab
 * loaded before sketches existed keeps working.
 */
export const diagramAttachmentSchema = z.object({
  diagramId: z.string().uuid(),
  kind: z.enum(['diagram', 'sketch']).default('diagram'),
  source: z.string().max(200_000),
  marks: z.array(drawingMarkSchema).max(500),
  viewport: z.object({ viewBox: z.tuple([finite, finite, finite.positive(), finite.positive()]) }),
  compositePngDataUrl: z.string().startsWith('data:image/png;base64,').optional(),
}).superRefine((value, ctx) => {
  if (value.kind === 'diagram' && !value.source.trim()) {
    ctx.addIssue({ code: 'custom', message: 'A diagram attachment needs Mermaid source.', path: ['source'] });
  }
  if (value.kind === 'sketch' && value.source.trim()) {
    ctx.addIssue({ code: 'custom', message: 'A sketch attachment cannot carry Mermaid source.', path: ['source'] });
  }
});

/**
 * A pasted or dropped image as the browser prepared it. Shape only: the message route checks its
 * type, size, and bytes, and answers with what is wrong.
 */
export const imageAttachmentSchema = z.object({
  dataUrl: z.string().startsWith('data:image/').max(6_000_000),
}).strict();

export const agentModeSchema = z.enum(AGENT_MODES);
export const agentProviderSchema = z.enum(['claude', 'codex']);
export const agentRoleSchema = z.enum(['orchestrator', 'coder', 'reviewer', 'tester', 'custom']);

/** Shape only: whether the addressed provider lists the value is checked by the message route. */
export const agentModelIdSchema = z.string().regex(MODEL_ID_PATTERN);
export const agentEffortSchema = z.string().regex(MODEL_EFFORT_PATTERN);

const participantIdSchema = z.string().trim().min(1).max(160);
export const agentMessageRequestSchema = z.object({
  sessionId: z.string().uuid(),
  messageId: z.string().uuid(),
  participantId: participantIdSchema,
  text: z.string().trim().min(1).max(MAX_MESSAGE_TEXT_CHARS),
  diagramAttachments: z.array(diagramAttachmentSchema),
  // Only the id crosses the wire. The route enforces the per-message count with a clear message.
  reportAttachments: z.array(z.object({ reportId: z.string().regex(IMMERSIVE_REPORT_ID) }).strict()).max(32).default([]),
  // The route enforces the per-message count and each image's bounds with a clear message.
  imageAttachments: z.array(imageAttachmentSchema).max(32).default([]),
  fileAttachments: z.array(textFileSchema).max(MAX_TEXT_FILES_PER_MESSAGE).default([]),
  activeFile: activeFileContextSchema.optional(),
  mode: agentModeSchema.optional(),
  // Scheduling only; the selected mode still owns provider permissions.
  waitForCheckout: z.boolean().optional(),
  queueIfBusy: z.boolean().optional(),
  model: agentModelIdSchema.optional(),
  effort: agentEffortSchema.optional(),
}).strict();

export const permissionDecisionRequestSchema = z.object({
  runId: z.string().uuid(),
  requestId: z.string().uuid(),
  decision: z.enum(['allow', 'deny']),
}).strict();

export const cancelRunRequestSchema = z.object({ runId: z.string().uuid(), queuedOnly: z.boolean().optional() }).strict();
export const runNowRequestSchema = z.object({ runId: z.string().uuid() }).strict();
export const changeRunModeRequestSchema = z.object({ runId: z.string().uuid(), mode: agentModeSchema }).strict();
export const editQueuedMessageRequestSchema = z.object({
  runId: z.string().uuid(),
  text: z.string().trim().min(1).max(MAX_MESSAGE_TEXT_CHARS),
  expectedText: z.string().max(MAX_MESSAGE_TEXT_CHARS),
}).strict();
export const steerQueuedMessageRequestSchema = z.object({
  runId: z.string().uuid(),
  activeRunId: z.string().uuid(),
  expectedText: z.string().max(MAX_MESSAGE_TEXT_CHARS),
}).strict();

export const pairDeviceRequestSchema = z.object({
  label: z.string().trim().min(1).max(64),
  code: z.string().trim().min(8).max(32),
}).strict();

export const revokeDeviceRequestSchema = z.object({ deviceId: z.string().uuid() }).strict();

export const dockerSettingsSchema = z.object({ enabled: z.boolean() }).strict();

/** `<dataDir>/instructions/settings.json`: whether each provider gets the user's global instructions. */
export const instructionSettingsSchema = z.object({ claude: z.boolean(), codex: z.boolean() }).strict();

/** The browser names a provider and its switch; the server resolves the file and its text. */
export const instructionSwitchRequestSchema = z.object({ provider: agentProviderSchema, enabled: z.boolean() }).strict();

/** The browser names a provider and which offer; the server resolves the version itself. */
export const dockerUpdateRequestSchema = z.object({
  provider: agentProviderSchema, target: z.enum(['latest', 'previous']),
}).strict();

export const createSessionRequestSchema = z.object({
  existingWorktreeId: z.string().uuid().optional(),
  checkoutMode: z.enum(['current', 'worktree']).optional(),
  creationRequestId: z.string().uuid().optional(),
  expectedProjectBindings: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  expectedPrimaryCheckoutId: z.string().min(1).max(128).optional(),
  execution: z.enum(['local', 'docker']).optional(),
  sourceSessionId: z.string().uuid().optional(),
  checkoutId: z.string().trim().min(1).max(128).optional(),
  projectId: z.string().uuid().optional(),
  provider: agentProviderSchema,
  role: agentRoleSchema.optional(),
  // Omitted means Default: each turn follows the executing machine's switch.
  instructions: globalInstructionsChoiceSchema.optional(),
  allowAgentArchive: z.boolean().optional(),
}).strict().refine(input => !input.existingWorktreeId || Boolean(input.creationRequestId && input.projectId && !input.sourceSessionId && input.checkoutMode !== 'worktree'), {
  message: 'A worktree launch requires its project and a creation request ID.',
}).refine((input) => input.sourceSessionId
  ? Boolean(input.execution && !input.checkoutId && !input.projectId && input.checkoutMode !== 'worktree')
  : !(input.checkoutId && input.projectId) && (!input.expectedPrimaryCheckoutId || Boolean(input.projectId)), {
  message: 'Choose a source session and execution, a project, or a direct checkout.',
}).refine((input) => input.checkoutMode === 'worktree'
  ? Boolean(input.creationRequestId && (input.projectId || input.checkoutId))
  : !input.expectedProjectBindings || Boolean(input.projectId), {
  message: 'Worktree creation requires a source repository and a creation request UUID.',
});

export const sessionLifecycleRequestSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
}).strict();

export const sessionArchivePermissionRequestSchema = z.object({
  allowAgentArchive: z.boolean(), expectedAllowAgentArchive: z.boolean(),
}).strict();


export const createProjectRequestSchema = z.object({
  name: z.string().trim().min(1).max(200),
  checkoutIds: z.array(z.string().trim().min(1).max(128)).max(32).default([]),
}).strict();

export const updateProjectRequestSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  name: z.string().trim().min(1).max(200).optional(),
  repositories: z.array(repositoryBindingSchema).max(32).optional(),
  logo: projectLogoSchema.nullable().optional(),
  expectedLogo: projectLogoSchema.nullable().optional(),
}).strict().refine((value) => value.name !== undefined || value.repositories !== undefined || value.logo !== undefined, {
  message: 'A project update requires a name, repositories or logo.',
}).refine(value => value.logo === undefined ? value.expectedLogo === undefined
  : value.expectedLogo !== undefined && value.name === undefined && value.repositories === undefined, {
  message: 'Change a logo separately, comparing its previous value.',
}).or(z.object({
  expectedRevision: z.number().int().nonnegative(),
  archived: z.boolean(),
}).strict());

export const deleteProjectRequestSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
}).strict();

export const addParticipantRequestSchema = z.object({
  provider: agentProviderSchema,
  role: agentRoleSchema,
  requestId: z.string().uuid(),
}).strict();

export const setPrimaryAgentRequestSchema = z.object({
  primaryAgentId: participantIdSchema,
  expectedRevision: z.number().int().nonnegative(),
}).strict();

export const putAnnotationRequestSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  annotation: diagramAnnotationSchema,
}).strict();

export const createSketchRequestSchema = z.object({
  sketch: sketchCanvasSchema,
}).strict();

export const setPinsRequestSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  pinnedDiagramIds: z.array(z.string().uuid()).max(100),
}).strict();

export const setSessionRepositoriesRequestSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  repositories: z.array(repositoryBindingSchema).max(32),
}).strict();

export function safeJsonResponse(data: unknown, init?: ResponseInit): Response {
  const headers = new Headers(init?.headers);
  headers.set('Cache-Control', 'no-store');
  return Response.json(data, {
    ...init,
    headers,
  });
}

export function publicError(error: unknown): string {
  return error instanceof Error ? error.message.replaceAll(/\s+/g, ' ').slice(0, 500) : 'Unexpected error';
}
