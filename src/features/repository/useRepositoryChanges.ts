'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { SessionGitScope } from '@/shared/worktreeHandoff';
import type { GitDiscardSelection, GitWorkingTree } from '@/shared/types';

/** Git-specific state remains outside the reusable repository shell and presentation views. */
export function useRepositoryChanges(checkoutId: string, apiBase = '/api', sessionScope?: SessionGitScope) {
  const [tree, setTree] = useState<GitWorkingTree>();
  const identity = JSON.stringify([apiBase, checkoutId]);
  const [loadedIdentity, setLoadedIdentity] = useState<string>();
  const [selectedPath, setSelectedPath] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [revision, setRevision] = useState(0);
  const [pushingIdentity, setPushingIdentity] = useState<string>();
  const [mutatingIdentity, setMutatingIdentity] = useState<string>();
  const [commitDraft, setCommitDraft] = useState<{ identity: string; text: string }>();
  const operation = useRef<string | undefined>(undefined);
  const requestRefresh = useRef<() => void>(() => undefined);
  const refresh = useCallback(() => requestRefresh.current(), []);

  useEffect(() => {
    setTree(undefined);
    setSelectedPath(undefined);
    setError(undefined);
    setLoading(false);
    setLoadedIdentity(undefined);
  }, [identity]);

  useEffect(() => {
    if (!checkoutId) return;
    const controller = new AbortController();
    let reading = false;
    let pending = false;
    const load = async () => {
      if (reading) { pending = true; return; }
      reading = true;
      setLoading(true);
      do {
        pending = false;
        setError(undefined);
        try {
          const query = new URLSearchParams({ checkoutId });
          if (apiBase === '/api') query.set('discard', '1');
          const response = await fetch(`${apiBase}/repository/status?${query}`, {
            cache: 'no-store', signal: controller.signal,
          });
          const data = await response.json() as { tree?: GitWorkingTree; error?: string };
          if (controller.signal.aborted) return;
          if (!response.ok || !data.tree) throw new Error(data.error || 'Could not load repository status.');
          setLoadedIdentity(identity);
          setTree(data.tree);
          setSelectedPath((current) => current && data.tree!.files.some((file) => file.path === current) ? current : undefined);
        } catch (reason: unknown) {
          if (controller.signal.aborted) return;
          setLoadedIdentity(identity);
          setError(reason instanceof Error ? reason.message : 'Could not load repository status.');
        }
        // Content and HEAD may change without changing the file list. Diff/history reads also
        // have their own limits and must remain retryable even when status cannot be read.
        setRevision((current) => current + 1);
      } while (pending && !controller.signal.aborted);
      reading = false;
      if (!controller.signal.aborted) setLoading(false);
    };
    requestRefresh.current = () => { void load(); };
    void load();
    return () => {
      requestRefresh.current = () => undefined;
      controller.abort();
    };
  }, [apiBase, checkoutId, identity]);

  const current = loadedIdentity === identity;
  const target = current && !error ? tree?.pushTarget : undefined;
  /** Resolves to where the branch went. The status refreshes either way: a failure may be stale status. */
  const push = useCallback(async (): Promise<string> => {
    setPushingIdentity(identity);
    try {
      const response = await fetch(`${apiBase}/repository/push`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ checkoutId, target, sessionScope }),
      });
      const data = await response.json().catch(() => ({})) as { target?: string; error?: string };
      if (!response.ok || !data.target) throw new Error(data.error || 'Could not push this branch.');
      return data.target;
    } finally {
      setPushingIdentity((held) => held === identity ? undefined : held);
      refresh();
    }
  }, [apiBase, checkoutId, identity, refresh, target, sessionScope]);
  const mutate = useCallback(async (route: 'index' | 'commit' | 'discard', input: { action: 'stage' | 'unstage'; paths: string[] } | { message: string } | GitDiscardSelection): Promise<string | undefined> => {
    if (operation.current) throw new Error('Wait for the current Git operation to finish.');
    const indexState = current && !error ? tree?.indexState : undefined;
    if (!indexState) throw new Error('Refresh Changes before continuing.');
    operation.current = identity;
    setMutatingIdentity(identity);
    try {
      const committing = route === 'commit';
      const response = await fetch(`${apiBase}/repository/${route}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ checkoutId, indexState, sessionScope, ...input }),
      });
      const data = await response.json().catch(() => ({})) as { ok?: boolean; hash?: string; error?: string };
      if (!response.ok || (committing ? !data.hash : !data.ok)) throw new Error(data.error || 'Git operation could not be confirmed. Refresh Changes before retrying.');
      if (committing) setCommitDraft(held => held?.identity === identity ? undefined : held);
      return data.hash;
    } finally {
      operation.current = undefined;
      setMutatingIdentity(held => held === identity ? undefined : held);
      refresh();
    }
  }, [apiBase, checkoutId, current, error, identity, refresh, tree?.indexState, sessionScope]);
  return {
    tree: current ? tree : undefined,
    selectedPath: current ? selectedPath : undefined,
    selectedFile: current ? tree?.files.find((file) => file.path === selectedPath) : undefined,
    loading: Boolean(checkoutId && (loading || !current)),
    error: current ? error : undefined,
    revision,
    refresh,
    selectPath: setSelectedPath,
    closeInspector: () => setSelectedPath(undefined),
    commitMessage: commitDraft?.identity === identity ? commitDraft.text : '',
    setCommitMessage: (text: string) => setCommitDraft({ identity, text }),
    mutating: mutatingIdentity === identity,
    stage: apiBase === '/api' ? (paths: string[]) => mutate('index', { action: 'stage', paths }) : undefined,
    unstage: apiBase === '/api' ? (paths: string[]) => mutate('index', { action: 'unstage', paths }) : undefined,
    commit: apiBase === '/api' ? (message: string) => mutate('commit', { message }) : undefined,
    discard: apiBase === '/api' ? (selection: GitDiscardSelection) => mutate('discard', selection) : undefined,
    pushing: pushingIdentity === identity,
    /** An attached machine's credentials are not this machine's to spend, so it offers no push. */
    push: apiBase === '/api' ? push : undefined,
  };
}
