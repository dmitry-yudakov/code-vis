import type { AppConfig } from '@/server/config';
import { recoverDockerExecution } from '@/server/execution/dockerRecovery';
import { runRegistry } from '@/server/runs/runRegistry';
import { getSessionStore, SessionStoreError } from '@/server/storage/sessionStore';
import type { ActivityActor } from '@/shared/activityLog';
import type { DurableSession } from '@/shared/types';

/** Removing a session from active work releases its waiters only after the write succeeds. */
async function leaveActiveSessions(sessionId: string, config: AppConfig, save: () => Promise<DurableSession>) {
  if (runRegistry.hasLiveSession(sessionId)) throw new SessionStoreError('conflict', 'This session has an agent turn reserved, queued, running, or waiting for approval.');
  await recoverDockerExecution(config);
  const release = runRegistry.acquireSessionArchive(sessionId);
  if (!release) throw new SessionStoreError('conflict', 'This session is busy. Try again after the current operation.');
  try {
    const session = await save();
    runRegistry.releaseSessionBlockers(sessionId);
    return session;
  } finally { release(); }
}

export function archiveSession(sessionId: string, expectedRevision: number, config: AppConfig, authorize?: () => Promise<void>, actor?: ActivityActor) {
  return leaveActiveSessions(sessionId, config, () =>
    getSessionStore(config.dataDir, config.hostLabel).archiveSession(sessionId, expectedRevision, undefined, authorize, actor));
}

export function setSessionBenched(sessionId: string, expectedRevision: number, benched: boolean, config: AppConfig, actor?: ActivityActor) {
  const save = () => getSessionStore(config.dataDir, config.hostLabel).setSessionBenched(sessionId, expectedRevision, benched, actor);
  return benched ? leaveActiveSessions(sessionId, config, save) : save();
}
