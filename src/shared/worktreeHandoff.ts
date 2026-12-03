import { z } from 'zod';
import { AGENT_MODES } from './agentModes';

export const MAX_WORKTREE_NAME_LENGTH = 100;
export const worktreeNameSchema = z.string().trim().min(1).max(MAX_WORKTREE_NAME_LENGTH);
export const renameWorktreeRequest = z.object({
  name: worktreeNameSchema,
  expectedName: z.string().min(1).max(1024), // The initial label may come from a branch or directory.
}).strict();

export const sessionWorktreeTarget = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('existing'), worktreeId: z.string().uuid() }).strict(),
  z.object({ kind: z.literal('directory'), path: z.string().trim().min(1).max(4096) }).strict(),
  z.object({ kind: z.literal('create'), name: worktreeNameSchema }).strict(),
]);
export type SessionWorktreeTarget = z.infer<typeof sessionWorktreeTarget>;

export const worktreeSwitchSchema = z.object({
  requestId: z.string().uuid(),
  state: z.enum(['requested', 'bound', 'complete', 'failed']),
  error: z.string().max(512).optional(),
}).strict();
export type WorktreeSwitch = z.infer<typeof worktreeSwitchSchema>;
export const checkoutHandoffSchema = worktreeSwitchSchema.extend({
  sourceCheckoutId: z.string().min(1).max(128),
  target: sessionWorktreeTarget,
  destinationCheckoutId: z.string().max(128).optional(),
  continuation: z.object({
    sourceMessageId: z.string().uuid(), participantId: z.string().max(160),
    sourceCheckpointId: z.string().uuid().optional(),
    text: z.string().min(1).max(4000), mode: z.enum(AGENT_MODES),
    model: z.string().max(256).optional(), effort: z.string().max(80).optional(),
  }).strict().optional(),
});
export type CheckoutHandoff = z.infer<typeof checkoutHandoffSchema>;

export function pendingWorktreeSwitch(session: { checkoutHandoff?: CheckoutHandoff }) {
  return session.checkoutHandoff?.state === 'requested' || session.checkoutHandoff?.state === 'bound';
}

/** Session panels name the binding shown when a Git action was chosen. Project panels omit it. */
export const sessionGitScopeSchema = z.object({
  sessionId: z.string().uuid(),
  primaryCheckoutId: z.string().min(1).max(128).nullable(),
}).strict();
export type SessionGitScope = z.infer<typeof sessionGitScopeSchema>;

export const switchWorktreeRequest = z.union([
  z.object({ requestId: z.string().uuid(), sourceCheckoutId: z.string().min(1).max(128), target: sessionWorktreeTarget }).strict(),
  z.object({ requestId: z.string().uuid(), action: z.enum(['retry', 'cancel']) }).strict(),
]);
