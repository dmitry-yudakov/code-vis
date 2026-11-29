import { describe, expect, it, vi } from 'vitest';
import { PermissionBroker } from '@/server/runs/permissionBroker';
import { MAX_QUEUED_RUNS, RunRegistry, type RunAccess } from '@/server/runs/runRegistry';
import type { AgentEvent, AgentExecution } from '@/shared/types';

describe('planned restart admission', () => {
  it('restores all eight execution slots and 32 queued turns before startup releases dispatch', async () => {
    const registry = new RunRegistry(8);
    expect(registry.holdStartupRecovery()).toBe('acquired');
    const running = vi.fn(async () => undefined);
    const ids = Array.from({ length: 40 }, () => crypto.randomUUID());
    for (const runId of ids) {
      expect(registry.reserve({ runId, sessionId: runId, participantId: 'agent', providerKey: runId,
        checkoutId: 'repo', access: 'read', cancel: vi.fn() }, true)).toMatchObject({ accepted: true });
      registry.activate(runId, { execute: running, cancelQueued: async () => undefined });
    }
    expect(registry.list().active).toHaveLength(40);
    expect(registry.list().active.every(run => run.state === 'queued')).toBe(true);
    expect(running).not.toHaveBeenCalled();
    registry.releaseMaintenance();
    expect(registry.list().active.filter(run => run.state === 'running')).toHaveLength(8);
    await Promise.all(ids.map(runId => registry.wait(runId)));
    expect(running).toHaveBeenCalledTimes(40);
  });

  it('permits checkpoint reads during drain and closes helper admission before building', async () => {
    const registry = new RunRegistry();
    const read = registry.acquireCheckoutRead('/repo')!;
    expect(registry.beginDrain()).toBe('acquired');
    const finalization = registry.acquireCheckoutRead('/repo');
    expect(finalization).toBeTypeOf('function');
    const drained = registry.drain();
    read(); finalization!();
    await drained;
    expect(registry.acquireCheckoutRead('/repo')).toBeUndefined();
  });
});

interface TurnOptions {
  sessionId?: string;
  participantId?: string;
  providerKey?: string;
  checkoutId?: string;
  checkoutPath?: string;
  access?: RunAccess;
  execution?: AgentExecution;
  waitForCheckout?: boolean;
  blockedBySessions?: string[];
  saveRunNow?(): Promise<void>;
}

function turn(registry: RunRegistry, options: TurnOptions = {}) {
  const runId = crypto.randomUUID();
  const execute = vi.fn(async () => new Promise<void>(() => undefined));
  const cancelQueued = vi.fn(async () => undefined);
  const reservation = registry.reserve({
    runId,
    sessionId: options.sessionId || crypto.randomUUID(),
    participantId: options.participantId || crypto.randomUUID(),
    providerKey: options.providerKey || `provider:${crypto.randomUUID()}`,
    checkoutId: options.checkoutId || `checkout:${crypto.randomUUID()}`,
    checkoutPath: options.checkoutPath,
    access: options.access || 'read',
    mode: options.access === 'write' ? 'agent' : 'ask',
    execution: options.execution,
    waitForCheckout: options.waitForCheckout,
    blockedBySessions: options.blockedBySessions,
    cancel: vi.fn(),
  });
  expect(reservation).toMatchObject({ accepted: true, runId });
  registry.activate(runId, { execute, cancelQueued, saveRunNow: options.saveRunNow });
  return { runId, execute, cancelQueued };
}

