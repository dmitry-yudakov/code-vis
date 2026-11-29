import { z } from 'zod';
import { getConfig } from '@/server/config';
import { setSessionBenched } from '@/server/conversation/archiveSession';
import { webActor } from '@/server/devices/activityActor';
import { authorizeDeviceRequest } from '@/server/devices/deviceAuthorization';
import { arenaSessionSummary, sessionStoreStatus } from '@/server/storage/sessionStore';
import { publicError, safeJsonResponse, sessionLifecycleRequestSchema } from '@/shared/protocol';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const benchRequest = sessionLifecycleRequestSchema.extend({ benched: z.boolean() });

export async function POST(request: Request, context: { params: Promise<{ sessionId: string }> }): Promise<Response> {
  const denied = await authorizeDeviceRequest(request);
  if (denied) return denied;
  try {
    const parsed = benchRequest.safeParse(await request.json());
    if (!parsed.success) return safeJsonResponse({ error: 'Choose a bench state and a valid expected revision.' }, { status: 400 });
    const { sessionId } = await context.params;
    const { expectedRevision, benched } = parsed.data;
    const session = await setSessionBenched(sessionId, expectedRevision, benched, getConfig(), await webActor(request));
    return safeJsonResponse({ session: arenaSessionSummary(session) });
  } catch (error) {
    return safeJsonResponse({ error: publicError(error) }, { status: sessionStoreStatus(error) });
  }
}
