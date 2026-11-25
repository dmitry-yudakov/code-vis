import { createHash } from 'node:crypto';
import { getConfig } from '@/server/config';
import { getCheckoutRegistry } from '@/server/repository/checkoutRegistry';
import { readRepositoryFile, RepositoryFileError } from '@/server/repository/repositoryFiles';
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
    const requested = query.get('path') || '';
    if (!checkoutId || checkoutId.length > 128 || !requested || requested.length > 4096) {
      return safeJsonResponse({ error: 'A valid checkout and file path are required.' }, { status: 400 });
    }
    const config = getConfig();
    const registry = getCheckoutRegistry(config.repositoriesRoot, config.repositoryDiscoveryDepth);
    const validator = request.headers.get('If-None-Match');
    const checkout = validator ? await registry.resolveForFileRecheck(checkoutId) : await registry.resolve(checkoutId);
    const file = await readRepositoryFile(checkout.realPath, requested);
    const hash = createHash('sha256').update(file.path).update('\0').update(file.text).digest('hex');
    const tag = `"${hash}"`;
    const headers = { ETag: `W/${tag}`, 'Cache-Control': 'no-store' };
    const matches = validator?.split(',').some(value => {
      const candidate = value.trim();
      return candidate === '*' || candidate.replace(/^W\//, '') === tag;
    });
    if (matches) return new Response(null, { status: 304, headers });
    return safeJsonResponse({ file }, { headers });
  } catch (error) {
    return safeJsonResponse({ error: publicError(error) }, { status: error instanceof RepositoryFileError ? error.status : 400 });
  }
}
