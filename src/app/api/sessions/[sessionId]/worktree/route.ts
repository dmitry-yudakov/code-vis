import { getConfig } from '@/server/config';
import { userWorktreeSwitch } from '@/server/conversation/worktreeHandoff';
import { authorizeDeviceRequest } from '@/server/devices/deviceAuthorization';
import { boundedRequestBody } from '@/server/machines/boundedBody';
import { arenaSessionSummary, sessionStoreStatus } from '@/server/storage/sessionStore';
import { safeJsonResponse, publicError } from '@/shared/protocol';
import { switchWorktreeRequest } from '@/shared/worktreeHandoff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, context: { params: Promise<{ sessionId: string }> }) {
  const denied = await authorizeDeviceRequest(request);
  if (denied) return denied;
  try {
    const input = switchWorktreeRequest.safeParse(JSON.parse(new TextDecoder().decode(await boundedRequestBody(request, 32_768))));
    if (!input.success) return safeJsonResponse({ error: 'Choose a worktree and a valid switch request.' }, { status: 400 });
    const { sessionId } = await context.params;
    const session = await userWorktreeSwitch(sessionId, input.data, getConfig());
    return safeJsonResponse({ worktreeSwitch: arenaSessionSummary(session).worktreeSwitch });
  } catch (error) {
    return safeJsonResponse({ error: publicError(error) }, { status: sessionStoreStatus(error) });
  }
}
