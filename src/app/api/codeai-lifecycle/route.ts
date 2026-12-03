import { getConfig } from '@/server/config';
import { authorizePersonalDeviceRequest, requestHasExactOrigin } from '@/server/devices/deviceAuthorization';
import { webActivityRecorder } from '@/server/devices/activityActor';
import { getCodeAiLifecycle, type CodeAiLifecycle } from '@/server/lifecycle/codeAiLifecycle';
import { lifecycleRequestSchema, type CodeAiLifecycleSnapshot } from '@/shared/codeAiLifecycle';
import { publicError, safeJsonResponse } from '@/shared/protocol';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Unavailable = Extract<CodeAiLifecycleSnapshot, { available: false }>;

const NOT_MANAGED = 'This CodeAI was not started with npm run start:managed, so it cannot rebuild and restart itself.';

/** Always operates the installation verified by start:managed, regardless of the open workspace. */
function eligibility(): { lifecycle: CodeAiLifecycle } | Unavailable {
  const lifecycle = getCodeAiLifecycle();
  if (!lifecycle?.managed) return { available: false, reason: 'not-managed' };
  return { lifecycle };
}

export async function GET(request: Request): Promise<Response> {
  const denied = await authorizePersonalDeviceRequest(request);
  if (denied) return denied;
  try {
    const access = eligibility();
    return safeJsonResponse('lifecycle' in access ? access.lifecycle.snapshot() : access);
  } catch (error) {
    return safeJsonResponse({ error: publicError(error) }, { status: 503 });
  }
}

/** Starts the one fixed operation on the home machine; no client-selected build target. */
export async function POST(request: Request): Promise<Response> {
  const denied = await authorizePersonalDeviceRequest(request);
  if (denied) return denied;
  const config = getConfig();
  if (!requestHasExactOrigin(request, config)) {
    return safeJsonResponse({ error: 'Request origin is not authorized.' }, { status: 403 });
  }
  const parsed = lifecycleRequestSchema.safeParse(await request.json().catch(() => undefined));
  if (!parsed.success) return safeJsonResponse({ error: 'Invalid build and restart request.' }, { status: 400 });
  let access: ReturnType<typeof eligibility>;
  try {
    access = eligibility();
  } catch (error) {
    return safeJsonResponse({ error: publicError(error) }, { status: 503 });
  }
  if (!('lifecycle' in access)) {
    return safeJsonResponse({ error: NOT_MANAGED }, { status: 409 });
  }
  if (parsed.data.action === 'cancel-restart') {
    const cancelled = access.lifecycle.cancel(parsed.data.operationId);
    return safeJsonResponse({ snapshot: access.lifecycle.snapshot() }, { status: cancelled ? 200 : 409 });
  }
  const record = await webActivityRecorder(request, config.dataDir);
  const started = access.lifecycle.start();
  if (started.accepted) {
    await record({ action: 'machine.restart' });
    return safeJsonResponse({ snapshot: started.snapshot }, { status: 202 });
  }
  return safeJsonResponse({
    error: started.reason === 'not-managed' ? NOT_MANAGED
      : started.reason === 'busy' ? 'CodeAI is already building or restarting.'
        : 'Agent turns are queued or running on this machine. Build & restart once they finish.',
  }, { status: 409 });
}
