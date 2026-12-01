import type { CheckoutSummary, SessionWorktree } from './types';

/** A live branch and the display name may change while this registration identity stays fixed. */
export function sameWorktree(expected: SessionWorktree, candidate: SessionWorktree | undefined): boolean {
  return expected.id === candidate?.id && expected.originCheckoutId === candidate.originCheckoutId && expected.baseCommit === candidate.baseCommit;
}

export function worktreeName(worktree: SessionWorktree, liveBranch?: string): string {
  if (worktree.name) return worktree.name;
  const branch = liveBranch || worktree.branch;
  return branch !== 'Detached HEAD' && !branch.startsWith('codeai/session-') ? branch : `Worktree ${worktree.id.slice(0, 8)}`;
}

export function projectWorktreeCheckout(checkouts: readonly CheckoutSummary[], projectId: string | undefined, worktreeId: string) {
  return projectId ? checkouts.find(checkout => checkout.worktree?.id === worktreeId && checkout.worktreeProjectId === projectId) : undefined;
}
