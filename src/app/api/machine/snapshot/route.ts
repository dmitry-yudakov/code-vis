import { authorizeMachineRequest } from '@/server/devices/deviceAuthorization';
import { localExecutorSnapshot } from '@/server/machines/localExecutorSnapshot';
import { publicError, safeJsonResponse } from '@/shared/protocol';
import { workspaceFeeds } from '@/server/workspace/workspaceFeed';
import { snapshotStream } from '@/server/workspace/snapshotStream';
import { WORKTREE_HANDOFF_HEADER, BENCH_CAPABILITY_HEADER, CLEANUP_WARNING_HEADER, EXECUTOR_SNAPSHOT_BYTES, RUN_NOW_CAPABILITY_HEADER, WORKSPACE_STREAM_TYPE } from '@/shared/workspaceStream';
import type { ArenaSessionSummary, ExecutorSnapshot, SessionWorktree } from '@/shared/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Older homes accept only the original generated branch and validate checkout fields strictly. */
function legacyWorktrees<T extends { worktree?: SessionWorktree; worktreeProjectId?: string; worktreeSwitch?: unknown }>(items: T[]): T[] {
  return items.filter(item => !item.worktree || /^codeai\/session-[0-9a-f-]{36}$/.test(item.worktree.branch)).map(item => {
    const copy = { ...item };
    delete copy.worktreeProjectId;
    delete copy.worktreeSwitch;
    if (item.worktree) {
      copy.worktree = { ...item.worktree };
      delete copy.worktree.name;
    }
    return copy;
  });
}

export async function GET(request: Request): Promise<Response> {
  const denied = await authorizeMachineRequest(request);
  if (denied) return denied;
  try {
    const runNowSupported = request.headers.get(RUN_NOW_CAPABILITY_HEADER) === 'true';
    // Older homes validate the snapshot strictly. Keep their active runs readable.
    const worktreesSupported = request.headers.get(WORKTREE_HANDOFF_HEADER) === 'true';
    const benchSupported = request.headers.get(BENCH_CAPABILITY_HEADER) === 'true';
    const cleanupWarningSupported = request.headers.get(CLEANUP_WARNING_HEADER) === 'true';
    const sessionsForPeer = (sessions: ArenaSessionSummary[]): ArenaSessionSummary[] => {
      const visible = worktreesSupported ? sessions : legacyWorktrees(sessions);
      return cleanupWarningSupported ? visible : visible.map(session => session.lastActivity?.status === 'cleanup-unconfirmed'
        ? { ...session, lastActivity: { ...session.lastActivity, status: 'failed' } } : session);
    };
    const forPeer = (snapshot: ExecutorSnapshot): ExecutorSnapshot => {
      const { benchedSessions, ...rest } = snapshot;
      return { ...rest,
        ...(!worktreesSupported ? { checkouts: legacyWorktrees(rest.checkouts) } : {}),
        sessions: sessionsForPeer(rest.sessions), archivedSessions: sessionsForPeer(rest.archivedSessions),
        ...(benchSupported && benchedSessions ? { benchedSessions: sessionsForPeer(benchedSessions) } : {}),
        runs: runNowSupported ? snapshot.runs : { ...snapshot.runs, active: snapshot.runs.active.map(({ canRunNow: _, ...run }) => run) } };
    };
    if (request.headers.get('accept')?.includes(WORKSPACE_STREAM_TYPE)) {
      const feed = workspaceFeeds().executor;
      feed.refresh();
      return snapshotStream(request, {
        subscribe: (receive, fail) => feed.subscribe(snapshot => receive(forPeer(snapshot)), fail),
        authorize: () => authorizeMachineRequest(request), maximumBytes: EXECUTOR_SNAPSHOT_BYTES + 1_024,
      });
    }
    return safeJsonResponse(forPeer(await localExecutorSnapshot()));
  } catch (error) {
    return safeJsonResponse({ error: publicError(error) }, { status: 503 });
  }
}
