import type { AppConfig } from '@/server/config';
import { getSessionStore, primaryRepository } from '@/server/storage/sessionStore';
import { getCheckoutRegistry } from './checkoutRegistry';
import { pendingWorktreeSwitch, type SessionGitScope } from '@/shared/worktreeHandoff';
import { sameWorktree } from '@/shared/worktreeDisplay';
import type { ServerCheckout } from '@/shared/types';

/** Check after the underlying Git operation owns the checkout-family lease. A handoff needs
 * that same family until its new session binding is durable, so neither can pass this boundary. */
async function assertSessionGitBinding(config: AppConfig, checkout: ServerCheckout, scope: SessionGitScope) {
  const store = getSessionStore(config.dataDir, config.hostLabel);
  const session = await store.getSession(scope.sessionId);
  const host = await store.host();
  if (pendingWorktreeSwitch(session) || (primaryRepository(session)?.checkoutId ?? null) !== scope.primaryCheckoutId
    || !session.repositories.some(item => item.checkoutId === checkout.id && item.hostId === host.id)
    || session.worktree && !sameWorktree(session.worktree, checkout.worktree)) {
    throw new Error('The session checkout changed. Refresh the repository before applying this Git action.');
  }
}

/** Resolve once for the route. Ordinary project actions keep their checkout-only contract. */
export async function resolveGitMutation(config: AppConfig, input: { checkoutId: string; sessionScope?: SessionGitScope }) {
  const checkout = await getCheckoutRegistry(config.repositoriesRoot, config.repositoryDiscoveryDepth).resolve(input.checkoutId);
  const scope = input.sessionScope;
  const checkSession = scope ? () => assertSessionGitBinding(config, checkout, scope) : undefined;
  return { checkout, checkSession };
}
