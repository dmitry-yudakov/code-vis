import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import type { z } from 'zod';
import { createSessionRequestSchema } from '@/shared/protocol';
import { z as schema } from 'zod';
import type { DurableProject } from '@/shared/types';
import type { AppConfig } from '@/server/config';
import { getSessionStore, SessionStoreError, sessionStoreErrorCode } from './sessionStore';

/** Internal only: ordinary creation routes do not accept integration metadata. */
export const internalSessionCreationSchema = createSessionRequestSchema.safeExtend({
  mcpLaunchFingerprint: schema.string().regex(/^[0-9a-f]{64}$/).optional(),
});
export type SessionCreationRequest = z.infer<typeof internalSessionCreationSchema>;
const scope = globalThis as typeof globalThis & { __codeAiCreationQueues?: Map<string, Promise<void>> };

/** Both creation branches use one queue; Git materialization must not race ordinary receipt save. */
export async function withSessionCreationLock<T>(dataDir: string, action: () => Promise<T>): Promise<T> {
  const queues = scope.__codeAiCreationQueues ??= new Map();
  const before = queues.get(dataDir) ?? Promise.resolve();
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const tail = before.then(() => held);
  queues.set(dataDir, tail);
  await before;
  try { return await action(); }
  finally { release(); if (queues.get(dataDir) === tail) queues.delete(dataDir); }
}

export function creationFingerprint(request: SessionCreationRequest): string {
  const normalized = {
    provider: request.provider, role: request.role ?? 'coder', execution: request.execution ?? 'local',
    checkoutMode: request.checkoutMode ?? 'current', projectId: request.projectId, checkoutId: request.checkoutId,
    existingWorktreeId: request.existingWorktreeId, sourceSessionId: request.sourceSessionId, instructions: request.instructions,
    expectedProjectBindings: request.expectedProjectBindings,
    expectedPrimaryCheckoutId: request.expectedPrimaryCheckoutId,
    ...(request.allowAgentArchive ? { allowAgentArchive: true } : {}),
    ...(request.mcpLaunchFingerprint ? { mcpLaunchFingerprint: request.mcpLaunchFingerprint } : {}),
  };
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

export function projectBindingsFingerprint(project: Pick<DurableProject, 'repositories'>): string {
  return createHash('sha256').update(JSON.stringify(project.repositories.map(({ id, hostId, checkoutId, role }) => (
    { id, hostId, checkoutId, role }
  )))).digest('hex');
}

/** Completed requests replay before preflight; unfinished worktree intents stay with their journal. */
export async function inspectSessionCreation(request: SessionCreationRequest, config: AppConfig) {
  if (!request.creationRequestId) return undefined;
  const store = getSessionStore(config.dataDir, config.hostLabel);
  const prior = await store.findCreationReceipt(request.creationRequestId);
  if (prior) {
    if (prior.creationReceipt!.fingerprint !== creationFingerprint(request)) {
      throw new SessionStoreError('conflict', 'Creation request id was already used with different choices.');
    }
    return { session: prior };
  }
  const { readWorktreeRecords } = await import('@/server/repository/managedWorktrees');
  const record = (await readWorktreeRecords(config.dataDir)).find((item) => item.request.creationRequestId === request.creationRequestId);
  if (record) {
    if (record.version !== 1 || creationFingerprint(record.request) !== creationFingerprint(request)) {
      throw new SessionStoreError('conflict', 'Creation request id was already used with different choices.');
    }
    if (record.state === 'ready') {
      try { return { session: await store.getSession(record.session.id, { includeBenched: true }) }; }
      catch (error) {
        if (sessionStoreErrorCode(error) !== 'unknown') throw error;
        return { session: await store.getArchivedSession(record.session.id) };
      }
    }
    return { session: undefined };
  } else if (await lstat(path.join(config.dataDir, 'worktrees', `${request.creationRequestId}.json`)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  })) {
    throw new SessionStoreError('conflict', 'The retained creation journal requires inspection. Retry cannot replace it.');
  }
  return undefined;
}

export async function replaySessionCreation(request: SessionCreationRequest, config: AppConfig) {
  return (await inspectSessionCreation(request, config))?.session;
}

/** Failure classification never discards a durable intent or a request still being serialized. */
export async function sessionCreationFailure(requestId: string | undefined, config: AppConfig) {
  if (!requestId) return { creationState: 'none' as const };
  try {
    const saved = await getSessionStore(config.dataDir, config.hostLabel).findCreationReceipt(requestId);
    if (saved) return { creationState: 'retained' as const, sessionId: saved.id };
    if (await lstat(path.join(config.dataDir, 'worktrees', `${requestId}.json`)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return undefined;
    })) return { creationState: 'retained' as const };
    return { creationState: scope.__codeAiCreationQueues?.has(config.dataDir) ? 'unknown' as const : 'none' as const };
  } catch { return { creationState: 'unknown' as const }; }
}
