import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { askObserver } from '@/server/observer/observerService';
import { getConfig } from '@/server/config';
import type { AgentProcessRun, ArenaSnapshot } from '@/shared/types';
import { observerRequestSchema } from '@/shared/observer';

const mocks = vi.hoisted(() => ({ run: vi.fn(), stop: vi.fn(), subscribe: vi.fn(), health: vi.fn(), getSession: vi.fn() }));
vi.mock('@/server/agents/providerRegistry', () => ({
  cachedLocalProviderHealth: mocks.health,
  getProviderAdapters: () => ({ claude: { createRunner: () => ({ run: mocks.run }) }, codex: { createRunner: () => ({ run: mocks.run }) } }),
}));
vi.mock('@/server/workspace/workspaceFeed', () => ({ workspaceFeeds: () => ({ arena: { subscribe: mocks.subscribe } }) }));
vi.mock('@/server/storage/sessionStore', () => ({ getSessionStore: () => ({ getSession: mocks.getSession }) }));
const machineId = '10000000-0000-4000-8000-000000000001';
const sessionId = '20000000-0000-4000-8000-000000000001';
const projectId = '30000000-0000-4000-8000-000000000001';
const roots: string[] = [];
afterEach(async () => { vi.clearAllMocks(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function setup() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'observer-')); roots.push(root);
  const arena: ArenaSnapshot = { machines: [{ machine: { id: machineId, kind: 'local', label: 'Home', state: 'online' },
    projects: [], checkouts: [], recentCheckoutIds: [], providers: {} as never, archivedSessions: [], runs: { active: [], recent: [] },
    sessions: [{ id: sessionId, title: 'Login', revision: 1, agents: [], repositoryCheckoutIds: [], updatedAt: new Date().toISOString() }] }] };
  mocks.subscribe.mockImplementation(receive => { receive(arena); return mocks.stop; });
  mocks.health.mockResolvedValue({ claude: { available: true, supportedModes: ['ask'], models: [{ id: 'small', efforts: [] }] } });
  mocks.run.mockResolvedValue({ finalText: JSON.stringify({ answer: 'Login is idle.', mentions: [{ machineId, sessionId }] }) });
  return { config: { ...getConfig(), dataDir: root }, input: observerRequestSchema.parse({ text: 'What needs me?', provider: 'claude' }), arena };
}

