import { getConfig } from '@/server/config';
import { readGitIndexStatus } from '@/server/repository/gitIndex';
import { withPushOffer } from '@/server/repository/gitPush';
import { getCheckoutRegistry } from '@/server/repository/checkoutRegistry';
import { publicError, safeJsonResponse } from '@/shared/protocol';
import { authorizeDeviceRequest } from '@/server/devices/deviceAuthorization';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  const denied = await authorizeDeviceRequest(request);
  if (denied) return denied;
  try {
    const query = new URL(request.url).searchParams;
    const checkoutId = query.get('checkoutId') || '';
    if (!checkoutId || checkoutId.length > 128) {
      return safeJsonResponse({ error: 'A valid checkout id is required.' }, { status: 400 });
    }
    const config = getConfig();
    const checkout = await getCheckoutRegistry(config.repositoriesRoot, config.repositoryDiscoveryDepth).resolve(checkoutId);
    const tree = await readGitIndexStatus(checkout.realPath, undefined, query.get('discard') === '1' ? true : undefined);
    return safeJsonResponse({ tree: await withPushOffer(checkout.realPath, tree) });
  } catch (error) {
    return safeJsonResponse({ error: publicError(error) }, { status: 400 });
  }
}