async function scheduled(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe('machine run scheduler', () => {
  it('runs the selected read-only idea alongside an earlier session while keeping other ideas parked', async () => {
    const registry = new RunRegistry(2);
    const save = vi.fn(async () => undefined);
    const current = turn(registry, { checkoutPath: '/repos/a' });
    const earlier = turn(registry, { checkoutPath: '/repos/a', waitForCheckout: true });
    const selected = turn(registry, { checkoutPath: '/repos/a', waitForCheckout: true, saveRunNow: save });
    expect(registry.currentRuns.find(run => run.runId === selected.runId)).toMatchObject({ state: 'queued', canRunNow: true });
    expect(await registry.runNow(selected.runId)).toEqual({ ok: true, queued: false });
    expect(await registry.runNow(selected.runId)).toEqual({ ok: true, queued: false });
    expect(save).toHaveBeenCalledOnce();
    expect(current.execute).toHaveBeenCalledOnce();
    expect(selected.execute).toHaveBeenCalledOnce();
    expect(earlier.execute).not.toHaveBeenCalled();
  });

  it('retries a failed Run now save and still waits for exclusive writing access', async () => {
    const registry = new RunRegistry(2);
    const current = turn(registry, { checkoutPath: '/repos/a' });
    const save = vi.fn(async () => undefined).mockRejectedValueOnce(new Error('Disk unavailable'));
    const selected = turn(registry, { checkoutPath: '/repos/a', access: 'write', waitForCheckout: true, saveRunNow: save });
    expect(await registry.runNow(selected.runId)).toMatchObject({ ok: false, status: 503 });
    expect(registry.currentRuns.find(run => run.runId === selected.runId)).toMatchObject({ canRunNow: true });
    expect(await registry.runNow(selected.runId)).toEqual({ ok: true, queued: true });
    expect(registry.currentRuns.find(run => run.runId === selected.runId)?.canRunNow).toBeUndefined();
    expect(selected.execute).not.toHaveBeenCalled();
    registry.finish(current.runId); await scheduled();
    expect(selected.execute).toHaveBeenCalledOnce();
  });

  it('keeps Run now within machine capacity and rejects a retry after cancellation', async () => {
    const registry = new RunRegistry(1);
    const current = turn(registry, { checkoutPath: '/repos/a' });
    const selected = turn(registry, { checkoutPath: '/repos/a', waitForCheckout: true, saveRunNow: async () => undefined });
    expect(await registry.runNow(selected.runId)).toEqual({ ok: true, queued: true });
    expect(selected.execute).not.toHaveBeenCalled();
    expect(await registry.cancel(selected.runId)).toBe('accepted');
    expect(await registry.runNow(selected.runId)).toMatchObject({ ok: false, status: 409 });
    registry.finish(current.runId); await scheduled();
    expect(selected.execute).not.toHaveBeenCalled();
  });

  it('settles saving Run now before cancelling without dispatching the provider', async () => {
    const registry = new RunRegistry(2);
    let finishSave!: () => void;
    const save = () => new Promise<void>(resolve => { finishSave = resolve; });
    const selected = turn(registry, { waitForCheckout: true, blockedBySessions: ['earlier'], saveRunNow: save });
    const saving = registry.runNow(selected.runId);
    await scheduled();
    const cancelling = registry.cancel(selected.runId, true);
    registry.releaseSessionBlockers('earlier');
    expect(selected.cancelQueued).not.toHaveBeenCalled();
    finishSave();
    await saving;
    expect(await cancelling).toBe('accepted');
    expect(selected.execute).not.toHaveBeenCalled();
    expect(selected.cancelQueued).toHaveBeenCalledOnce();
  });

  it('holds queued ideas until predecessors are archived, allowing follow-ups and unrelated work', async () => {
    const registry = new RunRegistry(4);
    const currentId = crypto.randomUUID();
    const firstId = crypto.randomUUID();
    const secondId = crypto.randomUUID();
    const current = turn(registry, { sessionId: currentId, checkoutPath: '/repos/a', access: 'read' });
    const first = turn(registry, { sessionId: firstId, checkoutPath: '/repos/a', access: 'read', waitForCheckout: true });
    const second = turn(registry, { sessionId: secondId, checkoutPath: '/repos/a/nested', access: 'read', waitForCheckout: true });
    const later = turn(registry, { checkoutPath: '/repos/a', access: 'read' });
    const unrelated = turn(registry, { checkoutPath: '/repos/b', access: 'write' });
    await scheduled();
    expect(current.execute).toHaveBeenCalledOnce();
    expect(unrelated.execute).toHaveBeenCalledOnce();
    for (const task of [first, second]) expect(task.execute).not.toHaveBeenCalled();
    expect(later.execute).toHaveBeenCalledOnce();
    registry.finish(current.runId); await scheduled();
    expect(first.execute).not.toHaveBeenCalled();
    const followup = turn(registry, { sessionId: currentId, checkoutPath: '/repos/a', access: 'write' });
    registry.finish(later.runId); await scheduled();
    expect(followup.execute).toHaveBeenCalledOnce();
    registry.finish(followup.runId);
    registry.releaseSessionBlockers(currentId); await scheduled();
    expect(first.execute).toHaveBeenCalledOnce();
    expect(second.execute).not.toHaveBeenCalled();
    registry.finish(first.runId); await scheduled();
    expect(second.execute).not.toHaveBeenCalled();
    registry.releaseSessionBlockers(firstId); await scheduled();
    expect(second.execute).toHaveBeenCalledOnce();
    registry.finish(second.runId); await scheduled();
  });

  it('keeps after-current-work scheduling when a queued writing turn changes to Ask', async () => {
    const registry = new RunRegistry(4);
    const sessionId = crypto.randomUUID();
    const current = turn(registry, { sessionId, checkoutId: 'a', access: 'read' });
    const runId = crypto.randomUUID();
    const execute = vi.fn(async () => new Promise<void>(() => undefined));
    expect(registry.reserve({ runId, sessionId: crypto.randomUUID(), participantId: 'agent', providerKey: 'next',
      checkoutId: 'a', access: 'write', mode: 'agent', waitForCheckout: true, cancel: vi.fn(),
      changeMode: async () => ({ ok: true }) })).toMatchObject({ accepted: true });
    registry.activate(runId, { execute, cancelQueued: async () => undefined });
    expect(await registry.changeMode(runId, 'ask')).toEqual({ ok: true });
    await scheduled();
    expect(execute).not.toHaveBeenCalled();
    expect(registry.list().active.find(run => run.runId === runId)).toMatchObject({ state: 'queued', mode: 'ask' });
    registry.finish(current.runId); await scheduled();
    expect(execute).not.toHaveBeenCalled();
    registry.releaseSessionBlockers(sessionId); await scheduled();
    expect(execute).toHaveBeenCalledOnce();
  });

  it('waits for idle saved sessions and holds promotion through an edit', async () => {
    const registry = new RunRegistry(2);
    const idle = crypto.randomUUID();
    const runId = crypto.randomUUID();
    const execute = vi.fn(async () => new Promise<void>(() => undefined));
    let finishEdit!: () => void;
    const editQueued = vi.fn(() => new Promise<void>(resolve => { finishEdit = resolve; }));
    registry.reserve({ runId, sessionId: 'idea', participantId: 'agent', providerKey: 'idea', checkoutId: 'a',
      access: 'read', waitForCheckout: true, blockedBySessions: [idle], cancel: vi.fn() });
    registry.activate(runId, { execute, cancelQueued: async () => undefined, editQueued });
    const saving = registry.editQueuedMessage(runId, 'Revised idea', 'Original idea');
    registry.releaseSessionBlockers(idle); await scheduled();
    expect(execute).not.toHaveBeenCalled();
    expect(await registry.editQueuedMessage(runId, 'Other device', 'Original idea')).toMatchObject({ ok: false, status: 409 });
    finishEdit();
    expect(await saving).toEqual({ ok: true });
    await scheduled();
    expect(execute).toHaveBeenCalledOnce();
    expect(await registry.editQueuedMessage(runId, 'Too late', 'Revised idea')).toMatchObject({ ok: false, status: 409 });
    registry.finish(runId);
  });

  it.each([false, true])('cancels during an edit without starting the provider (save fails: %s)', async fails => {
    const registry = new RunRegistry();
    const runId = crypto.randomUUID();
    let settle!: () => void;
    let finishCancel!: () => void;
    const execute = vi.fn(async () => undefined);
    const cancelQueued = vi.fn(() => new Promise<void>(resolve => { finishCancel = resolve; }));
    registry.reserve({ runId, sessionId: 'idea', participantId: 'agent', providerKey: 'idea', checkoutId: 'a',
      access: 'read', waitForCheckout: true, blockedBySessions: ['idle'], cancel: vi.fn() });
    registry.activate(runId, { execute, cancelQueued, editQueued: () => new Promise<void>((resolve, reject) => {
      settle = () => fails ? reject(new Error('disk unavailable')) : resolve();
    }) });
    const saving = registry.editQueuedMessage(runId, 'Updated', 'Original');
    const saved = saving.catch(error => error);
    await scheduled();
    const cancelling = registry.cancel(runId);
    const duplicateCancellation = registry.cancel(runId);
    settle();
    await saved;
    await scheduled();
    registry.releaseSessionBlockers('idle'); await scheduled();
    expect(execute).not.toHaveBeenCalled();
    finishCancel();
    expect(await cancelling).toBe('accepted');
    expect(await duplicateCancellation).toBe('accepted');
    await scheduled();
    expect(execute).not.toHaveBeenCalled();
    expect(cancelQueued).toHaveBeenCalledOnce();
    expect(registry.currentRuns).toEqual([]);
  });

  it('drops only provisional dependencies when an earlier append fails', async () => {
    const registry = new RunRegistry();
    const runId = crypto.randomUUID();
    registry.reserve({ runId, sessionId: 'empty-shell', participantId: 'agent', providerKey: 'empty', checkoutId: 'a', access: 'read', cancel: vi.fn() });
    const idea = turn(registry, { checkoutId: 'a', checkoutPath: '/repos/a', waitForCheckout: true });
    await scheduled();
    expect(idea.execute).not.toHaveBeenCalled();
    const reader = registry.acquireCheckoutRead('/repos/a')!;
    registry.release(runId); await scheduled();
    expect(registry.currentRuns.find(run => run.runId === idea.runId)?.status).not.toContain('archived');
    reader(); await scheduled();
    expect(idea.execute).toHaveBeenCalledOnce();
    registry.finish(idea.runId);
    registry.reserve({ runId: 'failed-followup', sessionId: 'saved-session', participantId: 'agent', providerKey: 'saved', checkoutId: 'a', access: 'read', cancel: vi.fn() });
    const later = turn(registry, { checkoutId: 'a', waitForCheckout: true, blockedBySessions: ['saved-session'] });
    registry.release('failed-followup'); await scheduled();
    expect(later.execute).not.toHaveBeenCalled();
    registry.releaseSessionBlockers('saved-session'); await scheduled();
    expect(later.execute).toHaveBeenCalledOnce();
  });

  it('retains a provisional checkout blocker until both earlier same-session reservations settle', async () => {
    const registry = new RunRegistry();
    const input = { sessionId: 'empty-shell', participantId: 'agent', providerKey: 'empty', checkoutId: 'a', access: 'read' as const, cancel: vi.fn() };
    expect(registry.reserve({ ...input, runId: 'first' }).accepted).toBe(true);
    expect(registry.reserve({ ...input, runId: 'second', queueIfBusy: true }).accepted).toBe(true);
    const idea = turn(registry, { checkoutId: 'a', checkoutPath: '/repos/a', waitForCheckout: true });
    registry.release('first');
    await scheduled();
    expect(idea.execute).not.toHaveBeenCalled();
    registry.release('second');
    await scheduled();
    expect(idea.execute).toHaveBeenCalledOnce();
  });

  it('refuses queued-only removal after the follow-up is promoted', async () => {
    const registry = new RunRegistry();
    const active = turn(registry, { sessionId: 'conversation', checkoutId: 'a' });
    const cancel = vi.fn();
    registry.reserve({ runId: 'successor', sessionId: 'conversation', participantId: 'agent', providerKey: 'successor',
      checkoutId: 'a', access: 'read', queueIfBusy: true, cancel });
    const execute = vi.fn(async () => new Promise<void>(() => undefined));
    registry.activate('successor', { execute, cancelQueued: vi.fn() });
    await scheduled();
    expect(execute).not.toHaveBeenCalled();
    registry.finish(active.runId);
    await scheduled();
    expect(execute).toHaveBeenCalledOnce();
    expect(await registry.cancel('successor', true)).toBe('started');
    expect(cancel).not.toHaveBeenCalled();
  });

  it('lets parked ideas yield to checkout recovery and worktree creation', async () => {
    const registry = new RunRegistry();
    const idea = turn(registry, { checkoutPath: '/repos/a', waitForCheckout: true, blockedBySessions: ['idle'] });
    const recover = registry.acquireCheckoutWrite('/repos/a');
    expect(recover).toBeTypeOf('function');
    registry.releaseSessionBlockers('idle'); await scheduled();
    expect(idea.execute).not.toHaveBeenCalled();
    recover!(); await scheduled();
    expect(idea.execute).toHaveBeenCalledOnce(); registry.finish(idea.runId);
    const parked = turn(registry, { checkoutPath: '/repos/a', waitForCheckout: true, blockedBySessions: ['other'] });
    const admission = registry.acquireWorktreeCreation();
    if (!admission.acquired) throw new Error('Creation refused');
    expect(admission.lease.acquireScopes(['/repos/a'])).toEqual({ acquired: true });
    registry.releaseSessionBlockers('other'); await scheduled();
    expect(parked.execute).not.toHaveBeenCalled();
    admission.lease.release(); await scheduled();
    expect(parked.execute).toHaveBeenCalledOnce();
  });

  it('creates alongside verified Local turns and read-only Git leases while new affected turns wait', async () => {
    const registry = new RunRegistry(3);
    const source = turn(registry, { checkoutPath: '/repos/a', access: 'write', execution: 'local' });
    const sibling = turn(registry, { checkoutPath: '/worktrees/a', access: 'write', execution: 'local' });
    await scheduled();
    const read = registry.acquireCheckoutRead('/repos/a', undefined, true)!;
    const admission = registry.acquireWorktreeCreation();
    if (!admission.acquired) throw new Error('Creation was refused');
    try {
      expect(admission.lease.acquireScopes(['/repos/a', '/worktrees/a', '/worktrees/new'], {
        root: '/worktrees', registered: ['/worktrees/a'], independent: ['/repos/a'],
        concurrentTurnRoots: ['/repos/a', '/worktrees/a'],
      })).toEqual({ acquired: true });
      expect(registry.acquireCheckoutWrite('/repos/a')).toBeUndefined();
      expect(registry.acquireCheckoutWrite('/worktrees/a')).toBeUndefined();
      expect(registry.acquireCheckoutRead('/repos/a/.git', undefined, true)).toBeUndefined();
      const nextRead = registry.acquireCheckoutRead('/worktrees/a', undefined, true)!;
      expect(nextRead).toBeTypeOf('function'); nextRead();
      expect(registry.acquireCheckoutRead('/worktrees/new', undefined, true)).toBeUndefined();
      const next = turn(registry, { checkoutPath: '/repos/a', access: 'write' });
      registry.finish(source.runId); read(); await scheduled();
      expect(next.execute).not.toHaveBeenCalled();
      admission.lease.release(); await scheduled();
      expect(next.execute).toHaveBeenCalledOnce(); registry.finish(next.runId);
    } finally { read(); admission.lease.release(); registry.finish(source.runId); registry.finish(sibling.runId); }
  });

  it.each(['/repos', '/repos/a/nested', '/worktrees/a/nested', '/worktrees/unverified'])('still excludes a turn at %s around concurrent roots', (checkoutPath) => {
    const registry = new RunRegistry();
    const run = turn(registry, { checkoutPath, access: 'write' });
    const admission = registry.acquireWorktreeCreation();
    if (!admission.acquired) throw new Error('Creation was refused');
    try {
      expect(admission.lease.acquireScopes(['/repos/a', '/worktrees/a', '/worktrees/unverified'], {
        root: '/worktrees', registered: ['/worktrees/a', '/worktrees/unverified'], independent: ['/repos/a'],
        concurrentTurnRoots: ['/repos/a', '/worktrees/a'],
      })).toMatchObject({ acquired: false, conflict: { kind: 'turn' } });
    } finally { admission.lease.release(); registry.finish(run.runId); }
  });

  it('allows read-only common Git mounts while still excluding Docker writers, Undo and unclassified reads', () => {
    const registry = new RunRegistry();
    const proof = { root: '/worktrees', registered: ['/worktrees/a'], independent: ['/repos/a'],
      concurrentTurnRoots: ['/repos/a', '/worktrees/a'] };
    const admission = registry.acquireWorktreeCreation();
    if (!admission.acquired) throw new Error('Creation was refused');
    try {
      const writer = turn(registry, { checkoutPath: '/worktrees/a', access: 'write', execution: 'docker' });
      expect(admission.lease.acquireScopes(['/repos/a', '/worktrees/a'], proof)).toMatchObject({ acquired: false, conflict: { kind: 'turn' } });
      registry.finish(writer.runId);
      const undo = registry.acquireCheckoutWrite('/worktrees/a')!;
      expect(admission.lease.acquireScopes(['/repos/a', '/worktrees/a'], proof)).toMatchObject({ acquired: false, conflict: { kind: 'recovery' } });
      undo();
      const unknownRead = registry.acquireCheckoutRead('/repos/a/.git')!;
      expect(admission.lease.acquireScopes(['/repos/a', '/worktrees/a'], proof)).toMatchObject({ acquired: false, conflict: { kind: 'git-read' } });
      unknownRead();
      const readOnly = registry.acquireCheckoutRead('/repos/a/.git', undefined, true)!;
      expect(admission.lease.acquireScopes(['/repos/a', '/worktrees/a'], proof)).toEqual({ acquired: true });
      const nextReadOnly = registry.acquireCheckoutRead('/repos/a/.git', undefined, true)!;
      expect(nextReadOnly).toBeTypeOf('function'); nextReadOnly();
      expect(registry.acquireMaintenance()).toBe('live-runs');
      admission.lease.release();
      expect(registry.acquireCheckoutWrite('/repos/a')).toBeUndefined();
      expect(registry.acquireMaintenance()).toBe('live-runs');
      readOnly();
      expect(registry.acquireMaintenance()).toBe('acquired'); registry.releaseMaintenance();
    } finally { admission.lease.release(); }
  });

  it('admits only proved ordinary checkout roots and metadata while unknown Local checkouts wait', async () => {
    const registry = new RunRegistry(3);
    const admission = registry.acquireWorktreeCreation();
    if (!admission.acquired) throw new Error('Creation was refused');
    const proof = { root: '/worktrees', registered: [], independent: ['/repos/a', '/repos/b'] };
    const unknown = registry.acquireCheckoutWrite('/repos/new-linked')!;
    expect(admission.lease.acquireScopes(['/repos/a'], proof)).toMatchObject({ acquired: false, conflict: { kind: 'recovery' } });
    unknown();
    const read = registry.acquireCheckoutRead('/repos/new-linked')!;
    expect(admission.lease.acquireScopes(['/repos/a'], proof)).toMatchObject({ acquired: false, conflict: { kind: 'git-read' } });
    read();
    expect(admission.lease.acquireScopes(['/repos/a'], proof)).toEqual({ acquired: true });
    const independentRead = registry.acquireCheckoutRead('/repos/b/.git/objects')!;
    expect(independentRead).toBeTypeOf('function'); independentRead();
    expect(registry.acquireCheckoutWrite('/repos/b/nested-linked')).toBeUndefined();
    expect(registry.acquireCheckoutRead('/repos/new-linked')).toBeUndefined();
    const waiting = turn(registry, { checkoutPath: '/repos/new-linked', access: 'write' });
    const nested = turn(registry, { checkoutPath: '/repos/b/nested-linked', access: 'write' });
    const unrelated = turn(registry, { checkoutPath: '/repos/b', access: 'write' });
    await scheduled();
    expect(unrelated.execute).toHaveBeenCalledOnce();
    expect(waiting.execute).not.toHaveBeenCalled(); expect(nested.execute).not.toHaveBeenCalled();
    registry.finish(unrelated.runId); admission.lease.release(); await scheduled();
    expect(waiting.execute).toHaveBeenCalledOnce(); expect(nested.execute).toHaveBeenCalledOnce();
  });
  it('refuses existing unknown managed locks but permits descendants of unrelated registered worktrees', () => {
    const registry = new RunRegistry();
    const admission = registry.acquireWorktreeCreation();
    if (!admission.acquired) throw new Error('Creation was refused');
    const proof = { root: '/worktrees', registered: ['/worktrees/b'] };
    const undo = registry.acquireCheckoutWrite('/worktrees/unknown')!;
    expect(admission.lease.acquireScopes(['/repos/a'], proof)).toMatchObject({ acquired: false, conflict: { kind: 'recovery' } });
    undo();
    const reader = registry.acquireCheckoutRead('/worktrees/unknown/.git')!;
    expect(admission.lease.acquireScopes(['/repos/a'], proof)).toMatchObject({ acquired: false, conflict: { kind: 'git-read' } });
    reader();
    const unrelated = registry.acquireCheckoutRead('/worktrees/b/.git')!;
    expect(admission.lease.acquireScopes(['/repos/a'], proof)).toEqual({ acquired: true });
    const nextReader = registry.acquireCheckoutRead('/worktrees/b/src')!;
    expect(nextReader).toBeTypeOf('function'); nextReader(); unrelated();
    expect(registry.acquireCheckoutWrite('/worktrees/unknown')).toBeUndefined();
    expect(registry.acquireCheckoutRead('/worktrees/unknown')).toBeUndefined();
    admission.lease.release();
  });
  it('admits worktree creation alongside unrelated runs while preserving source and restart exclusion', async () => {
    const registry = new RunRegistry(2);
    const unrelated = turn(registry, { checkoutPath: '/repos/b', access: 'write' });
    const admission = registry.acquireWorktreeCreation();
    expect(admission.acquired).toBe(true);
    if (!admission.acquired) throw new Error('Creation was refused');
    const lease = admission.lease;
    expect(registry.acquireMaintenance()).toBe('live-runs');
    expect(registry.acquireWorktreeCreation()).toMatchObject({ acquired: false, conflict: { kind: 'creation' } });
    expect(lease.acquireScopes(['/repos/a', '/worktrees/a'])).toEqual({ acquired: true });
    expect(registry.acquireCheckoutRead('/repos/a/.git')).toBeUndefined();
    expect(registry.acquireCheckoutWrite('/worktrees/a')).toBeUndefined();
    const ownRead = registry.acquireCheckoutRead('/repos/a/.git', lease.token);
    expect(ownRead).toBeTypeOf('function'); ownRead!();
    const waiting = turn(registry, { checkoutPath: '/repos/a', access: 'write' });
    registry.finish(unrelated.runId);
    const next = turn(registry, { checkoutPath: '/repos/b', access: 'read' });
    await scheduled();
    expect(waiting.execute).not.toHaveBeenCalled();
    expect(next.execute).toHaveBeenCalledOnce();
    lease.release();
    await scheduled();
    expect(waiting.execute).toHaveBeenCalledOnce();
  });

  it('checks live and reserved source scopes at grant and reports bounded public blockers', async () => {
    const registry = new RunRegistry();
    const admission = registry.acquireWorktreeCreation();
    if (!admission.acquired) throw new Error('Creation was refused');
    const runId = crypto.randomUUID(), sessionId = crypto.randomUUID();
    registry.reserve({ runId, sessionId, checkoutId: 'a', checkoutPath: '/worktrees/new-sibling', access: 'write', participantId: 'agent', providerKey: 'private-key', cancel() {} });
    expect(admission.lease.acquireScopes(['/repos/a', '/worktrees/new-sibling'])).toEqual({ acquired: false,
      conflict: { kind: 'turn', blockingTurns: [{ sessionId, state: 'preparing' }] } });
    registry.release(runId);
    const reader = registry.acquireCheckoutRead('/repos/a/.git')!;
    expect(admission.lease.acquireScopes(['/repos/a'])).toMatchObject({ acquired: false, conflict: { kind: 'git-read' } });
    reader();
    const recovery = registry.acquireCheckoutWrite('/repos/a')!;
    expect(admission.lease.acquireScopes(['/repos/a'])).toMatchObject({ acquired: false, conflict: { kind: 'recovery' } });
    recovery();
    expect(admission.lease.acquireScopes(['/repos/a'])).toEqual({ acquired: true });
    admission.lease.release();
    expect(registry.acquireMaintenance()).toBe('acquired');
    expect(registry.acquireWorktreeCreation()).toMatchObject({ acquired: false, conflict: { kind: 'maintenance' } });
  });

  it('serializes session archiving with turn admission and machine maintenance', () => {
    const registry = new RunRegistry();
    const release = registry.acquireSessionArchive('session-a');
    expect(release).toBeTypeOf('function');
    expect(registry.acquireSessionArchive('session-a')).toBeUndefined();
    expect(registry.acquireMaintenance()).toBe('live-runs');
    const input = { runId: crypto.randomUUID(), sessionId: 'session-a', participantId: 'agent', providerKey: 'provider', checkoutId: 'checkout', access: 'read' as const, cancel: vi.fn() };
    expect(registry.reserve(input)).toEqual({ accepted: false, reason: 'session-archiving' });
    release!();
    expect(registry.reserve(input)).toMatchObject({ accepted: true });
    expect(registry.acquireSessionArchive('session-a')).toBeUndefined();
    registry.release(input.runId);
    expect(registry.acquireMaintenance()).toBe('acquired');
    expect(registry.acquireSessionArchive('session-a')).toBeUndefined();
    registry.releaseMaintenance();
    registry.acquireSessionArchive('session-a')!();
  });

  it('excludes overlapping checkout paths even when their registry identities differ', async () => {
    const registry = new RunRegistry(3);
    const parent = turn(registry, { checkoutPath: '/repos/project', access: 'write' });
    const child = turn(registry, { checkoutPath: '/repos/project/package', access: 'read' });
    const sibling = turn(registry, { checkoutPath: '/repos/project-other', access: 'write' });
    await scheduled();
    expect(parent.execute).toHaveBeenCalledOnce();
    expect(child.execute).not.toHaveBeenCalled();
    expect(sibling.execute).toHaveBeenCalledOnce();
    registry.finish(parent.runId);
    await scheduled();
    expect(child.execute).toHaveBeenCalledOnce();
    const enclosing = turn(registry, { checkoutPath: '/repos', access: 'write' });
    await scheduled();
    expect(enclosing.execute).not.toHaveBeenCalled();
  });

  it('guards helper bind sources from enclosing writers without blocking live root diffs', async () => {
    const registry = new RunRegistry(2);
    const release = registry.acquireCheckoutRead('/repos/project/package');
    expect(release).toBeTypeOf('function');
    const writer = turn(registry, { checkoutPath: '/repos/project', access: 'write' });
    await scheduled();
    expect(writer.execute).not.toHaveBeenCalled();
    release!();
    await scheduled();
    expect(writer.execute).toHaveBeenCalledOnce();
    expect(registry.acquireCheckoutRead('/repos/project/package')).toBeUndefined();
    const releaseRoot = registry.acquireCheckoutRead('/repos/project');
    expect(releaseRoot).toBeTypeOf('function');
    releaseRoot!();
  });

  it('runs to capacity, exposes queue positions, and promotes FIFO when a slot opens', async () => {
    const registry = new RunRegistry(2);
    const first = turn(registry);
    const second = turn(registry);
    const third = turn(registry);
    await scheduled();

    expect(first.execute).toHaveBeenCalledOnce();
    expect(second.execute).toHaveBeenCalledOnce();
    expect(third.execute).not.toHaveBeenCalled();
    expect(registry.list().active).toEqual([
      expect.objectContaining({ runId: first.runId, state: 'running', startedAt: expect.any(Number) }),
      expect.objectContaining({ runId: second.runId, state: 'running', startedAt: expect.any(Number) }),
      expect.objectContaining({ runId: third.runId, state: 'queued', queuePosition: 1 }),
    ]);

    registry.finish(first.runId);
    await scheduled();
    expect(third.execute).toHaveBeenCalledOnce();
    expect(registry.list().active).toContainEqual(expect.objectContaining({
      runId: third.runId, state: 'running',
    }));
  });

  it('lets readers overlap, gives a waiting writer priority, and bypasses a blocked checkout', async () => {
    const registry = new RunRegistry(3);
    const firstReader = turn(registry, { checkoutId: 'shared', access: 'read' });
    const secondReader = turn(registry, { checkoutId: 'shared', access: 'read' });
    const independent = turn(registry, { checkoutId: 'other', access: 'write' });
    const writer = turn(registry, { checkoutId: 'shared', access: 'write' });
    const lateReader = turn(registry, { checkoutId: 'shared', access: 'read' });
    const laterIndependent = turn(registry, { checkoutId: 'third', access: 'read' });
    await scheduled();

    expect(firstReader.execute).toHaveBeenCalledOnce();
    expect(secondReader.execute).toHaveBeenCalledOnce();
    expect(independent.execute).toHaveBeenCalledOnce();
    expect(writer.execute).not.toHaveBeenCalled();
    expect(lateReader.execute).not.toHaveBeenCalled();

    registry.finish(independent.runId);
    await scheduled();
    expect(laterIndependent.execute).toHaveBeenCalledOnce();
    expect(writer.execute).not.toHaveBeenCalled();

    registry.finish(firstReader.runId);
    registry.finish(secondReader.runId);
    await scheduled();
    expect(writer.execute).toHaveBeenCalledOnce();
    expect(lateReader.execute).not.toHaveBeenCalled();

    registry.finish(writer.runId);
    await scheduled();
    expect(lateReader.execute).toHaveBeenCalledOnce();
  });

  it('reserves session and provider uniqueness atomically and releases failed appends', () => {
    const registry = new RunRegistry(2);
    const firstId = crypto.randomUUID();
    expect(registry.reserve({
      runId: firstId,
      sessionId: 'session-a',
      participantId: 'agent-a',
      providerKey: 'provider-session-a',
      checkoutId: 'checkout-a',
      access: 'read',
      cancel: vi.fn(),
    })).toMatchObject({ accepted: true });
    expect(registry.reserve({
      runId: crypto.randomUUID(),
      sessionId: 'session-a',
      participantId: 'agent-b',
      providerKey: 'provider-session-b',
      checkoutId: 'checkout-b',
      access: 'read',
      cancel: vi.fn(),
    })).toMatchObject({ accepted: false, reason: 'session-conflict' });
    expect(registry.reserve({
      runId: crypto.randomUUID(),
      sessionId: 'session-b',
      participantId: 'agent-c',
      providerKey: 'provider-session-a',
      checkoutId: 'checkout-b',
      access: 'read',
      cancel: vi.fn(),
    })).toMatchObject({ accepted: false, reason: 'provider-conflict' });
    expect(registry.list().active).toEqual([]);
    expect(registry.release(firstId)).toBe(true);
    expect(registry.reserve({
      runId: crypto.randomUUID(),
      sessionId: 'session-a',
      participantId: 'agent-a',
      providerKey: 'provider-session-a',
      checkoutId: 'checkout-a',
      access: 'read',
      cancel: vi.fn(),
    })).toMatchObject({ accepted: true });
  });

  it('grants the maintenance lease only with no live run and refuses every reservation while it is held', async () => {
    const registry = new RunRegistry(2);
    const reservation = {
      sessionId: 'session-a', participantId: 'agent-a', providerKey: 'provider-a', checkoutId: 'checkout-a',
      access: 'read' as const, cancel: vi.fn(),
    };
    // A reservation whose canonical append has not finished is already live.
    const reserved = crypto.randomUUID();
    expect(registry.reserve({ ...reservation, runId: reserved })).toMatchObject({ accepted: true });
    expect(registry.acquireMaintenance()).toBe('live-runs');
    registry.release(reserved);

    const running = turn(registry);
    await scheduled();
    expect(registry.acquireMaintenance()).toBe('live-runs');
    registry.finish(running.runId);
    // A finished run stays replayable but no longer blocks.
    expect(registry.list().recent).toHaveLength(1);

    expect(registry.acquireMaintenance()).toBe('acquired');
    expect(registry.acquireMaintenance()).toBe('held');
    expect(registry.reserve({ ...reservation, runId: crypto.randomUUID() })).toEqual({ accepted: false, reason: 'maintenance' });
    expect(registry.list().active).toEqual([]);

    registry.releaseMaintenance();
    expect(registry.reserve({ ...reservation, runId: crypto.randomUUID() })).toMatchObject({ accepted: true });
  });

  it('bounds waiting reservations before their canonical messages are appended', () => {
    const registry = new RunRegistry(1);
    expect(registry.start({
      runId: crypto.randomUUID(),
      sessionId: 'running',
      participantId: 'agent-running',
      cancel: vi.fn(),
    })).toBe(true);
    const reserved: string[] = [];
    for (let index = 0; index < MAX_QUEUED_RUNS; index += 1) {
      const runId = crypto.randomUUID();
      reserved.push(runId);
      expect(registry.reserve({
        runId,
        sessionId: `session-${index}`,
        participantId: `agent-${index}`,
        providerKey: `provider-${index}`,
        checkoutId: `checkout-${index}`,
        access: 'read',
        cancel: vi.fn(),
      })).toMatchObject({ accepted: true });
    }
    expect(registry.reserve({
      runId: crypto.randomUUID(),
      sessionId: 'overflow',
      participantId: 'overflow',
      providerKey: 'overflow',
      checkoutId: 'overflow',
      access: 'read',
      cancel: vi.fn(),
    })).toEqual({ accepted: false, reason: 'queue-full' });
    for (const runId of reserved) expect(registry.release(runId)).toBe(true);
  });

  it('bounds lock-blocked work even when machine capacity is idle', async () => {
    const registry = new RunRegistry(2);
    turn(registry, { checkoutId: 'shared', access: 'write' });
    await scheduled();

    for (let index = 0; index < MAX_QUEUED_RUNS; index += 1) {
      turn(registry, {
        sessionId: `blocked-session-${index}`,
        providerKey: `blocked-provider-${index}`,
        checkoutId: 'shared',
        access: 'read',
      });
    }
    expect(registry.list().active.filter((run) => run.state === 'queued')).toHaveLength(MAX_QUEUED_RUNS);
    expect(registry.reserve({
      runId: crypto.randomUUID(),
      sessionId: 'blocked-overflow',
      participantId: 'blocked-overflow',
      providerKey: 'blocked-overflow',
      checkoutId: 'shared',
      access: 'read',
      cancel: vi.fn(),
    })).toEqual({ accepted: false, reason: 'queue-full' });
  });

  it('keeps a permission wait in its slot and reports needs-you only on its run', async () => {
    const registry = new RunRegistry(1);
    const first = turn(registry);
    const second = turn(registry);
    await scheduled();
    const broker = new PermissionBroker(5_000);
    registry.attachPermissions(first.runId, broker);
    broker.request('approval-a', vi.fn());
    registry.record(first.runId, {
      type: 'permission-request',
      runId: first.runId,
      requestId: 'approval-a',
      participantId: 'agent-a',
      tool: 'Edit',
      detail: 'src/a.ts',
    });
    expect(registry.list().active).toContainEqual(expect.objectContaining({
      runId: first.runId,
      state: 'needs-you',
      pendingPermissionCount: 1,
      pendingPermissions: [{
        requestId: 'approval-a',
        participantId: 'agent-a',
        tool: 'Edit',
        detail: 'src/a.ts',
      }],
      status: 'Waiting for approval — Edit: src/a.ts',
    }));
    expect(second.execute).not.toHaveBeenCalled();
    expect(registry.decide(first.runId, 'approval-a', 'allow')).toBe('accepted');
    registry.record(first.runId, {
      type: 'permission-resolved',
      runId: first.runId,
      requestId: 'approval-a',
      decision: 'allow',
    });
    expect(registry.list().active).toContainEqual(expect.objectContaining({
      runId: first.runId,
      state: 'running',
      pendingPermissionCount: 0,
      pendingPermissions: [],
      status: 'Continuing agent turn',
    }));
    expect(second.execute).not.toHaveBeenCalled();
  });

  it('reports isolated terminal outcomes and current status without exposing transcript text', async () => {
    const registry = new RunRegistry(2);
    const completed = turn(registry);
    const failed = turn(registry);
    await scheduled();
    registry.record(completed.runId, { type: 'status', runId: completed.runId, phase: 'thinking', label: 'Tracing callers' });
    registry.record(completed.runId, { type: 'assistant-delta', runId: completed.runId, delta: 'private answer text' });
    registry.record(completed.runId, { type: 'done', runId: completed.runId, durationMs: 10, cancelled: false });
    registry.finish(completed.runId);
    registry.record(failed.runId, {
      type: 'error',
      runId: failed.runId,
      code: 'process-failed',
      message: 'Provider exited',
      retryable: true,
      delivery: 'possibly-sent',
    });
    registry.record(failed.runId, { type: 'done', runId: failed.runId, durationMs: 11, cancelled: false });
    registry.finish(failed.runId);

    const recent = registry.list().recent;
    expect(recent).toContainEqual(expect.objectContaining({
      runId: completed.runId,
      status: 'Turn completed',
      outcome: 'completed',
      pendingPermissions: [],
    }));
    expect(recent).toContainEqual(expect.objectContaining({
      runId: failed.runId,
      status: 'Provider exited',
      outcome: 'failed',
      pendingPermissions: [],
    }));
    expect(JSON.stringify(recent)).not.toContain('private answer text');
  });

  it('cancels queued work without executing it and immediately repositions later work', async () => {
    const registry = new RunRegistry(1);
    const first = turn(registry);
    const cancelled = turn(registry);
    const third = turn(registry);
    await scheduled();
    expect(registry.list().active).toContainEqual(expect.objectContaining({
      runId: third.runId, queuePosition: 2,
    }));

    expect(await registry.cancel(cancelled.runId)).toBe('accepted');
    await scheduled();
    expect(cancelled.execute).not.toHaveBeenCalled();
    expect(cancelled.cancelQueued).toHaveBeenCalledOnce();
    expect(registry.list().active).toContainEqual(expect.objectContaining({
      runId: third.runId, queuePosition: 1,
    }));

    registry.finish(first.runId);
    await scheduled();
    expect(third.execute).toHaveBeenCalledOnce();
  });

  it('parks a failed queued cancellation without blocking later checkout readers', async () => {
    const registry = new RunRegistry(1);
    const first = turn(registry, { checkoutId: 'shared', access: 'read' });
    const earlierQueued = turn(registry, { checkoutId: 'independent', access: 'read' });
    const queued = turn(registry, { checkoutId: 'shared', access: 'write' });
    const laterReader = turn(registry, { checkoutId: 'shared', access: 'read' });
    queued.cancelQueued.mockRejectedValueOnce(new Error('disk unavailable'));
    await scheduled();
    const events: AgentEvent[] = [];
    registry.subscribe(queued.runId, (event) => events.push(event));

    expect(await registry.cancel(queued.runId)).toBe('failed');
    expect(registry.list().active).toContainEqual(expect.objectContaining({
      runId: queued.runId, state: 'queued', queuePosition: 2,
    }));
    expect(events.some((event) => event.type === 'error' || event.type === 'done')).toBe(false);
    expect(events).toContainEqual(expect.objectContaining({
      type: 'status',
      label: 'Queued · position 2 · cancellation must be retried',
    }));

    expect(await registry.cancel(earlierQueued.runId)).toBe('accepted');
    expect(events.at(-1)).toMatchObject({
      type: 'status',
      label: 'Queued · position 1 · cancellation must be retried',
    });

    registry.finish(first.runId);
    await scheduled();
    expect(queued.execute).not.toHaveBeenCalled();
    expect(laterReader.execute).toHaveBeenCalledOnce();
    expect(await registry.cancel(queued.runId)).toBe('accepted');
    expect(queued.cancelQueued).toHaveBeenCalledTimes(2);
    expect(registry.list().active).not.toContainEqual(expect.objectContaining({ runId: queued.runId }));
  });
});
