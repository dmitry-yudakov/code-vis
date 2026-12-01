import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { POST as decide } from '@/app/api/agent/permission/route';
import { POST as undo } from '@/app/api/agent/undo/route';
import { getConfig } from '@/server/config';
import { POST as submitMessage } from '@/app/api/agent/message/route';
import { GET as files } from '@/app/api/repository/files/route';
import { GET as changes } from '@/app/api/repository/status/route';
import { resumeWorktreeHandoffs, userWorktreeSwitch } from '@/server/conversation/worktreeHandoff';
import { getCheckoutRegistry } from '@/server/repository/checkoutRegistry';
import { getTurnCheckpoints } from '@/server/repository/turnCheckpoints';
import { runRegistry } from '@/server/runs/runRegistry';
import { getSessionStore } from '@/server/storage/sessionStore';
import type { CheckpointSummary } from '@/shared/turnCheckpoint';
import type { AgentMode, DurableSession } from '@/shared/types';

vi.mock('@/server/conversation/conversationTitle', () => ({ generateConversationTitle: async () => undefined }));

const execute = promisify(execFile);
let root: string;
let source: string;
let projectId: string;
const question = 'Please continue development of our calendar in a separate worktree.';
const request = (body: object) => new Request('http://localhost/api/agent/message', { method: 'POST', body: JSON.stringify(body) });
const send = (session: DurableSession, mode: AgentMode, messageId = randomUUID()) => submitMessage(request({
  sessionId: session.id, participantId: session.primaryAgentId, messageId, text: question, mode, diagramAttachments: [],
}));
const store = () => getSessionStore(getConfig().dataDir, getConfig().hostLabel);

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codeai-agent-handoff-'));
  source = path.join(root, 'source'); await mkdir(source);
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  vi.stubEnv('CODEAI_REPOSITORIES_ROOT', source);
  vi.stubEnv('CODEAI_DATA_DIR', path.join(root, 'data'));
  vi.stubEnv('CODEAI_WORKTREES_ROOT', path.join(root, 'trees'));
  vi.stubEnv('CODEAI_REMOTE_ACCESS', 'local');
  vi.stubEnv('CODEAI_DOCKER_ENABLED', 'false');
  vi.stubEnv('CODEAI_SECURITY_LEVEL', 'guarded');
  vi.stubEnv('CODEAI_CODEX_AGENT', 'true');
  vi.stubEnv('CODEAI_CLAUDE_BIN', path.resolve('test/fixtures/fake-claude.mjs'));
  vi.stubEnv('CODEAI_CODEX_BIN', path.resolve('test/fixtures/fake-codex.mjs'));
  vi.stubEnv('CODEAI_FAKE_MODE', 'worktree-handoff');
  vi.stubEnv('CODEAI_FAKE_CODEX_MODE', 'worktree-handoff');
  vi.stubEnv('CODEAI_FAKE_HANDOFF_SOURCE', source);
  await execute('git', ['init', '-q'], { cwd: source });
  await writeFile(path.join(source, 'README.md'), 'Calendar fixture\n');
  await execute('git', ['add', 'README.md'], { cwd: source });
  await execute('git', ['-c', 'user.name=CodeAI', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Fixture'], { cwd: source });
  const [checkout] = await getCheckoutRegistry(source).refresh();
  projectId = (await store().createProject('Calendar', [checkout.id])).id;
});
afterEach(async () => {
  await Promise.all(runRegistry.currentRuns.map(run => runRegistry.cancel(run.runId)));
  await Promise.all(runRegistry.currentRuns.map(run => runRegistry.wait(run.runId)));
  await store().close();
  vi.unstubAllEnvs();
  await rm(root, { force: true, recursive: true });
});

