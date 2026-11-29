import { getConfig } from '@/server/config';
import { findChangedFile, readFileDiff } from '@/server/repository/gitRepository';
import { GIT_REVIEW_HASH, readGitBranchPatch } from '@/server/repository/gitBranchReview';
import { readGitIndexStatus } from '@/server/repository/gitIndex';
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
    const requestedPath = query.get('path') || '';
    const base = query.get('base');
    const head = query.get('head');
    if (!checkoutId || checkoutId.length > 128 || !requestedPath || requestedPath.includes('\0')
      || (base === null && head === null && requestedPath.length > 4096)) {
      return safeJsonResponse({ error: 'A valid checkout and changed file are required.' }, { status: 400 });
    }

    if ((head !== null || base !== null) && !(GIT_REVIEW_HASH.test(head ?? '') && GIT_REVIEW_HASH.test(base ?? ''))) {
      return safeJsonResponse({ error: 'A pinned Git comparison is required.' }, { status: 400 });
    }
    const config = getConfig();
    const checkout = await getCheckoutRegistry(config.repositoriesRoot, config.repositoryDiscoveryDepth).resolve(checkoutId);
    if (base && head) {
      const diff = await readGitBranchPatch(checkout.realPath, { base, head }, requestedPath);
      return diff ? safeJsonResponse({ diff }) : safeJsonResponse({ error: 'That file is not in the branch comparison.' }, { status: 404 });
    }
    const tree = await readGitIndexStatus(checkout.realPath);
    const file = findChangedFile(tree, requestedPath);
    if (!file) return safeJsonResponse({ error: 'That file is not in the current change set.' }, { status: 404 });
    return safeJsonResponse({ diff: await readFileDiff(checkout.realPath, file) });
  } catch (error) {
    return safeJsonResponse({ error: publicError(error) }, { status: 400 });
  }
}
