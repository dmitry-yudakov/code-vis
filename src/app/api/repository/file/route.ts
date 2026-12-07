import { createHash } from 'node:crypto';
import { getConfig } from '@/server/config';
import { getCheckoutRegistry } from '@/server/repository/checkoutRegistry';
import { readRepositoryDownload, readRepositoryFile, RepositoryFileError, revealRepositoryFile } from '@/server/repository/repositoryFiles';
import { publicError, safeJsonResponse } from '@/shared/protocol';
import { authorizeDeviceRequest, authorizePersonalDeviceRequest, requestHasExactOrigin } from '@/server/devices/deviceAuthorization';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function canRevealFile(request: Request): boolean {
  const host = request.headers.get('host') ?? new URL(request.url).host;
  return process.platform === 'linux' && Boolean(process.env.DBUS_SESSION_BUS_ADDRESS)
    && /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host);
}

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
    if (query.get('format') === 'download') {
      const checkout = await registry.resolve(checkoutId);
      const { bytes, contentType } = await readRepositoryDownload(checkout.realPath, requested);
      const filename = encodeURIComponent(requested.split('/').pop()!)
        .replace(/['()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase());
      return new Response(bytes, { headers: {
        'Content-Type': contentType,
        'Content-Disposition': `attachment; filename*=UTF-8''${filename}`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "sandbox; default-src 'none'",
      } });
    }
    const validator = request.headers.get('If-None-Match');
    const checkout = validator ? await registry.resolveForFileRecheck(checkoutId) : await registry.resolve(checkoutId);
    const file = await readRepositoryFile(checkout.realPath, requested);
    const hash = createHash('sha256').update(file.path).update('\0').update(file.text).digest('hex');
    const tag = `"${hash}"`;
    const headers = new Headers({ ETag: `W/${tag}`, 'Cache-Control': 'no-store' });
    if (canRevealFile(request)) headers.set('X-CodeAI-File-Reveal', 'available');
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

export async function POST(request: Request): Promise<Response> {
  const denied = await authorizePersonalDeviceRequest(request);
  if (denied) return denied;
  const config = getConfig();
  if (!canRevealFile(request) || !requestHasExactOrigin(request, config)) {
    return safeJsonResponse({ error: 'Open CodeAI on this computer to show files in its file manager.' }, { status: 403 });
  }
  const query = new URL(request.url).searchParams;
  const checkoutId = query.get('checkoutId') || '';
  const requested = query.get('path') || '';
  if (!checkoutId || checkoutId.length > 128 || !requested || requested.length > 4096 || requested.startsWith('/')) {
    return safeJsonResponse({ error: 'A valid checkout and repository-relative file path are required.' }, { status: 400 });
  }
  try {
    const checkout = await getCheckoutRegistry(config.repositoriesRoot, config.repositoryDiscoveryDepth).resolve(checkoutId);
    await revealRepositoryFile(checkout.realPath, requested);
    return new Response(null, { status: 204 });
  } catch (error) {
    return safeJsonResponse({ error: publicError(error) }, { status: error instanceof RepositoryFileError ? error.status : 400 });
  }
}
