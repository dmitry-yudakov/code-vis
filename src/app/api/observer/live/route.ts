import { authorizePersonalDeviceRequest, requestHasExactOrigin } from '@/server/devices/deviceAuthorization';
import { getConfig } from '@/server/config';
import { boundedRequestBody } from '@/server/machines/boundedBody';
import { openObserverLive } from '@/server/observer/observerLive';
import { safeJsonResponse } from '@/shared/protocol';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  const denied = await authorizePersonalDeviceRequest(request);
  if (denied) return denied;
  if (!requestHasExactOrigin(request, getConfig())) return safeJsonResponse({ error: 'Request origin is not authorized.' }, { status: 403 });
  let sdp: string;
  try {
    if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') throw new Error();
    const body = await boundedRequestBody(request, 64 * 1024, AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]));
    const data = JSON.parse(new TextDecoder().decode(body));
    if (typeof data?.sdp !== 'string' || !data.sdp.startsWith('v=0') || data.sdp.length > 60_000) throw new Error();
    sdp = data.sdp;
  } catch {
    return safeJsonResponse({ error: 'Invalid Live voice connection offer.' }, { status: 400 });
  }
  const stream = openObserverLive(sdp, request, async () => !await authorizePersonalDeviceRequest(request));
  if (!stream) return safeJsonResponse({ error: 'Another device or tab is using Live voice. Stop that call or retry shortly.' }, { status: 429 });
  return new Response(stream, { headers: {
    'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store, no-transform', 'X-Content-Type-Options': 'nosniff',
  } });
}
