import { z } from 'zod';
import { sessionGitScopeSchema } from '@/shared/worktreeHandoff';
import { resolveGitMutation } from '@/server/repository/sessionGitMutation';
import { getConfig } from '@/server/config';
import { discardGitChanges } from '@/server/repository/gitChanges';
import { authorizeDeviceRequest, requestHasExactOrigin } from '@/server/devices/deviceAuthorization';
import { webActivityRecorder } from '@/server/devices/activityActor';
import { boundedRequestBody } from '@/server/machines/boundedBody';
import { publicError, safeJsonResponse } from '@/shared/protocol';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const token = z.string().regex(/^[a-f0-9]{64}$/);
const schema = z.object({
  checkoutId: z.string().min(1).max(128), sessionScope: sessionGitScopeSchema.optional(), indexState: token,
  files: z.array(z.object({
    path: z.string().min(1).max(4096).refine(value => !value.includes('\0')),
    state: token,
  }).strict()).min(1).max(1000),
}).strict();

export async function POST(request: Request): Promise<Response> {
  const denied = await authorizeDeviceRequest(request);
  if (denied) return denied;
  const config = getConfig();
  if (!requestHasExactOrigin(request, config)) return safeJsonResponse({ error: 'Discard changes from this CodeAI page.' }, { status: 403 });
  let parsed;
  try { parsed = schema.safeParse(JSON.parse(new TextDecoder().decode(await boundedRequestBody(request, 1024 * 1024)))); }
  catch { return safeJsonResponse({ error: 'Invalid or oversized discard request. Try individual files.' }, { status: 400 }); }
  if (!parsed.success) return safeJsonResponse({ error: 'Invalid discard request.' }, { status: 400 });
  try {
    const record = await webActivityRecorder(request, config.dataDir);
    const { checkout, checkSession } = await resolveGitMutation(config, parsed.data);
    await discardGitChanges(checkout.realPath, parsed.data.files, parsed.data.indexState, checkSession);
    await record({ action: 'git.discard', checkoutId: checkout.id });
    return safeJsonResponse({ ok: true });
  } catch (error) { return safeJsonResponse({ error: publicError(error) }, { status: 409 }); }
}
