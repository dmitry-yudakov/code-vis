import { mkdir, readFile, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { agentMessageRequestSchema, diagramAttachmentSchema } from '@/shared/protocol';
import { textMarkFontSizeSchema } from '@/shared/sessionSchema';
import { atomicWrite, syncDirectory } from '@/server/storage/atomicWrite';

const progressSchema = z.object({
  attempt: z.number().int().nonnegative(), spentMs: z.number().nonnegative(),
  usedTurns: z.number().int().nonnegative(), continuation: z.boolean(),
}).strict();
const suspendedTurnSchema = z.object({
  version: z.literal(1), runId: z.string().uuid(), hostId: z.string().uuid(),
  checkoutPath: z.string().min(1), execution: z.enum(['local', 'docker']),
  providerSessionId: z.string().min(1).optional(), checkpointId: z.string().optional(),
  state: z.enum(['preparing', 'ready', 'resuming']), acceptedAt: z.string().datetime(),
  request: agentMessageRequestSchema, progress: progressSchema,
}).strict();
export type SuspendedTurn = z.infer<typeof suspendedTurnSchema>;

// Earlier builds strip unknown attachment fields but require strict marks. Storing font sizes
// beside the journal's mark array lets a rollback still scan and recover its other requests.
const storedAttachmentSchema = diagramAttachmentSchema.safeExtend({
  textSizes: z.record(z.string().regex(/^\d{1,3}$/), textMarkFontSizeSchema).optional(),
});
const storedTurnSchema = suspendedTurnSchema.extend({
  request: agentMessageRequestSchema.extend({ diagramAttachments: z.array(storedAttachmentSchema) }),
});

/** Private restart journal, outside temporary attachments and replaceable build directories. */
export class SuspendedTurns {
  readonly directory: string;
  constructor(dataDir: string) { this.directory = path.join(dataDir, 'suspended-turns'); }

  async save(turn: SuspendedTurn): Promise<void> {
    const checked = suspendedTurnSchema.parse(turn);
    const diagramAttachments = checked.request.diagramAttachments.map((attachment) => {
      const textSizes: Record<string, number> = {};
      const marks = attachment.marks.map((mark, index) => {
        if (mark.kind !== 'text' || mark.fontSize === undefined) return mark;
        const { fontSize, ...legacyMark } = mark;
        textSizes[index] = fontSize;
        return legacyMark;
      });
      return Object.keys(textSizes).length ? { ...attachment, marks, textSizes } : attachment;
    });
    const stored = { ...checked, request: { ...checked.request, diagramAttachments } };
    if (Buffer.byteLength(`${JSON.stringify(stored)}\n`) > 6_100_000) throw new Error('Suspended request exceeds its storage limit.');
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await atomicWrite(this.file(stored.runId), stored, undefined, true);
  }

  async list(): Promise<SuspendedTurn[]> {
    const names = await readdir(this.directory).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const files = names.filter(name => name.endsWith('.json'));
    if (files.length > 1_000) throw new Error('Too many suspended turn records.');
    const turns: SuspendedTurn[] = [];
    for (const name of files) {
      const runId = name.slice(0, -5);
      const turn = await this.get(runId);
      if (turn) turns.push(turn);
    }
    return turns.sort((a, b) => a.acceptedAt.localeCompare(b.acceptedAt));
  }

  async get(runId: string): Promise<SuspendedTurn | undefined> {
    const bytes = await readFile(this.file(runId)).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (!bytes) return undefined;
    if (bytes.length > 6_100_000) throw new Error('Suspended request exceeds its storage limit.');
    const turn = storedTurnSchema.parse(JSON.parse(bytes.toString('utf8')));
    if (turn.runId !== runId) throw new Error('Suspended turn identity does not match its record.');
    const diagramAttachments = turn.request.diagramAttachments.map(({ textSizes, ...attachment }) => ({
      ...attachment,
      marks: textSizes ? attachment.marks.map((mark, index) => mark.kind === 'text' && textSizes[index] !== undefined
        ? { ...mark, fontSize: textSizes[index] } : mark) : attachment.marks,
    }));
    return { ...turn, request: { ...turn.request, diagramAttachments } };
  }

  async remove(runId: string): Promise<void> {
    await unlink(this.file(runId)).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await syncDirectory(this.directory);
  }

  private file(runId: string): string {
    return path.join(this.directory, `${z.string().uuid().parse(runId)}.json`);
  }
}
