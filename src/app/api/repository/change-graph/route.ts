import { getConfig } from '@/server/config';
import { authorizeDeviceRequest } from '@/server/devices/deviceAuthorization';
import { getCheckoutRegistry } from '@/server/repository/checkoutRegistry';
import { GIT_REVIEW_HASH } from '@/server/repository/gitBranchReview';
import { readGitChangeGraph } from '@/server/repository/gitChangeGraph';
import { publicError, safeJsonResponse } from '@/shared/protocol';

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
    const baseRef = query.get('baseRef') ?? undefined;
    const base = query.get('base');
    const head = query.get('head');
    if ((base !== null || head !== null) && (!baseRef || baseRef.length > 255 || !GIT_REVIEW_HASH.test(base ?? '') || !GIT_REVIEW_HASH.test(head ?? ''))) {
      return safeJsonResponse({ error: 'A pinned Git comparison is required.' }, { status: 400 });
    }
    const config = getConfig();
    const checkout = await getCheckoutRegistry(config.repositoriesRoot, config.repositoryDiscoveryDepth).resolve(checkoutId);
    return safeJsonResponse({ graph: await readGitChangeGraph(checkout.realPath, {
      baseRef, summary: query.get('summary') === '1',
      ...(baseRef && base && head ? { comparison: { baseRef, base, head } } : {}),
    }) });
  } catch (error) {
    return safeJsonResponse({ error: publicError(error) }, { status: 400 });
  }
}
