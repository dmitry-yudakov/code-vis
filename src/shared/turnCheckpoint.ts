import { z } from 'zod';

export const CHECKPOINT_SCOPE = 'Restore eligible checkout files to before this turn. Ignored and private files, Git history and index, external actions, and writes elsewhere in Full access are excluded. The conversation stays. Do not edit files during Undo.';
// Persisted verbatim in existing summaries; copy changes must preserve recognition of older warnings.
export const CHECKPOINT_RESTORE_INTERRUPTED = 'Undo was interrupted. Files may be partly restored; the original checkpoint is retained for manual recovery.';

export const checkpointSummarySchema = z.object({
  id: z.string().uuid(),
  messageId: z.string().uuid(),
  checkoutId: z.string().min(1).max(128).optional(),
  checkoutName: z.string().max(512).optional(),
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  state: z.enum(['ready', 'unavailable', 'undone']),
  reason: z.string().max(500).optional(),
  changedFiles: z.number().int().nonnegative(),
}).strict();
export type CheckpointSummary = z.infer<typeof checkpointSummarySchema>;

export const undoTurnRequestSchema = z.object({
  sessionId: z.string().uuid(), checkpointId: z.string().uuid(),
}).strict();
