import { chmod, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ClaudeProcessRunner } from '@/server/agents/claudeProcessRunner';
import { checkClaude } from '@/server/agents/claudePreflight';
import { getProviderAdapters } from '@/server/agents/providerRegistry';
import { PermissionBroker } from '@/server/runs/permissionBroker';
import { resolveAgentPolicy } from '@/server/agents/agentPolicy';
import { getConfig } from '@/server/config';
import type { AgentContextUsage, AgentMode, AgentProcessEvent, AgentProcessRun } from '@/shared/types';
import { createTurn, updateActivity, finishTurn } from '@/shared/turnActivity';
import { MAINTENANCE_SUSPENSION } from '@/server/runs/turnSuspension';

const binary = path.resolve('test/fixtures/fake-claude.mjs');

interface RunOptions {
  useWorktree?: AgentProcessRun['useWorktree'];
  contextUsage?: AgentContextUsage;
  backgroundTask?: 'title' | 'archive-check' | 'observer';
  action?: 'start' | 'resume';
  timeoutMs?: number;
  signal?: AbortSignal;
  debug?: boolean;
  mode?: AgentMode;
  sessionId?: string;
  prompt?: string;
  permissions?: PermissionBroker;
  onEvent?(event: AgentProcessEvent): void;
  /** The installation default (`CODEAI_CLAUDE_MODEL`). */
  runnerModel?: string;
  model?: string;
  effort?: string;
}

