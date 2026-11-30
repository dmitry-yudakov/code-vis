import { getConfig } from '@/server/config';
import { authorizeDeviceRequest } from '@/server/devices/deviceAuthorization';
import { getCheckoutRegistry } from '@/server/repository/checkoutRegistry';
import { readAtlasComparison, readAtlasExcerpt } from '@/server/repository/gitAtlas';
import { atlasPoints } from '@/shared/architectureAtlas';
import { publicError, safeJsonResponse } from '@/shared/protocol';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  const denied = await authorizeDeviceRequest(request);
  if (denied) return denied;
  const query = new URL(request.url).searchParams;
  const checkoutId = query.get('checkoutId') || '';
  if (!checkoutId || checkoutId.length > 128) return safeJsonResponse({ error: 'A valid checkout id is required.' }, { status: 400 });
  try {
    const config = getConfig();
    const checkout = await getCheckoutRegistry(config.repositoriesRoot, config.repositoryDiscoveryDepth).resolve(checkoutId);
    const base = query.get('base') ?? '';
    const head = query.get('head') ?? '';
    const operation = query.get('op');
    if (operation === 'compare') return safeJsonResponse(await readAtlasComparison(checkout.realPath, base, head));
    if (operation === 'patch') {
      return safeJsonResponse(await readAtlasExcerpt(checkout.realPath, base, head, {
        kind: 'patch', file: query.get('file') ?? '', anchor: query.get('anchor') ?? '',
      }));
    }
    if (operation === 'evidence') {
      const point = atlasPoints.find(candidate => candidate === query.get('point'));
      if (point) return safeJsonResponse(await readAtlasExcerpt(checkout.realPath, base, head, {
        kind: 'evidence', revision: query.get('revision') ?? '', edge: query.get('edge') ?? '', point,
      }));
    }
    return safeJsonResponse({ error: 'Unknown atlas operation.' }, { status: 400 });
  } catch (error) {
    return safeJsonResponse({ error: publicError(error) }, { status: 400 });
  }
}