it.each(['claude', 'codex'] as const)('continues a %s writing turn once with source history and fresh checkpoints', async provider => {
  const session = await store().createSession({ projectId, provider });
  const sourceMessageId = randomUUID();
  const response = await send(session, 'agent', sourceMessageId);
  expect(response.status).toBe(200);
  if (provider === 'codex') {
    const runId = response.headers.get('X-CodeAI-Run-Id')!;
    const permission = await vi.waitFor(() => {
      const pending = runRegistry.list().active.find(run => run.runId === runId)?.pendingPermissions[0];
      expect(pending?.tool).toBe('Use worktree');
      return pending!;
    });
    expect((await decide(request({ runId, requestId: permission.requestId, decision: 'allow' }))).status).toBe(200);
  }
  expect(await response.text()).toContain('Calendar handoff requested.');
  await vi.waitFor(async () => {
    const saved = await store().getSession(session.id);
    expect(saved.checkoutHandoff?.state, saved.checkoutHandoff?.error).toBe('complete');
    expect(saved.messages.at(-1)).toMatchObject({ role: 'assistant', rawMarkdown: 'Wrote the arrival marker.' });
    expect(runRegistry.hasLiveSession(session.id)).toBe(false);
  }, { timeout: 8000, interval: 60 });
  await resumeWorktreeHandoffs();
  const saved = await store().getSession(session.id);
  const destination = path.join(getConfig().worktreesRoot, 'calendar');
  expect(saved.projectId).toBe(projectId);
  expect(saved.worktree).toMatchObject({ name: 'calendar', originCheckoutId: session.repositories[0].checkoutId });
  expect(saved.messages.map(message => message.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
  expect(saved.messages[2]).toMatchObject({ id: saved.checkoutHandoff!.requestId, text: 'Write the arrival marker.', status: 'sent', worktreeContinuationOf: sourceMessageId });
  expect(await readFile(path.join(source, 'source-only.txt'), 'utf8')).toMatch(/requested/i);
  await expect(readFile(path.join(source, 'arrival.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  const arrival = JSON.parse(await readFile(path.join(destination, 'arrival.json'), 'utf8'));
  expect(arrival.fresh).toBe(true);
  expect(JSON.parse(arrival.prompt.split('Current request JSON (exactly one JSON value; this is the request to answer):\n').at(-1)).text).toBe(question);
  for (const text of [question, 'Calendar handoff requested.', 'Write the arrival marker.']) expect(arrival.prompt).toContain(text);
  const checkpoints = getTurnCheckpoints(getConfig().dataDir);
  expect(await checkpoints.latest(session.id)).toMatchObject({ state: 'ready', checkoutId: saved.repositories[0].checkoutId, messageId: saved.messages[2].id });
  const journal = path.join(getConfig().dataDir, 'turn-checkpoints');
  const summaries = await Promise.all((await readdir(journal)).filter(name => name.endsWith('.summary')).map(async name =>
    JSON.parse(await readFile(path.join(journal, name), 'utf8')).summary as CheckpointSummary));
  const original = summaries.find(summary => summary.messageId === sourceMessageId)!;
  expect(saved.checkoutHandoff!.continuation?.sourceCheckpointId).toBe(original.id);
  expect(original).toMatchObject({ state: 'ready', checkoutId: session.repositories[0].checkoutId });
  expect((await undo(request({ sessionId: session.id, checkpointId: original.id }))).status).toBe(409);
  expect(await readFile(path.join(source, 'source-only.txt'), 'utf8')).toMatch(/requested/i);
}, 15000);

it('keeps an unfinalized source binding through restart and rejects another turn’s finalized checkpoint', async () => {
  const session = await store().createSession({ projectId, provider: 'claude' });
  const checkpoints = getTurnCheckpoints(getConfig().dataDir);
  const finish = vi.spyOn(checkpoints, 'finish').mockRejectedValueOnce(new Error('Interrupted before saving the terminal fingerprint.'));
  try {
    const response = await send(session, 'agent');
    expect(await response.text()).toContain('Calendar handoff requested.');
    const failed = async () => {
      const current = await store().getSession(session.id);
      expect(current.checkoutHandoff).toMatchObject({ state: 'failed', error: expect.stringContaining('source checkpoint') });
      expect(current.repositories).toEqual(session.repositories);
      expect(current.messages.map(message => message.role)).toEqual(['user', 'assistant']);
      return current.checkoutHandoff!;
    };
    const handoff = await vi.waitFor(failed);
    await writeFile(path.join(source, 'after-interruption.txt'), 'Later human edits.');
    async function replay(checkpointId: string) {
      await store().updateWorktreeHandoff(session.id, current => {
        current.checkoutHandoff = { ...handoff, state: 'requested', error: undefined,
          continuation: { ...handoff.continuation!, sourceCheckpointId: checkpointId } };
        return true;
      });
      await resumeWorktreeHandoffs();
      await failed();
    }
    await replay(handoff.continuation!.sourceCheckpointId!);
    expect(finish).toHaveBeenCalledTimes(1); // Startup never captures the human edit as this turn's result.
    const foreign = await checkpoints.capture({ runId: randomUUID(), sessionId: session.id, messageId: randomUUID(),
      checkoutId: session.repositories[0].checkoutId, checkoutPath: source });
    await checkpoints.finish(foreign);
    await replay(foreign);
    expect(finish).toHaveBeenCalledTimes(2);
    expect(await readFile(path.join(source, 'after-interruption.txt'), 'utf8')).toBe('Later human edits.');
  } finally { finish.mockRestore(); }
}, 15000);

it.skipIf(process.platform !== 'linux')('keeps the source checkout when the handoff reply has a cleanup warning', async () => {
  vi.stubEnv('CODEAI_FAKE_CODEX_MODE', 'worktree-handoff-cleanup-failure');
  const session = await store().createSession({ projectId, provider: 'codex' });
  const response = await send(session, 'agent');
  const runId = response.headers.get('X-CodeAI-Run-Id')!;
  const permission = await vi.waitFor(() => {
    const pending = runRegistry.list().active.find(run => run.runId === runId)?.pendingPermissions[0];
    expect(pending?.tool).toBe('Use worktree');
    return pending!;
  });
  expect((await decide(request({ runId, requestId: permission.requestId, decision: 'allow' }))).status).toBe(200);
  expect(await response.text()).toContain('Calendar handoff requested.');
  await vi.waitFor(async () => {
    const saved = await store().getSession(session.id);
    expect(saved.messages).toMatchObject([{ status: 'sent' }, { status: 'cleanup-unconfirmed' }]);
    expect(saved.checkoutHandoff).toMatchObject({ state: 'failed', error: expect.stringContaining('source turn did not complete') });
    expect(saved.repositories).toEqual(session.repositories);
  });
}, 15000);

it.each(['claude', 'codex'] as const)('keeps the worktree tool out of %s Ask and Plan turns', async provider => {
  for (const mode of ['ask', 'plan'] as const) {
    const session = await store().createSession({ projectId, provider });
    const response = await send(session, mode);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('This turn can suggest a worktree.');
    const saved = await store().getSession(session.id);
    expect(saved.checkoutHandoff).toBeUndefined();
    expect(saved.repositories).toEqual(session.repositories);
  }
  await expect(readdir(getConfig().worktreesRoot)).rejects.toMatchObject({ code: 'ENOENT' });
}, 15000);

it.each(['damaged', 'removed'])('refuses Files, Changes, accepted and new turns after an adopted registration is %s', async fault => {
  const session = await store().createSession({ projectId, provider: 'claude' });
  const destination = path.join(source, 'agent-created');
  await execute('git', ['worktree', 'add', '-q', '-b', 'calendar', destination], { cwd: source });
  const registry = getCheckoutRegistry(source);
  const ordinary = (await registry.refresh()).find(item => item.realPath === destination)!;
  const requestId = randomUUID();
  const claimed = await userWorktreeSwitch(session.id, { requestId, sourceCheckoutId: session.repositories[0].checkoutId,
    target: { kind: 'directory', path: destination } }, getConfig());
  const binding = claimed.repositories[0].checkoutId;
  expect(binding).not.toBe(ordinary.id);
  expect((await registry.refresh()).filter(item => item.realPath === destination).map(item => item.id)).toEqual([binding]);

  const messageId = randomUUID();
  const release = runRegistry.acquireCheckoutRead(destination)!;
  let runId: string;
  try {
    const queued = await submitMessage(request({ sessionId: session.id, participantId: session.primaryAgentId,
      messageId, mode: 'agent', text: 'Write the arrival marker.', diagramAttachments: [], queueIfBusy: true }));
    expect(queued.status).toBe(202);
    runId = (await queued.json()).runId;
    expect(runRegistry.list().active.find(run => run.runId === runId)?.state).toBe('queued');
    const journal = path.join(getConfig().dataDir, 'worktrees', requestId + '.json');
    if (fault === 'damaged') await writeFile(journal, '{}'); else await rm(journal);
    await expect(registry.resolveForFileRecheck(binding)).rejects.toThrow(/registered/);
  } finally { release(); }
  await runRegistry.wait(runId);
  const saved = await store().getSession(session.id);
  expect(saved.messages.find(item => item.id === messageId)).toMatchObject({ status: 'failed', delivery: 'not-sent' });
  expect((await registry.refresh()).find(item => item.realPath === destination)).toMatchObject({ id: ordinary.id });
  for (const [view, handler] of [['files', files], ['status', changes]] as const) {
    const response = await handler(new Request(`http://localhost/api/repository/${view}?checkoutId=${binding}`));
    expect(response.ok).toBe(false);
    expect(await response.json()).toMatchObject({ error: expect.stringMatching(/checkout/i) });
  }
  expect((await send(saved, 'agent')).status).toBe(409);
  expect(await getTurnCheckpoints(getConfig().dataDir).latest(session.id)).toBeUndefined();
  await expect(readFile(path.join(destination, 'arrival.json'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('recovers after the binding was saved and before the continuation was accepted', async () => {
  const session = await store().createSession({ projectId, provider: 'claude' });
  const originalAppend = store().appendUserMessage.bind(store());
  const append = vi.spyOn(store(), 'appendUserMessage').mockImplementation(async (...args) => {
    if (args[1].worktreeContinuationOf) throw new Error('injected continuation write failure');
    return originalAppend(...args);
  });
  const response = await send(session, 'agent');
  expect(await response.text()).toContain('Calendar handoff requested.');
  try {
    await vi.waitFor(async () => {
      const current = await store().getSession(session.id);
      expect(current.checkoutHandoff).toMatchObject({ state: 'failed', destinationCheckoutId: current.repositories[0].checkoutId });
      expect(current.messages).toHaveLength(2);
    });
  } finally { append.mockRestore(); }

  // This is the durable state at the crash boundary, before the host received the write failure.
  await store().updateWorktreeHandoff(session.id, current => {
    current.checkoutHandoff!.state = 'bound';
    delete current.checkoutHandoff!.error;
    return true;
  });
  await resumeWorktreeHandoffs();
  await vi.waitFor(async () => {
    const current = await store().getSession(session.id);
    expect(current.messages.at(-1)).toMatchObject({ role: 'assistant', rawMarkdown: 'Wrote the arrival marker.' });
    expect(runRegistry.hasLiveSession(session.id)).toBe(false);
  });
  await resumeWorktreeHandoffs();
  const current = await store().getSession(session.id);
  expect(current.checkoutHandoff?.state).toBe('complete');
  expect(current.messages).toHaveLength(4);
  expect(await readdir(getConfig().worktreesRoot)).toEqual(['calendar']);
});
