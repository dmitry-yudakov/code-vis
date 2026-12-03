import { getConfig } from '@/server/config';
import { webActor } from '@/server/devices/activityActor';
import { authorizeDeviceRequest } from '@/server/devices/deviceAuthorization';
import { boundedRequestBody } from '@/server/machines/boundedBody';
import { getSessionStore, sessionStoreStatus } from '@/server/storage/sessionStore';
import { publicError, safeJsonResponse } from '@/shared/protocol';
import { MAX_WORKTREE_NAME_LENGTH, renameWorktreeRequest } from '@/shared/worktreeHandoff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(request: Request, context: { params: Promise<{ projectId: string; worktreeId: string }> }) {
  const denied = await authorizeDeviceRequest(request);
  if (denied) return denied;
  try {
    const body = await boundedRequestBody(request, 8192);
    const parsed = renameWorktreeRequest.safeParse(JSON.parse(new TextDecoder().decode(body)));
    if (!parsed.success) return safeJsonResponse({ error: `Provide the current name and a worktree name of 1–${MAX_WORKTREE_NAME_LENGTH} characters.` }, { status: 400 });
    const { projectId, worktreeId } = await context.params;
    const config = getConfig();
    const result = await getSessionStore(config.dataDir, config.hostLabel).renameProjectWorktree(projectId, worktreeId, parsed.data, await webActor(request));
    if (result.currentName) return safeJsonResponse({
      currentName: result.currentName, error: `The worktree is now named “${result.currentName}”. Save again to use your name.`,
    }, { status: 409 });
    return safeJsonResponse(result);
  } catch (error) {
    return safeJsonResponse({ error: publicError(error) }, { status: sessionStoreStatus(error) });
  }
}