describe.sequential('ClaudeProcessRunner', () => {
  beforeAll(async () => chmod(binary, 0o755));
  afterEach(() => {
    delete process.env.CODEAI_FAKE_MODE;
    delete process.env.CODEAI_FAKE_HELP;
    delete process.env.CODEAI_FAKE_ENV_MARKER;
    delete process.env.ANTHROPIC_BASE_URL;
    delete process.env.ANTHROPIC_AUTH_TOKEN;
  });

  async function run(options: RunOptions = {}) {
    const { action = 'start', timeoutMs = 2_000, signal = new AbortController().signal, debug = false, mode = 'ask' } = options;
    const directory = await mkdtemp(path.join(os.tmpdir(), 'codeai-fake-'));
    const id = options.sessionId || crypto.randomUUID();
    const runner = new ClaudeProcessRunner({ binary, model: options.runnerModel, maxOutputBytes: 100_000, killGraceMs: 50, debug });
    const events: AgentProcessEvent[] = [];
    const result = await runner.run({
      useWorktree: options.useWorktree,
      contextUsage: options.contextUsage,
      backgroundTask: options.backgroundTask,
      runId: crypto.randomUUID(),
      checkout: { id: 'p', name: 'fixture', relativePath: '.', realPath: process.cwd() },
      session: { id, action },
      prompt: options.prompt ?? (action === 'start' ? 'unique first question' : 'short follow-up only'),
      attachmentDirectory: directory,
      policy: { ...resolveAgentPolicy(getConfig(), mode), timeoutMs },
      permissions: options.permissions,
      signal,
      emit(event) { events.push(event); options.onEvent?.(event); },
      model: options.model,
      effort: options.effort,
    });
    return { result, events, sessionId: id, invocation: JSON.parse(await readFile(path.join(directory, 'fake-invocation.json'), 'utf8')) };
  }

  it('registers the worktree MCP server on a writing turn and answers only verified root calls', async () => {
    process.env.CODEAI_FAKE_MODE = 'worktree-tool';
    const useWorktree = vi.fn(async () => 'Eligible worktrees');
    const { invocation } = await run({ action: 'resume', mode: 'agent', useWorktree });
    expect(invocation.servers).toEqual(['codeai_session']);
    expect(invocation.responses[0].result.tools).toMatchObject([{ name: 'use_worktree' }]);
    expect(invocation.responses[1].result.isError).toBe(true);
    expect(invocation.responses[2].result.content).toEqual([{ type: 'text', text: 'Eligible worktrees' }]);
    expect(useWorktree.mock.calls).toEqual([[{ kind: 'list' }]]);
  });

  it('omits the worktree server from read-only turns', async () => {
    expect((await run({ useWorktree: vi.fn() })).invocation.servers).toBeUndefined();
  });

  it('uses latest root input/cache usage, ignores child/replay/synthetic usage, and resolves the root capacity', async () => {
    process.env.CODEAI_FAKE_MODE = 'context-usage';
    const { events } = await run();
    expect(events.filter(event => event.type === 'context-usage').map(event => event.contextUsage)).toEqual([
      { usedTokens: 150_000, model: 'root-model' }, { usedTokens: 40_000, model: 'root-model' },
      { usedTokens: 40_000, model: 'root-model', contextWindow: 200_000 },
    ]);
  });

  it('keeps a resumed root model’s reported capacity while working', async () => {
    process.env.CODEAI_FAKE_MODE = 'context-usage';
    const { events } = await run({ action: 'resume', contextUsage: { usedTokens: 20_000, model: 'root-model', contextWindow: 200_000 } });
    expect(events.find(event => event.type === 'context-usage')?.contextUsage).toEqual({ usedTokens: 150_000, model: 'root-model', contextWindow: 200_000 });
  });

  it.each(['title', 'archive-check', 'observer'] as const)('runs %s requests without tools, persisted sessions, or repository settings', async backgroundTask => {
    const { invocation } = await run({ backgroundTask, model: 'haiku', prompt: backgroundTask === 'archive-check' ? 'data:\n[]'
      : backgroundTask === 'observer' ? 'data:\n{"context":{"rows":[],"total":0},"currentQuestion":"Status"}' : 'Title data' });
    const args: string[] = invocation.args;
    expect(args[args.indexOf('--tools') + 1]).toBe('');
    expect(args).not.toContain('--allowedTools');
    expect(args).toContain('--no-session-persistence');
    expect(args).toContain('--safe-mode');
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('');
    expect(args).toContain('--system-prompt');
    expect(args).not.toContain('--resume');
    expect(args[args.indexOf('--system-prompt') + 1]).toContain(backgroundTask === 'archive-check' ? 'ARCHIVE or KEEP_OPEN' : backgroundTask === 'observer' ? 'workspace Observer' : 'title');
  });

  it('retains tool identities/results and root final identity without private provider fields', async () => {
    process.env.CODEAI_FAKE_MODE = 'chronological';
    const { events, result } = await run();
    const history = events.flatMap(event => event.type === 'history' && event.activity ? [event.activity] : []);
    const tools = history.filter(entry => entry.kind === 'tool');
    expect(tools.some(entry => entry.status === 'succeeded' && entry.output === 'read output')).toBe(true);
    expect(tools.some(entry => entry.status === 'failed' && entry.output === 'failed output')).toBe(true);
    expect(new Set(tools.map(entry => entry.key)).size).toBe(2);
    const text = history.filter(entry => entry.kind === 'assistant');
    expect(text.find(entry => entry.key === result.finalBlockId)).toMatchObject({ text: 'Same answer.', complete: true });
    expect(text.filter(entry => entry.text === 'Same answer.')).toHaveLength(2);
    expect(text.find(entry => entry.text === 'Child reply.')?.actor?.parentToolId).toBe('delegation');
    expect(JSON.stringify(history)).not.toContain('SECRET-HEADER');
    expect(JSON.stringify(history)).not.toContain('\\u001b');
  });

  it('reports whole response boundaries without treating text blocks or child messages as responses', async () => {
    process.env.CODEAI_FAKE_MODE = 'chronological-block-snapshots';
    const { events } = await run();
    expect(events.filter(event => event.type === 'response-boundary')).toEqual([
      { type: 'response-boundary', responseFinal: false }, { type: 'response-boundary', responseFinal: true },
    ]);
    const first = events.findIndex(event => event.type === 'response-boundary');
    expect(events.slice(0, first).some(event => event.type === 'history' && event.activity?.kind === 'tool')).toBe(true);
  });

  it.skipIf(process.platform !== 'linux')('confirms workers stop for maintenance without running a launcher replacement handler', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'codeai-maintenance-worker-'));
    const pidFile = path.join(directory, 'worker');
    process.env.CODEAI_FAKE_MODE = 'maintenance-worker';
    process.env.CODEAI_FAKE_WORKER_FILE = pidFile;
    const controller = new AbortController();
    try {
      await expect(run({ signal: controller.signal, onEvent(event) {
        if (event.type === 'response-boundary') controller.abort(MAINTENANCE_SUSPENSION);
      } })).rejects.toMatchObject({ code: 'cancelled' });
      const pid = Number(await readFile(pidFile, 'utf8'));
      const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '');
      expect(!stat || ['Z', 'X'].includes(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0])).toBe(true);
      expect(await readFile(`${pidFile}.replacement`, 'utf8').catch(() => '')).toBe('');
    } finally {
      for (const file of [pidFile, `${pidFile}.replacement`]) {
        const pid = Number(await readFile(file, 'utf8').catch(() => ''));
        if (pid) try { process.kill(pid, 'SIGKILL'); } catch { /* Already stopped. */ }
      }
      delete process.env.CODEAI_FAKE_WORKER_FILE;
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each(['chronological-stream', 'chronological-stream-null-snapshot'])('reconciles %s boundaries and multiple final blocks without exposing tool JSON or image bytes', async mode => {
    process.env.CODEAI_FAKE_MODE = mode;
    const { events, result } = await run();
    const history = events.flatMap(event => event.type === 'history' && event.activity ? [event.activity] : []);
    const turn = history.reduce((record, activity) => updateActivity(record, 0, activity), createTurn('run', 'message', 'claude', new Date().toISOString()));
    expect(turn.entries.filter(entry => entry.kind === 'assistant').map(entry => entry.text)).toEqual(['Before tool.', 'First final.', 'Second final.']);
    expect(turn.entries.filter(entry => entry.kind === 'tool')).toHaveLength(1);
    expect(turn.entries.find(entry => entry.kind === 'tool')).toMatchObject({ tool: 'Bash', status: 'succeeded', output: 'Done\n[Image result omitted]' });
    expect(result.finalBlockIds).toHaveLength(2);
    expect(result.finalBlockIds).not.toContain(history[0].key);
    expect(JSON.stringify(history)).not.toContain('PRIVATE-BINARY');
  });

  it.each(['chronological-block-snapshots', 'chronological-block-snapshots-null-stop', 'chronological-block-snapshots-after-stop', 'chronological-block-snapshots-replayed', 'chronological-block-snapshots-mixed'])('keeps per-block %s on their original stream identities', async mode => {
    process.env.CODEAI_FAKE_MODE = mode;
    const { events, result } = await run();
    const history = events.flatMap(event => event.type === 'history' && event.activity ? [event.activity] : []);
    const turn = history.reduce((record, activity) => updateActivity(record, 1, activity), createTurn('run', 'message', 'claude', new Date().toISOString()));
    const text = turn.entries.filter(entry => entry.kind === 'assistant');
    expect(text.map(entry => entry.text)).toEqual(['Same answer.', 'Child reply.', 'Same answer.', 'Second final.']);
    expect(text.every(entry => !entry.id.includes('anonymous-'))).toBe(true);
    expect(text[1].actor?.parentToolId).toBe('delegation');
    const completed = finishTurn(turn, 'completed', { attempt: 1, keys: result.finalBlockIds, messageId: 'answer' });
    expect(completed.entries.filter(entry => entry.kind === 'assistant' && entry.canonicalMessageId)).toHaveLength(2);
    expect(completed.entries.filter(entry => entry.kind === 'assistant').slice(0, 2).every(entry => !entry.canonicalMessageId)).toBe(true);
    expect(result.finalText).toBe('Same answer.Second final.');
    expect(turn.entries.filter(entry => entry.kind === 'tool')).toMatchObject([{ tool: 'Read', status: 'succeeded', output: 'Read complete.' }]);
    expect(events.filter(event => event.type === 'turn-started')).toHaveLength(2);
    expect(JSON.stringify(history)).not.toContain('PRIVATE-THINKING');
  });

  it.each(['result-without-final-identity', 'result-without-final-identity-after-stream'])('does not relabel commentary as a canonical result for %s', async mode => {
    process.env.CODEAI_FAKE_MODE = mode;
    const { events, result } = await run();
    expect(events.some(event => event.type === 'history' && event.activity?.kind === 'assistant' && event.activity.text === result.finalText)).toBe(true);
    expect(result.finalBlockId).toBeUndefined();
    expect(result.finalBlockIds).toBeUndefined();
  });

  it('provides complete proposed edit review independently of its summary', async () => {
    const permissions = new PermissionBroker(0);
    let request: AgentProcessEvent | undefined;
    await run({ mode: 'agent', permissions, onEvent(event) {
      if (event.type === 'permission-request' && event.requestId) {
        request = event;
        queueMicrotask(() => permissions.decide(event.requestId!, 'allow'));
      }
    } });
    expect(request?.review).toMatchObject({ completeness: 'complete' });
    expect(request?.review?.text).toContain('old_string');
    expect(request?.review?.text).toContain('new_string');
    expect(request?.detail).toBe('README.md');
  });

  it('uses a session id first and resume later without transcript replay', async () => {
    const first = await run({ action: 'start' });
    expect(first.invocation.args).toContain('--session-id');
    const second = await run({ action: 'resume' });
    expect(second.invocation.args).toContain('--resume');
    expect(second.invocation.prompt).toBe('short follow-up only');
    expect(second.result.finalText).toContain('prior turn');
    expect(second.invocation.args).toContain('Read,Glob,Grep,Bash');
    expect(second.invocation.args).not.toContain('--dangerously-skip-permissions');
  });

  it('counts main provider turns once across streaming starts and repeated blocks, excluding subagent output', async () => {
    process.env.CODEAI_FAKE_MODE = 'turn-counting';
    const completed = await run();
    expect(completed.events.filter((event) => event.type === 'turn-started')).toHaveLength(2);
  });

  it('never runs or advertises Auto for Claude, and Docker advertises it for nobody', async () => {
    // The route refuses first; if an Auto policy still arrived, the CLI must not start as if it were Agent's.
    const directory = await mkdtemp(path.join(os.tmpdir(), 'codeai-fake-'));
    const runner = new ClaudeProcessRunner({ binary, maxOutputBytes: 100_000, killGraceMs: 50 });
    await expect(runner.run({
      runId: crypto.randomUUID(),
      checkout: { id: 'p', name: 'fixture', relativePath: '.', realPath: process.cwd() },
      session: { id: crypto.randomUUID(), action: 'start' },
      prompt: 'unique first question', attachmentDirectory: directory,
      policy: resolveAgentPolicy(getConfig(), 'auto'),
      signal: new AbortController().signal, emit() {},
    })).rejects.toMatchObject({ code: 'unsupported-flags', delivery: 'not-sent', retryable: false });
    await expect(readFile(path.join(directory, 'fake-invocation.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

    const config = { ...getConfig(), claudeBin: binary, codexAgentEnabled: true };
    expect((await getProviderAdapters(config).claude.checkHealth()).supportedModes).toEqual(['ask', 'plan', 'agent']);
    expect(getProviderAdapters(config).claude.supportedModes).toEqual(['ask', 'plan', 'agent']);
    expect(getProviderAdapters(config).codex.supportedModes).toEqual(['ask', 'plan', 'agent', 'auto']);
    expect(getProviderAdapters({ ...config, codexAgentEnabled: false }).codex.supportedModes).toEqual(['ask', 'plan']);
    const docker = getProviderAdapters(config, 'docker', { sessionId: crypto.randomUUID(), participantId: 'agent-1' });
    expect([docker.claude.supportedModes, docker.codex.supportedModes]).toEqual([['ask', 'plan', 'agent'], ['ask', 'plan', 'agent']]);
  });

  it('passes the fixed git allowlist and no interactive flags in read-only modes', async () => {
    for (const mode of ['ask', 'plan'] as const) {
      const { invocation } = await run({ mode });
      const allowed = invocation.args[invocation.args.indexOf('--allowedTools') + 1] as string;
      expect(allowed.split(',')).toContain('Bash(git log:*)');
      expect(allowed).not.toContain('git push');
      expect(invocation.args[invocation.args.indexOf('--permission-mode') + 1]).toBe('default');
      expect(invocation.args[invocation.args.indexOf('--setting-sources') + 1]).toBe('user');
      expect(invocation.args).not.toContain('--input-format');
      expect(invocation.args).not.toContain('--permission-prompt-tool');
    }
  });

  it('keeps Default arguments unchanged and passes a chosen model and effort', async () => {
    const plain = (await run()).invocation.args as string[];
    expect(plain).not.toContain('--model');
    expect(plain).not.toContain('--effort');
    const configured = (await run({ runnerModel: 'configured-model' })).invocation.args as string[];
    // Each run has its own provider session id and attachment directory; every other value is fixed.
    const perRun = (list: string[]) => list.map((value, index) => ['--session-id', '--add-dir'].includes(list[index - 1]) ? '<per-run>' : value);
    expect(perRun(configured)).toEqual([...perRun(plain), '--model', 'configured-model']);

    const chosen = (await run({ runnerModel: 'configured-model', model: 'sonnet', effort: 'low' })).invocation.args as string[];
    expect(chosen.slice(-4)).toEqual(['--model', 'sonnet', '--effort', 'low']);
    expect(chosen.filter((value) => value === '--model')).toHaveLength(1);

    const effortOnly = (await run({ effort: 'high' })).invocation.args as string[];
    expect(effortOnly).not.toContain('--model');
    expect(effortOnly.slice(-2)).toEqual(['--effort', 'high']);
    const effortWithInstallationModel = (await run({ runnerModel: 'configured-model', effort: 'max' })).invocation.args as string[];
    expect(effortWithInstallationModel.slice(-4)).toEqual(['--model', 'configured-model', '--effort', 'max']);
  });

  it('passes the parent environment through untouched so the user’s own auth applies', async () => {
    // Whatever the user's terminal Claude Code uses — subscription login, a custom endpoint, a key —
    // must reach the child unchanged, and CodeAI must add nothing of its own.
    process.env.CODEAI_FAKE_ENV_MARKER = 'inherited';
    process.env.ANTHROPIC_BASE_URL = 'https://example.invalid/anthropic';
    process.env.ANTHROPIC_AUTH_TOKEN = 'user-supplied-token';
    const { invocation } = await run();
    expect(invocation.inheritedEnv).toEqual({
      marker: 'inherited',
      baseUrl: 'https://example.invalid/anthropic',
      authToken: 'user-supplied-token',
    });
    expect(invocation.args.join(' ')).not.toContain('ANTHROPIC');
  });

  it('surfaces an auto-denied command as visible activity and still completes the turn', async () => {
    process.env.CODEAI_FAKE_MODE = 'denied';
    const { events, result } = await run({ mode: 'ask' });
    expect(events).toContainEqual({ type: 'activity', tool: 'Bash', detail: 'rm -rf build', denied: true });
    expect(result.finalText).toContain('outside the allowed read-only set');
  });

  it('emits sanitized per-tool activity without absolute paths', async () => {
    const { events } = await run({ action: 'start' });
    const activity = events.filter((event) => event.type === 'activity');
    expect(activity).toEqual([
      { type: 'activity', tool: 'Read', detail: 'README.md' },
      { type: 'activity', tool: 'Grep', detail: 'architecture in src' },
      { type: 'activity', tool: 'Read', detail: 'attached context: git-status.txt' },
      { type: 'activity', tool: 'Read' },
    ]);
    expect(JSON.stringify(activity)).not.toContain(process.cwd());
    expect(events.filter((event) => event.type === 'phase').map((event) => event.phase)).toEqual(['thinking', 'responding']);
  });

  it('prints compact debug lines only when enabled', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await run({ action: 'start' });
      expect(spy).not.toHaveBeenCalled();
      await run({ action: 'start', debug: true });
      const lines = spy.mock.calls.map((call) => String(call[0]));
      expect(lines[0]).toMatch(/^\[agent [0-9a-f]{8}\] \+\d+\.\ds spawn fake-claude\.mjs .*--session-id/);
      expect(lines.some((line) => line.includes('recv system/init'))).toBe(true);
      expect(lines.some((line) => line.includes('recv tool_use Read (README.md)'))).toBe(true);
      expect(lines.some((line) => line.includes('recv first text delta'))).toBe(true);
      expect(lines.some((line) => line.includes('recv result/success'))).toBe(true);
      expect(lines.some((line) => /exit code=0 \(stdout \d+B, 1 text deltas \d+B\)/.test(line))).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it('classifies malformed, non-zero, missing-session, timeout, and cancellation', async () => {
    process.env.CODEAI_FAKE_MODE = 'malformed';
    await expect(run()).rejects.toMatchObject({ code: 'malformed-stream' });
    process.env.CODEAI_FAKE_MODE = 'nonzero';
    await expect(run()).rejects.toMatchObject({ code: 'process-failed' });
    process.env.CODEAI_FAKE_MODE = 'missing-session';
    await expect(run({ action: 'resume' })).rejects.toMatchObject({ code: 'missing-session' });
    process.env.CODEAI_FAKE_MODE = 'timeout';
    await expect(run({ action: 'start', timeoutMs: 40 })).rejects.toMatchObject({ code: 'timeout' });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);
    await expect(run({ action: 'start', signal: controller.signal })).rejects.toMatchObject({ code: 'cancelled' });
  });

  it.each(['ask', 'plan', 'agent'] as const)('completes %s with no execution timeout', async (mode) => {
    await expect(run({ mode, timeoutMs: 0 })).resolves.toMatchObject({ result: { sessionId: expect.any(String) } });
  });

  it.each(['ask', 'agent'] as const)('still cancels a stalled %s turn with no execution timeout', async (mode) => {
    process.env.CODEAI_FAKE_MODE = 'timeout';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 100);
    try { await expect(run({ mode, timeoutMs: 0, signal: controller.signal })).rejects.toMatchObject({ code: 'cancelled' }); }
    finally { clearTimeout(timer); }
  });

  it('bounds each stream event, not the whole stream, so a long tool-heavy turn completes', async () => {
    // The fake emits 600 KB of tool results against a 100 KB answer limit.
    process.env.CODEAI_FAKE_MODE = 'long-run';
    await expect(run()).resolves.toMatchObject({ result: { finalText: 'Long run complete.' } });
    // Reading the largest image the composer accepts produces one event of about 2 MiB.
    process.env.CODEAI_FAKE_MODE = 'image-read';
    const imageRead = await run();
    expect(imageRead.result.finalText).toBe('Image read.');
    expect(imageRead.events).toContainEqual({ type: 'history', activity: expect.objectContaining({
      kind: 'tool', tool: 'Read', status: 'succeeded', output: '[Image result omitted]',
    }) });
    // An unfinished event stops the run while it streams, not later at the time limit.
    process.env.CODEAI_FAKE_MODE = 'unterminated';
    const started = Date.now();
    await expect(run({ timeoutMs: 3_000 })).rejects.toMatchObject({ code: 'oversized-output', message: 'Claude emitted an oversized stream event.' });
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('explains an exhausted turn budget instead of reporting a generic failure', async () => {
    process.env.CODEAI_FAKE_MODE = 'max-turns';
    // Naming the setting and the fact that the session survives is the whole point of the message.
    await expect(run({ mode: 'ask' })).rejects.toMatchObject({
      code: 'max-turns',
      message: expect.stringContaining('CODEAI_AGENT_MAX_TURNS'),
      delivery: 'possibly-sent',
    });
    await expect(run({ mode: 'agent' })).rejects.toMatchObject({
      code: 'max-turns',
      message: expect.stringContaining('CODEAI_BUILD_MAX_TURNS'),
    });
    const failure = await run({ mode: 'agent' }).catch((error: Error) => error);
    expect(failure).toMatchObject({ message: expect.stringContaining('send "continue"') });
  });

  it('reports per-mode flag support with an actionable message', async () => {
    await expect(checkClaude(binary)).resolves.toEqual({ binaryReady: true, flagsReady: true, unsupportedModes: [], effortSupported: true });

    process.env.CODEAI_FAKE_HELP = 'no-effort';
    await expect(checkClaude(binary)).resolves.toEqual({ binaryReady: true, flagsReady: true, unsupportedModes: [], effortSupported: false });

    process.env.CODEAI_FAKE_HELP = 'no-input-format';
    const partial = await checkClaude(binary);
    expect(partial).toMatchObject({ binaryReady: true, flagsReady: false, unsupportedModes: ['agent'] });
    expect(partial.message).toContain('agent needs --input-format');
    expect(partial.message).toContain('claude update');

    process.env.CODEAI_FAKE_HELP = 'legacy';
    const outdated = await checkClaude(binary);
    expect(outdated.unsupportedModes).toEqual(['ask', 'plan', 'agent']);
    expect(outdated.message).toContain('--allowedTools');

    const missing = await checkClaude(path.resolve('test/fixtures/not-a-real-binary'));
    expect(missing).toMatchObject({ binaryReady: false, flagsReady: false, effortSupported: false });
  });

  it('offers the family aliases and their efforts only when the CLI documents --effort', async () => {
    const health = () => getProviderAdapters({ ...getConfig(), claudeBin: binary }).claude.checkHealth();
    const efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
    await expect(health()).resolves.toEqual({
      available: true, authenticated: 'unknown', supportedModes: ['ask', 'plan', 'agent'],
      models: [
        { id: 'fable', label: 'Fable', efforts },
        { id: 'opus', label: 'Opus', efforts },
        { id: 'sonnet', label: 'Sonnet', efforts },
        { id: 'haiku', label: 'Haiku', efforts: [] },
      ],
      efforts,
    });
    // Default runs the installation model, and Haiku takes no effort.
    const haikuDefault = await getProviderAdapters({ ...getConfig(), claudeBin: binary, claudeModel: 'claude-haiku-4-5' }).claude.checkHealth();
    expect(haikuDefault.efforts).toEqual([]);
    expect(haikuDefault.models?.find((model) => model.id === 'opus')?.efforts).toEqual(efforts);

    process.env.CODEAI_FAKE_HELP = 'no-effort';
    const withoutEffort = await health();
    expect(withoutEffort.supportedModes).toEqual(['ask', 'plan', 'agent']);
    expect(withoutEffort.models?.map((model) => model.id)).toEqual(['fable', 'opus', 'sonnet', 'haiku']);
    expect(withoutEffort.models?.every((model) => model.efforts.length === 0)).toBe(true);
    expect(withoutEffort.efforts).toEqual([]);
  });

  describe.sequential('agent mode', () => {
    /** Answers each permission request as it arrives, after an optional delay. */
    function autoDecide(broker: PermissionBroker, decision: 'allow' | 'deny', delayMs = 0) {
      return (event: AgentProcessEvent) => {
        if (event.type !== 'permission-request' || !event.requestId) return;
        const requestId = event.requestId;
        setTimeout(() => broker.decide(requestId, decision), delayMs);
      };
    }

    it('spawns with the default toolset, default permissions, and streaming input', async () => {
      const permissions = new PermissionBroker(5_000);
      const { invocation } = await run({ mode: 'agent', permissions, onEvent: autoDecide(permissions, 'allow') });
      expect(invocation.args).not.toContain('--tools');
      expect(invocation.args[invocation.args.indexOf('--permission-mode') + 1]).toBe('default');
      expect(invocation.args).toContain('--input-format');
      expect(invocation.args[invocation.args.indexOf('--input-format') + 1]).toBe('stream-json');
      expect(invocation.args[invocation.args.indexOf('--permission-prompt-tool') + 1]).toBe('stdio');
      expect(invocation.args).toContain('--safe-mode');
      // The prompt travels as a stream-json user message and arrives intact.
      expect(invocation.prompt).toBe('unique first question');
    });

    it('lets an allowed edit proceed and a denied edit continue the turn', async () => {
      const allowBroker = new PermissionBroker(5_000);
      const allowed = await run({ mode: 'agent', permissions: allowBroker, onEvent: autoDecide(allowBroker, 'allow') });
      expect(allowed.events.filter((event) => event.type === 'permission-request')).toMatchObject([
        { type: 'permission-request', requestId: expect.any(String), tool: 'Edit', detail: 'README.md' },
      ]);
      expect(allowed.events.filter((event) => event.type === 'permission-resolved').map((event) => event.decision)).toEqual(['allow']);
      expect(allowed.invocation.decision.behavior).toBe('allow');
      expect(allowed.result.finalText).toContain('Edit approved');

      const denyBroker = new PermissionBroker(5_000);
      const denied = await run({ mode: 'agent', permissions: denyBroker, onEvent: autoDecide(denyBroker, 'deny') });
      expect(denied.events.filter((event) => event.type === 'permission-resolved').map((event) => event.decision)).toEqual(['deny']);
      expect(denied.invocation.decision.behavior).toBe('deny');
      expect(denied.invocation.decision.message).toContain('denied this action');
      expect(denied.result.finalText).toContain('Edit denied');
    });

    it('auto-denies an unanswered request once the approval timeout expires', async () => {
      const permissions = new PermissionBroker(80);
      const { events, invocation, result } = await run({ mode: 'agent', permissions });
      expect(events.filter((event) => event.type === 'permission-resolved').map((event) => event.decision)).toEqual(['timeout']);
      expect(invocation.decision.behavior).toBe('deny');
      expect(invocation.decision.message).toContain('expired');
      expect(result.finalText).toContain('Edit denied');
    });

    it('pauses the run-timeout clock while a request is pending', async () => {
      const permissions = new PermissionBroker(0);
      // The decision alone outlasts the run budget; only a paused clock lets the turn finish.
      const { result } = await run({
        mode: 'agent',
        timeoutMs: 900,
        permissions,
        onEvent: autoDecide(permissions, 'allow', 1_400),
      });
      expect(result.finalText).toContain('Edit approved');
    });

    it('resolves pending requests as cancelled before terminating the child', async () => {
      const permissions = new PermissionBroker(0);
      const controller = new AbortController();
      const events: AgentProcessEvent[] = [];
      await expect(run({
        mode: 'agent',
        permissions,
        signal: controller.signal,
        onEvent: (event) => {
          events.push(event);
          if (event.type === 'permission-request') controller.abort();
        },
      })).rejects.toMatchObject({ code: 'cancelled' });
      expect(events.filter((event) => event.type === 'permission-resolved').map((event) => event.decision)).toEqual(['cancelled']);
      expect(permissions.pendingCount).toBe(0);
    });

    it('resumes the same session when a plan hands off to agent mode', async () => {
      const sessionId = crypto.randomUUID();
      const planned = await run({ mode: 'plan', sessionId, prompt: 'Mode: PLAN\n\n[User message]\nplan a refactor' });
      expect(planned.invocation.args).toContain('--session-id');
      expect(planned.invocation.args).toContain(sessionId);
      expect(planned.result.finalText).toContain('cartograph:plan:start');

      const permissions = new PermissionBroker(5_000);
      const executed = await run({
        mode: 'agent',
        action: 'resume',
        sessionId,
        permissions,
        onEvent: autoDecide(permissions, 'allow'),
      });
      expect(executed.invocation.args).toContain('--resume');
      expect(executed.invocation.args[executed.invocation.args.indexOf('--resume') + 1]).toBe(sessionId);
      expect(executed.invocation.args[executed.invocation.args.indexOf('--permission-mode') + 1]).toBe('default');
      expect(executed.invocation.args).not.toContain('--tools');
    });
  });
});
