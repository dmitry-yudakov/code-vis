import { getConfig } from '@/server/config';
import { authorizeDeviceRequest } from '@/server/devices/deviceAuthorization';
import { getCheckoutRegistry } from '@/server/repository/checkoutRegistry';
import { readGitChangeGraph } from '@/server/repository/gitChangeGraph';
import { publicError, safeJsonResponse } from '@/shared/protocol';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  const denied = await authorizeDeviceRequest(request);
  if (denied) return denied;
  try {
    const checkoutId = new URL(request.url).searchParams.get('checkoutId') || '';
    if (!checkoutId || checkoutId.length > 128) {
      return safeJsonResponse({ error: 'A valid checkout id is required.' }, { status: 400 });
    }
    const config = getConfig();
    const checkout = await getCheckoutRegistry(config.repositoriesRoot, config.repositoryDiscoveryDepth).resolve(checkoutId);
    return safeJsonResponse({ graph: await readGitChangeGraph(checkout.realPath) });
  } catch (error) {
    return safeJsonResponse({ error: publicError(error) }, { status: 400 });
  }
}