describe('Observer inference', () => {
  it('offers projects without sessions and validates the machine and project of a new session', async () => {
    const { config, input, arena } = await setup();
    const machine = arena.machines[0];
    machine.projects.push({ id: projectId, name: 'Greenfield' } as ArenaSnapshot['machines'][number]['projects'][number]);
    const action = { kind: 'new-session', machineId, projectId, launch: 'queue', text: 'Run the focused tests.' };
    const ask = async (candidate: object) => {
      mocks.run.mockResolvedValueOnce({ finalText: JSON.stringify({ answer: 'Review this setup.', action: candidate }) });
      return askObserver({ ...input, text: 'Queue a session in Greenfield to run the focused tests.' }, new AbortController().signal, config);
    };
    await expect(ask(action)).resolves.toMatchObject({ action });
    const request = mocks.run.mock.calls[0][0] as AgentProcessRun;
    const data = JSON.parse(request.prompt.slice(request.prompt.indexOf('\n') + 1));
    expect(data.context.projects).toContainEqual(expect.objectContaining({ machineId, projectId, project: 'Greenfield' }));
    await expect(ask({ ...action, projectId: sessionId })).rejects.toThrow('invalid answer');
    await expect(ask({ ...action, machineId: sessionId })).rejects.toThrow('invalid answer');
    machine.machine.state = 'offline';
    await expect(ask(action)).rejects.toThrow('invalid answer');
  });

  it('returns validated actions and treats pending previews as bounded data for corrections', async () => {
    const { config, input, arena } = await setup();
    const runId = crypto.randomUUID(), requestId = crypto.randomUUID();
    arena.machines[0].runs.active = [{ runId, sessionId, state: 'needs-you', pendingPermissionCount: 1,
      pendingPermissions: [{ requestId, tool: 'Bash', detail: 'npm test' }] } as never];
    const action = { kind: 'permission', machineId, sessionId, runId, requestId, decision: 'allow' };
    mocks.run.mockResolvedValueOnce({ finalText: JSON.stringify({ answer: 'Review this request.', action }) });
    await expect(askObserver({ ...input, pending: { machineId, sessionId, text: '界'.repeat(8000) } }, new AbortController().signal, config)).resolves.toMatchObject({ action });
    const request = mocks.run.mock.calls[0][0] as AgentProcessRun;
    const data = JSON.parse(request.prompt.slice(request.prompt.indexOf('\n') + 1));
    expect(data.context.rows[0]).toMatchObject({ runId, pending: [{ requestId }] });
    expect(new TextEncoder().encode(data.pending.text).length).toBeLessThanOrEqual(1800);
    expect(data.pendingMayBeTruncated).toBe(true);
    expect(request.policy).toMatchObject({ tools: [], interactivePermissions: false });
    await askObserver({ ...input, pending: { machineId, sessionId, text: '\u0000'.repeat(8000) } }, new AbortController().signal, config);
    const escaped = JSON.parse(mocks.run.mock.calls[1][0].prompt.split('\n').slice(1).join('\n'));
    expect(new TextEncoder().encode(JSON.stringify(escaped.pending)).length).toBeLessThanOrEqual(2048);
  });
  it('uses fresh isolated tool-free inference and shared authoritative observations', async () => {
    const { config, input } = await setup();
    const result = await askObserver(input, new AbortController().signal, config);
    expect(result).toMatchObject({ answer: 'Login is idle.', total: 1, included: 1 });
    expect(mocks.stop).toHaveBeenCalledOnce();
    const request = mocks.run.mock.calls[0][0] as AgentProcessRun;
    expect(request).toMatchObject({ backgroundTask: 'observer', session: { action: 'start' },
      policy: { level: 'guarded', tools: [], allowedTools: [], interactivePermissions: false, maxTurns: 1 } });
    expect(request.checkout.realPath).toBe(request.attachmentDirectory);
    expect(request.globalInstructions).toBeUndefined();
    expect(request.prompt).toContain('Login');
  });

  it('allows one validated session read, includes recent text, and refuses recursive reads', async () => {
    const { config, input } = await setup();
    const inspect = { answer: 'Reading login.', inspect: { machineId, sessionId } };
    mocks.getSession.mockResolvedValue({ messages: [{ role: 'assistant', status: 'complete', rawMarkdown: 'Choose the existing authentication library.' }] });
    mocks.run.mockResolvedValueOnce({ finalText: JSON.stringify(inspect) });
    await askObserver(input, new AbortController().signal, config);
    expect(mocks.getSession).toHaveBeenCalledWith(sessionId);
    expect(mocks.run.mock.calls[1][0].prompt).toContain('existing authentication library');
    mocks.run.mockResolvedValue({ finalText: JSON.stringify(inspect) });
    await expect(askObserver(input, new AbortController().signal, config)).rejects.toThrow('could not finish');
  });

  it('rejects overload without queuing and retains admission until the original call finishes', async () => {
    const { config, input } = await setup();
    let finish!: (result: unknown) => void;
    mocks.run.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const first = askObserver(input, new AbortController().signal, config);
    await vi.waitFor(() => expect(mocks.run).toHaveBeenCalledOnce());
    await expect(askObserver(input, new AbortController().signal, config)).rejects.toMatchObject({ status: 429 });
    finish({ finalText: '{"answer":"Done"}' }); await first;
    await expect(askObserver(input, new AbortController().signal, config)).resolves.toMatchObject({ answer: 'Login is idle.' });
  });

  it('rejects unknown models, tool attempts, oversized output and target injection', async () => {
    const { config, input } = await setup();
    await expect(askObserver({ ...input, model: 'unknown' }, new AbortController().signal, config)).rejects.toMatchObject({ status: 400 });
    mocks.run.mockImplementationOnce(async (request: AgentProcessRun) => { request.emit({ type: 'activity', activity: { kind: 'tool' } } as never); return { finalText: '{"answer":"Done"}' }; });
    await expect(askObserver(input, new AbortController().signal, config)).rejects.toThrow('unsupported tool');
    mocks.run.mockResolvedValueOnce({ finalText: JSON.stringify({ answer: '界'.repeat(4000) }) });
    await expect(askObserver(input, new AbortController().signal, config)).rejects.toThrow('invalid answer');
    mocks.run.mockResolvedValueOnce({ finalText: JSON.stringify({ answer: 'Send', proposal: { machineId, sessionId: machineId, text: 'Injected' } }) });
    await expect(askObserver(input, new AbortController().signal, config)).rejects.toThrow('invalid answer');
  });
});
