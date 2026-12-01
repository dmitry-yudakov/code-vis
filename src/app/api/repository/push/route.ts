import { z } from 'zod';
import { sessionGitScopeSchema } from '@/shared/worktreeHandoff';
import { resolveGitMutation } from '@/server/repository/sessionGitMutation';
import { getConfig } from '@/server/config';
import { pushCurrentBranch } from '@/server/repository/gitPush';
import { authorizeDeviceRequest, requestHasExactOrigin } from '@/server/devices/deviceAuthorization';
import { webActivityRecorder } from '@/server/devices/activityActor';
import { boundedRequestBody } from '@/server/machines/boundedBody';
import { publicError, safeJsonResponse } from '@/shared/protocol';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const pushRequestSchema = z.object({
  checkoutId: z.string().min(1).max(128), sessionScope: sessionGitScopeSchema.optional(), target: z.string().min(1).max(512),
}).strict();

export async function POST(request: Request): Promise<Response> {
  const denied = await authorizeDeviceRequest(request);
  if (denied) return denied;
  const config = getConfig();
  // A push spends the user's credentials, so a page elsewhere must not reach it through localhost.
  if (!requestHasExactOrigin(request, config)) {
    return safeJsonResponse({ error: 'Push must come from this CodeAI page.' }, { status: 403 });
  }
  let parsed;
  try { parsed = pushRequestSchema.safeParse(JSON.parse(new TextDecoder().decode(await boundedRequestBody(request, 1024)))); }
  catch { return safeJsonResponse({ error: 'Push request is not valid JSON.' }, { status: 400 }); }
  if (!parsed.success) return safeJsonResponse({ error: 'Invalid push request.' }, { status: 400 });
  try {
    const record = await webActivityRecorder(request, config.dataDir);
    const { checkout, checkSession } = await resolveGitMutation(config, parsed.data);
    const target = await pushCurrentBranch(checkout.realPath, parsed.data.target, undefined, checkSession);
    await record({ action: 'git.push', checkoutId: checkout.id });
    return safeJsonResponse({ target });
  } catch (error) {
    return safeJsonResponse({ error: publicError(error) }, { status: 409 });
  }
}
