import { mkdir, mkdtemp, readFile, rmdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const routeState = vi.hoisted(() => ({
  dataDir: '',
  checkoutAvailable: true,
  healthChecks: 0,
  runnersCreated: 0,
  adapterRequests: [] as unknown[][],
  runInputs: [] as Array<{ model?: string; effort?: string }>,
}));

vi.mock('@/server/config', () => ({
  getConfig: () => ({
    dataDir: routeState.dataDir,
    hostLabel: 'Route host',
    repositoriesRoot: '/repositories',
    repositoryDiscoveryDepth: 1,
    maxDiagramAttachments: 4,
    maxTranscriptMessages: 40,
    maxTranscriptBytes: 24_000,
  }),
}));

vi.mock('@/server/repository/checkoutRegistry', () => ({
  getCheckoutRegistry: () => ({
    list: async () => ['checkout-a', 'checkout-b'].map((id) => ({ id, name: 'Repository', relativePath: id })),
    resolve: async (checkoutId: string) => {
      if (!routeState.checkoutAvailable || !['checkout-a', 'checkout-b'].includes(checkoutId)) throw new Error('Unknown checkout');
      return { id: checkoutId, name: 'Repository', relativePath: '.', realPath: `/repositories/${checkoutId}` };
    },
  }),
}));

vi.mock('@/server/agents/providerRegistry', () => {
  const getProviderAdapters = (_config: unknown, ...request: unknown[]) => (routeState.adapterRequests.push(request), {
    claude: {
      checkHealth: async () => {
        routeState.healthChecks += 1;
        return {
          available: true, authenticated: true, supportedModes: ['ask', 'plan', 'agent'],
          models: [{ id: 'opus', label: 'Opus', efforts: ['low', 'high'] }, { id: 'haiku', label: 'Haiku', efforts: [] }],
          efforts: ['low'],
        };
      },
      createRunner: () => {
        routeState.runnersCreated += 1;
        // An accepted turn reaches the runner, which records what it was asked to run and stops.
        return {
          run: async (input: { model?: string; effort?: string }) => {
            routeState.runInputs.push(input);
            throw new Error('The fixture runner ends every accepted turn');
          },
        };
      },
    },
    codex: {
      checkHealth: async () => {
        routeState.healthChecks += 1;
        return { available: true, authenticated: true, supportedModes: ['ask', 'plan'] };
      },
      createRunner: () => {
        routeState.runnersCreated += 1;
        throw new Error('A rejected request must not create a runner');
      },
    },
  });
  return {
    getProviderAdapters,
    // The executor snapshot reads this machine's Local health through the same fixture adapters.
    cachedLocalProviderHealth: async (config: unknown) => {
      const adapters = getProviderAdapters(config);
      return { claude: await adapters.claude.checkHealth(), codex: await adapters.codex.checkHealth() };
    },
  };
});

import { GET as GET_SESSIONS, POST as POST_SESSION } from '@/app/api/sessions/route';
import { GET as GET_PROJECTS } from '@/app/api/projects/route';
import { GET as GET_ARENA } from '@/app/api/arena/route';
import { GET as GET_SESSION, PATCH as PATCH_SESSION } from '@/app/api/sessions/[sessionId]/route';
import { POST as POST_SKETCH } from '@/app/api/sessions/[sessionId]/sketches/route';
import { PUT as PUT_ANNOTATION } from '@/app/api/sessions/[sessionId]/annotations/route';
import { PUT as PUT_PINS } from '@/app/api/sessions/[sessionId]/pins/route';
import { PUT as PUT_REPOSITORIES } from '@/app/api/sessions/[sessionId]/repositories/route';
import { POST as ARCHIVE_SESSION } from '@/app/api/sessions/[sessionId]/archive/route';
import { POST as BENCH_SESSION } from '@/app/api/sessions/[sessionId]/bench/route';
import { POST as RESTORE_SESSION } from '@/app/api/sessions/[sessionId]/restore/route';
import { POST as POST_MESSAGE } from '@/app/api/agent/message/route';
import { SessionStore, publicSession, serverAgent } from '@/server/storage/sessionStore';
import { readActivity } from '@/server/storage/activityLog';
import { runRegistry } from '@/server/runs/runRegistry';
import type { DurableSession, PublicSession } from '@/shared/types';

function context(sessionId: string) {
  return { params: Promise.resolve({ sessionId }) };
}

function requestBody(session: PublicSession) {
  return {
    sessionId: session.id,
    messageId: crypto.randomUUID(),
    participantId: session.primaryAgentId,
    text: 'Explain this.',
    diagramAttachments: [],
    mode: 'ask',
  };
}

async function createViaRoute(checkoutId?: string): Promise<PublicSession> {
  let projectId: string | undefined;
  if (checkoutId) {
    const direct = new SessionStore(routeState.dataDir, { hostLabel: 'Route host' });
    projectId = (await direct.createProject('Test project', [checkoutId])).id;
    await direct.close();
  }
  const response = await POST_SESSION(new Request('http://localhost/api/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...(projectId ? { projectId } : {}), provider: 'claude' }),
  }));
  expect(response.status).toBe(201);
  return (await response.json()).session as PublicSession;
}

async function seedVersionFourSession(execution: 'local' | 'docker'): Promise<DurableSession> {
  const store = new SessionStore(routeState.dataDir, { hostLabel: 'Route host' });
  const project = await store.createProject('Shared project', ['checkout-a']);
  const created = await store.createSession({ projectId: project.id, provider: 'claude' });
  await store.close();
  const session: DurableSession = { ...created, version: 4, execution };
  await writeFile(path.join(routeState.dataDir, 'session-store-v2', 'sessions', `${session.id}.json`), JSON.stringify(session));
  return session;
}

async function seedVersionThreeSession(): Promise<DurableSession> {
  const created = await seedVersionFourSession('local');
  const { execution: _execution, ...session } = created;
  const versionThree: DurableSession = { ...session, version: 3 };
  await writeFile(path.join(routeState.dataDir, 'session-store-v2', 'sessions', `${session.id}.json`), JSON.stringify(versionThree));
  return versionThree;
}

describe('session snapshot and mutation routes', () => {
  beforeEach(async () => {
    routeState.dataDir = await mkdtemp(path.join(os.tmpdir(), 'codeai-session-routes-'));
    routeState.checkoutAvailable = true;
    routeState.healthChecks = 0;
    routeState.runnersCreated = 0;
    routeState.adapterRequests = [];
    routeState.runInputs = [];
  });

  it('still returns a saved session when its activity entry cannot be written', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const activity = path.join(routeState.dataDir, 'activity.ndjson');
    try {
      await mkdir(activity);
      const saved = await createViaRoute();
      expect((await GET_SESSION(new Request('http://localhost'), context(saved.id))).status).toBe(200);
      await rmdir(activity);
      const next = await createViaRoute();
      expect(await readActivity(routeState.dataDir)).toMatchObject({
        entries: [expect.objectContaining({ action: 'session.create', sessionId: next.id })],
        incomplete: true,
      });
      expect(warn).toHaveBeenCalledTimes(1);
    } finally { warn.mockRestore(); }
  });

  it('offers summary lists and projected pages/details while full reads remain authoritative', async () => {
    const created = await createViaRoute('checkout-a');
    const filename = path.join(routeState.dataDir, 'session-store-v2', 'sessions', `${created.id}.json`);
    const stored = JSON.parse(await readFile(filename, 'utf8')) as DurableSession;
    const human = stored.participants.find(item => item.kind === 'human')!;
    stored.messages = Array.from({ length: 50 }, (_, index) => ({
      id: crypto.randomUUID(), role: 'user', authorId: human.id, addressedParticipantId: stored.primaryAgentId,
      text: `Saved question ${index}`, createdAt: stored.createdAt, status: 'sent', diagramAttachments: [],
    }));
    await writeFile(filename, JSON.stringify(stored));
    const read = (query = '') => GET_SESSION(new Request(`http://localhost/api/sessions/${created.id}${query}`), context(created.id));
    const summary = await GET_SESSIONS(new Request(`http://localhost/api/sessions?projectId=${created.projectId}&view=summary`));
    const summaries = (await summary.json()).sessions;
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).not.toHaveProperty('messages');
    expect(summaries[0]).not.toHaveProperty('repositories');
    expect(summaries[0]).not.toHaveProperty('queuePredecessorSince');
    const recent = await (await read('?view=recent')).json();
    expect(recent.session.messages).toHaveLength(20);
    expect(recent.history.before).toBe(stored.messages[30].id);
    const earlier = await (await read(`?view=recent&before=${recent.history.before}`)).json();
    expect(earlier.session.messages[0].id).toBe(stored.messages[10].id);
    const detail = await (await read(`?view=message&messageId=${stored.messages[0].id}`)).json();
    expect(detail.message.text).toBe('Saved question 0');
    expect(detail).not.toHaveProperty('participants');
    expect((await (await read()).json()).session.messages).toHaveLength(50);
    expect((await read('?view=recent&before=missing')).status).toBe(409);
    expect((await read('?view=message&messageId=missing')).status).toBe(404);
    expect((await read('?view=invalid')).status).toBe(400);
    expect(await (await read('?view=canvas')).json()).toEqual({ revision: stored.revision,
      canvases: [], sketches: [], annotations: {}, pinnedDiagramIds: [] });
  });

  it('changes archive permission during reserved work without requiring a transcript revision', async () => {
    const session = await createViaRoute('checkout-a');
    const runId = crypto.randomUUID();
    expect(runRegistry.reserve({ runId, sessionId: session.id, participantId: session.primaryAgentId,
      providerKey: session.id, checkoutId: 'checkout-a', access: 'read', cancel() {} }).accepted).toBe(true);
    const update = (body: unknown) => PATCH_SESSION(new Request('http://localhost', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }), context(session.id));
    try {
      expect((await update({ allowAgentArchive: 'true', expectedAllowAgentArchive: false })).status).toBe(400);
      const enabled = await update({ allowAgentArchive: true, expectedAllowAgentArchive: false });
      expect(enabled.status).toBe(200);
      expect((await enabled.json()).session).toMatchObject({ allowAgentArchive: true, version: 15 });
      expect((await update({ allowAgentArchive: false, expectedAllowAgentArchive: false })).status).toBe(409);
      expect((await update({ allowAgentArchive: false, expectedAllowAgentArchive: true })).status).toBe(200);
      expect(routeState.runnersCreated).toBe(0);
    } finally { runRegistry.release(runId); }
  });

  it('persists explicit creation consent and refuses a retry with changed consent', async () => {
    const body = { provider: 'claude', creationRequestId: crypto.randomUUID(), allowAgentArchive: true };
    const create = (value: unknown) => POST_SESSION(new Request('http://localhost/api/sessions', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
    }));
    const first = await create(body);
    expect(first.status).toBe(201);
    const saved = (await first.json()).session;
    expect(saved.allowAgentArchive).toBe(true);
    expect((await (await create(body)).json()).session.id).toBe(saved.id);
    expect((await create({ ...body, allowAgentArchive: false })).status).toBe(409);
    const child = await create({ provider: 'claude', sourceSessionId: saved.id, execution: 'local' });
    expect(child.status).toBe(201);
    expect((await child.json()).session.allowAgentArchive).not.toBe(true);
  });

  it('replays one durable current-checkout creation after response loss, concurrent retries, archive, and unavailable checkout', async () => {
    const creationRequestId = crypto.randomUUID();
    const body = { provider: 'claude', checkoutId: 'checkout-a', creationRequestId, checkoutMode: 'current' };
    const create = (value = body) => POST_SESSION(new Request('http://localhost/api/sessions', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
    }));
    const responses = await Promise.all([create(), create()]);
    expect(responses.map((response) => response.status)).toEqual([201, 201]);
    const sessions = await Promise.all(responses.map(async (response) => (await response.json()).session));
    expect(sessions[0].id).toBe(sessions[1].id);
    expect(sessions[0]).not.toHaveProperty('creationReceipt');
    routeState.checkoutAvailable = false;
    expect((await (await create()).json()).session.id).toBe(sessions[0].id);
    const changed = await create({ ...body, provider: 'codex' });
    expect(changed.status).toBe(409);
    await ARCHIVE_SESSION(new Request('http://localhost', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedRevision: sessions[0].revision }) }), context(sessions[0].id));
    expect((await (await create()).json()).session.archivedAt).toBeDefined();
    expect((await (await GET_SESSIONS(new Request('http://localhost/api/sessions'))).json()).sessions).toEqual([]);
  });

  it.each(['sessions', 'arena'] as const)('auto archives old conversations before returning %s', async (route) => {
    const session = await createViaRoute('checkout-a');
    const updatedAt = new Date(Date.now() - 49 * 60 * 60 * 1_000).toISOString();
    const file = path.join(routeState.dataDir, 'session-store-v2', 'sessions', `${session.id}.json`);
    // Use the durable snapshot, which includes private provider continuation fields.
    const durable = JSON.parse(await readFile(file, 'utf8'));
    await writeFile(file, JSON.stringify({ ...durable, updatedAt }));
    const response = route === 'arena' ? await GET_ARENA(new Request('http://localhost/api/arena')) : await GET_SESSIONS(new Request('http://localhost/api/sessions'));
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(route === 'arena' ? data.machines[0].sessions : data.sessions).toEqual([]);
    const arena = (await (await GET_ARENA(new Request('http://localhost/api/arena'))).json()).machines[0];
    expect(arena.archivedSessions).toEqual([expect.objectContaining({ id: session.id, revision: session.revision + 1, archivedAt: expect.any(String) })]);
    expect((await GET_SESSION(new Request('http://localhost'), context(session.id))).status).toBe(404);
    const restored = await RESTORE_SESSION(new Request('http://localhost', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedRevision: arena.archivedSessions[0].revision }),
    }), context(session.id));
    expect(restored.status).toBe(200);
    expect((await (await GET_SESSIONS(new Request('http://localhost/api/sessions'))).json()).sessions).toEqual([expect.objectContaining({ id: session.id })]);
    expect((await readActivity(routeState.dataDir))?.entries).toEqual([
      expect.objectContaining({ action: 'session.restore', actor: { source: 'web' }, sessionId: session.id }),
      expect.objectContaining({ action: 'session.archive.inactive', actor: { source: 'automatic' }, sessionId: session.id }),
      expect.objectContaining({ action: 'session.create', actor: { source: 'web' }, sessionId: session.id }),
    ]);
  });

  it('rejects an incoming turn during the archive move without appending or executing it', async () => {
    const session = await createViaRoute('checkout-a');
    const release = runRegistry.acquireSessionArchive(session.id)!;
    try {
      const response = await POST_MESSAGE(new Request('http://localhost/api/agent/message', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(requestBody(session)),
      }));
      expect(response.status).toBe(409);
      expect((await response.json()).error).toContain('Check its status in Arena');
      expect(routeState.runnersCreated).toBe(0);
      expect((await (await GET_SESSION(new Request('http://localhost'), context(session.id))).json()).session.messages).toEqual([]);
    } finally {
      release();
    }
  });

  it('releases queue dependencies only after an idle session has been successfully benched', async () => {
    const session = await createViaRoute('checkout-a');
    const bench = (expectedRevision: number, benched: boolean) => BENCH_SESSION(new Request('http://localhost', {
      method: 'POST', body: JSON.stringify({ expectedRevision, benched }),
    }), context(session.id));
    const waiter = crypto.randomUUID();
    const execute = vi.fn(() => new Promise<void>(() => undefined));
    expect(runRegistry.reserve({ runId: waiter, sessionId: crypto.randomUUID(), participantId: 'agent', providerKey: waiter,
      checkoutId: 'checkout-a', access: 'read', waitForCheckout: true, blockedBySessions: [session.id], cancel() {} }).accepted).toBe(true);
    runRegistry.activate(waiter, { execute, cancelQueued: async () => undefined });
    try {
      expect((await bench(session.revision + 1, true)).status).toBe(409);
      const busy = crypto.randomUUID();
      expect(runRegistry.reserve({ runId: busy, sessionId: session.id, participantId: session.primaryAgentId,
        providerKey: busy, checkoutId: 'checkout-a', access: 'read', cancel() {} }).accepted).toBe(true);
      try { expect((await bench(session.revision, true)).status).toBe(409); }
      finally { runRegistry.release(busy); }
      expect(execute).not.toHaveBeenCalled();
      const response = await bench(session.revision, true);
      expect(response.status).toBe(200);
      const parked = (await response.json()).session;
      expect(execute).toHaveBeenCalledOnce();
      const rejected = await POST_MESSAGE(new Request('http://localhost/api/agent/message', {
        method: 'POST', body: JSON.stringify(requestBody(session)),
      }));
      expect(rejected.status).toBe(409);
      expect((await rejected.json()).error).toContain('Resume it from Arena');
      expect((await bench(parked.revision, false)).status).toBe(200);
      expect((await readActivity(routeState.dataDir))?.entries.map(entry => entry.action)).toEqual(['session.resume', 'session.bench', 'session.create']);
    } finally { runRegistry.finish(waiter, false); }
  });

  it.each([3, 4] as const)('lists and hydrates version %i public snapshots, then applies revisioned canvas operations', async (version) => {
    let session = publicSession(version === 3 ? await seedVersionThreeSession() : await seedVersionFourSession('local'));
    expect(session).toMatchObject({
      version,
      ...(version === 4 ? { execution: 'local' } : {}),
      revision: 0,
      repositories: [{ checkoutId: 'checkout-a', role: 'primary' }],
    });
    expect(session.participants.some((participant) => 'session' in participant)).toBe(false);
    expect(JSON.stringify(session)).not.toMatch(/lastObserved/);

    const projects = await GET_PROJECTS(new Request('http://localhost/api/projects'));
    expect(projects.status).toBe(200);
    expect((await projects.json()).projects).toEqual([expect.objectContaining({ id: session.projectId })]);
    const list = await GET_SESSIONS(new Request(`http://localhost/api/sessions?projectId=${session.projectId}`));
    expect(list.status).toBe(200);
    expect((await list.json()).sessions).toEqual([session]);
    const ambiguous = await GET_SESSIONS(new Request(`http://localhost/api/sessions?projectId=${session.projectId}&loose=true`));
    expect(ambiguous.status).toBe(400);
    expect((await ambiguous.json()).error).toContain('either a project or loose sessions');
    const hydrated = await GET_SESSION(new Request(`http://localhost/api/sessions/${session.id}`), context(session.id));
    expect((await hydrated.json()).session).toEqual(session);
    const arena = await GET_ARENA(new Request('http://localhost/api/arena'));
    const arenaBody = await arena.json();
    expect(arena.status).toBe(200);
    expect(arenaBody.machines).toHaveLength(1);
    expect(arenaBody.machines[0].machine).toMatchObject({ label: 'Route host', kind: 'local', state: 'online' });
    expect(arenaBody.machines[0].sessions).toEqual([expect.objectContaining({
      id: session.id,
      repositoryCheckoutIds: ['checkout-a'],
      agents: [expect.objectContaining({ displayName: 'Claude', provider: 'claude' })],
    })]);
    expect(arenaBody.machines[0].archivedSessions).toEqual([]);
    expect(arenaBody.machines[0].runs).toEqual({ active: [], recent: [] });
    expect(JSON.stringify(arenaBody)).not.toContain('provider-session');

    const sketch = {
      id: crypto.randomUUID(), sessionId: session.id, ordinal: 1,
      createdAt: new Date().toISOString(), viewBox: [0, 0, 1_600, 1_000],
    };
    const sketchResponse = await POST_SKETCH(new Request(`http://localhost/api/sessions/${session.id}/sketches`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sketch }),
    }), context(session.id));
    session = (await sketchResponse.json()).session;
    expect(session).toMatchObject({ revision: 1, sketches: [sketch] });

    const annotation = { version: 1, diagramId: sketch.id, marks: [], updatedAt: new Date().toISOString() };
    const annotationResponse = await PUT_ANNOTATION(new Request(`http://localhost/api/sessions/${session.id}/annotations`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedRevision: session.revision, annotation }),
    }), context(session.id));
    session = (await annotationResponse.json()).session;
    expect(session).toMatchObject({ revision: 2, annotations: { [sketch.id]: annotation } });

    const pinsResponse = await PUT_PINS(new Request(`http://localhost/api/sessions/${session.id}/pins`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedRevision: session.revision, pinnedDiagramIds: [sketch.id] }),
    }), context(session.id));
    session = (await pinsResponse.json()).session;
    expect(session).toMatchObject({ version, revision: 3, pinnedDiagramIds: [sketch.id] });
    expect(session.execution).toBe(version === 4 ? 'local' : undefined);

    const stale = await PUT_PINS(new Request(`http://localhost/api/sessions/${session.id}/pins`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedRevision: 1, pinnedDiagramIds: [] }),
    }), context(session.id));
    expect(stale.status).toBe(409);
    expect((await stale.json()).error).toContain('Refetch and retry');
  });

  it('keeps Docker history readable, rejects repository changes without modifying history, and sends turns to the Docker adapter', async () => {
    const session = await seedVersionFourSession('docker');
    const sessionPath = path.join(routeState.dataDir, 'session-store-v2', 'sessions', `${session.id}.json`);
    const projectPath = path.join(routeState.dataDir, 'session-store-v2', 'projects', `${session.projectId}.json`);
    const originals = await Promise.all([sessionPath, projectPath].map((file) => readFile(file, 'utf8')));
    const loaded = await GET_SESSION(new Request('http://localhost'), context(session.id));
    expect(loaded.status).toBe(200);
    expect((await loaded.json()).session).toMatchObject({ id: session.id, version: 4, execution: 'docker' });

    const rebind = await PUT_REPOSITORIES(new Request('http://localhost', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expectedRevision: session.revision,
        repositories: [{ ...session.repositories[0], id: crypto.randomUUID(), checkoutId: 'checkout-b' }],
      }),
    }), context(session.id));
    expect(rebind.status).toBe(400);
    expect((await rebind.json()).error).toContain('repository binding is fixed');
    expect(await Promise.all([sessionPath, projectPath].map((file) => readFile(file, 'utf8')))).toEqual(originals);

    const response = await POST_MESSAGE(new Request('http://localhost/api/agent/message', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(requestBody(publicSession(session))),
    }));
    expect(routeState.adapterRequests).toEqual([['docker', { sessionId: session.id, participantId: session.primaryAgentId }]]);
    expect(response.status).toBe(200);
    // The fixture runner throws once requested, which ends the accepted turn and drains its stream.
    expect(await response.text()).toContain('"type":"done"');
    expect(routeState.healthChecks).toBe(1);
    expect(routeState.runnersCreated).toBe(1);
    await vi.waitFor(() => expect(runRegistry.currentRuns).toEqual([]));
  });

  it.each([
    ['a model the provider does not list', { model: 'gpt-9' }, 'Claude does not offer model "gpt-9" on this machine.'],
    ['an effort the named model does not allow', { model: 'haiku', effort: 'low' }, 'Claude does not offer effort "low" for model "haiku" on this machine.'],
    ['an effort outside the Default list', { effort: 'high' }, 'Claude does not offer effort "high" for its default model on this machine.'],
  ])('rejects %s before reservation, message append, or runner', async (_label, choice, error) => {
    const reserve = vi.spyOn(runRegistry, 'reserve');
    try {
      const session = await createViaRoute('checkout-a');
      const response = await POST_MESSAGE(new Request('http://localhost/api/agent/message', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...requestBody(session), ...choice }),
      }));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error });
      expect(routeState.healthChecks).toBe(1);
      expect(reserve).not.toHaveBeenCalled();
      expect(routeState.runnersCreated).toBe(0);
      const stored = await (await GET_SESSION(new Request('http://localhost'), context(session.id))).json();
      expect(stored.session.messages).toEqual([]);
    } finally {
      reserve.mockRestore();
    }
  });

  it.each(['local', 'docker'] as const)('gives the runner a listed model and effort on a %s session, and neither under Default', async (execution) => {
    const session = publicSession(await seedVersionFourSession(execution));
    for (const choice of [{ model: 'opus', effort: 'high' }, { effort: 'low' }, {}]) {
      const response = await POST_MESSAGE(new Request('http://localhost/api/agent/message', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...requestBody(session), ...choice }),
      }));
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('"type":"done"');
      await vi.waitFor(() => expect(runRegistry.currentRuns).toEqual([]));
    }
    expect(routeState.adapterRequests.map(([requested]) => requested)).toEqual([execution, execution, execution]);
    expect(routeState.runInputs.map(({ model, effort }) => ({ model, effort }))).toEqual([
      { model: 'opus', effort: 'high' },
      { model: undefined, effort: 'low' },
      { model: undefined, effort: undefined },
    ]);
  });

  it('reads a version 3 session as Local for its adapter and scheduler key', async () => {
    const reserve = vi.spyOn(runRegistry, 'reserve').mockReturnValue({ accepted: false, reason: 'queue-full' });
    try {
      const sessions = [await seedVersionThreeSession(), await seedVersionFourSession('local')];
      for (const session of sessions) {
        const response = await POST_MESSAGE(new Request('http://localhost/api/agent/message', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(requestBody(publicSession(session))),
        }));
        expect(response.status).toBe(429);
      }
      expect(reserve.mock.calls.map(([input]) => input.providerKey)).toEqual(sessions.map((session) => (
        `${session.repositories[0].hostId}:local:claude:participant:${session.primaryAgentId}`
      )));
      expect(routeState.adapterRequests.map(([execution]) => execution)).toEqual(['local', 'local']);
    } finally {
      reserve.mockRestore();
    }
  });

  it('answers an incomplete Docker recovery with the actions that resolve it', async () => {
    const session = await createViaRoute('checkout-a');
    await mkdir(path.join(routeState.dataDir, 'docker'));
    await writeFile(path.join(routeState.dataDir, 'docker', 'profile.json'), 'unreadable');
    const response = await POST_MESSAGE(new Request('http://localhost/api/agent/message', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(requestBody(session)),
    }));
    expect(response.status).toBe(409);
    const { error } = await response.json();
    expect(error).toContain('start it and retry');
    expect(error).toContain('npm run docker:provision -- --replace-engine');
    expect(routeState.healthChecks).toBe(0);
  });

  it('keeps repository-free sessions readable and rejects their turns before provider work', async () => {
    const session = await createViaRoute();
    const response = await POST_MESSAGE(new Request('http://localhost/api/agent/message', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(requestBody(session)),
    }));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain('no repository');
    expect(routeState.healthChecks).toBe(0);
    expect(routeState.runnersCreated).toBe(0);
    expect((await GET_SESSION(new Request('http://localhost'), context(session.id))).status).toBe(200);
  });

  it('archives and restores sessions through revisioned bounded routes', async () => {
    const session = await createViaRoute('checkout-a');
    const archivedResponse = await ARCHIVE_SESSION(new Request('http://localhost', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedRevision: session.revision }),
    }), context(session.id));
    expect(archivedResponse.status).toBe(200);
    const archived = (await archivedResponse.json()).session;
    expect(archived).toMatchObject({ id: session.id, revision: 1, archivedAt: expect.any(String) });
    expect(JSON.stringify(archived)).not.toContain('provider-session');
    expect((await GET_SESSION(new Request('http://localhost'), context(session.id))).status).toBe(404);
    expect((await (await GET_SESSIONS(new Request('http://localhost/api/sessions'))).json()).sessions).toEqual([]);
    const arena = await (await GET_ARENA(new Request('http://localhost/api/arena'))).json();
    expect(arena.machines[0].sessions).toEqual([]);
    expect(arena.machines[0].archivedSessions).toEqual([expect.objectContaining({ id: session.id, revision: 1 })]);

    const staleRestore = await RESTORE_SESSION(new Request('http://localhost', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedRevision: session.revision }),
    }), context(session.id));
    expect(staleRestore.status).toBe(409);

    const restoredResponse = await RESTORE_SESSION(new Request('http://localhost', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedRevision: archived.revision }),
    }), context(session.id));
    expect(restoredResponse.status).toBe(200);
    expect((await restoredResponse.json()).session).toMatchObject({ id: session.id, revision: 2 });
    expect((await GET_SESSION(new Request('http://localhost'), context(session.id))).status).toBe(200);
  });

  it('hides a session written by a newer CodeAI and answers 409 for it without touching its file', async () => {
    const readable = await createViaRoute('checkout-a');
    const newer = await Promise.all((['sessions', 'archived-sessions'] as const).map(async (storage) => {
      const id = crypto.randomUUID();
      const file = path.join(routeState.dataDir, 'session-store-v2', storage, `${id}.json`);
      const contents = JSON.stringify({ version: 99, id, projectId: readable.projectId });
      await writeFile(file, contents);
      return { id, file, contents };
    }));
    const [active, archived] = newer;

    const list = await GET_SESSIONS(new Request(`http://localhost/api/sessions?projectId=${readable.projectId}`));
    expect((await list.json()).sessions).toEqual([readable]);
    const arena = (await (await GET_ARENA(new Request('http://localhost/api/arena'))).json()).machines[0];
    expect(arena.sessions.map((session: { id: string }) => session.id)).toEqual([readable.id]);
    expect(arena.archivedSessions).toEqual([]);

    const lifecycle = (sessionId: string) => [new Request('http://localhost', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedRevision: 0 }),
    }), context(sessionId)] as const;
    const refusals = [
      await GET_SESSION(new Request('http://localhost'), context(active.id)),
      await ARCHIVE_SESSION(...lifecycle(active.id)),
      await RESTORE_SESSION(...lifecycle(archived.id)),
      await PUT_PINS(new Request('http://localhost', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pinnedDiagramIds: [], expectedRevision: 0 }),
      }), context(active.id)),
      await POST_MESSAGE(new Request('http://localhost/api/agent/message', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...requestBody(readable), sessionId: active.id }),
      })),
      await POST_SESSION(new Request('http://localhost/api/sessions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'claude', execution: 'local', sourceSessionId: active.id }),
      })),
    ];
    for (const response of refusals) {
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: 'This session was written by a newer CodeAI. Open it with that version.' });
    }
    expect(routeState.runnersCreated).toBe(0);
    for (const { file, contents } of newer) expect(await readFile(file, 'utf8')).toBe(contents);
  });

  it('rejects archiving during the hidden run-reservation window', async () => {
    const session = await createViaRoute('checkout-a');
    const runId = crypto.randomUUID();
    const reservation = runRegistry.reserve({
      runId,
      sessionId: session.id,
      participantId: session.primaryAgentId,
      providerKey: `test:${runId}`,
      checkoutId: 'checkout-a',
      access: 'read',
      cancel: () => undefined,
    });
    expect(reservation).toMatchObject({ accepted: true });
    try {
      expect(runRegistry.list(session.id).active).toEqual([]);
      const response = await ARCHIVE_SESSION(new Request('http://localhost', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedRevision: session.revision }),
      }), context(session.id));
      expect(response.status).toBe(409);
      expect((await response.json()).error).toContain('reserved');
      expect((await GET_SESSION(new Request('http://localhost'), context(session.id))).status).toBe(200);
    } finally {
      runRegistry.release(runId);
    }
  });

  it('updates repository order and primary role with revision conflicts enforced', async () => {
    const session = await createViaRoute('checkout-a');
    const second = {
      id: crypto.randomUUID(),
      hostId: session.repositories[0].hostId,
      checkoutId: 'checkout-b',
      role: 'primary' as const,
    };
    const repositories = [second, { ...session.repositories[0], role: 'reference' as const }];
    const update = await PUT_REPOSITORIES(new Request(`http://localhost/api/sessions/${session.id}/repositories`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedRevision: session.revision, repositories }),
    }), context(session.id));
    expect(update.status).toBe(200);
    const updated = (await update.json()).session as PublicSession;
    expect(updated).toMatchObject({ revision: 1, repositories });

    const stale = await PUT_REPOSITORIES(new Request(`http://localhost/api/sessions/${session.id}/repositories`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedRevision: 0, repositories: [] }),
    }), context(session.id));
    expect(stale.status).toBe(409);
  });

  it('rejects a racing turn in the same session and reports its active descriptor', async () => {
    const session = await createViaRoute('checkout-a');
    const blockingRun = {
      runId: crypto.randomUUID(),
      sessionId: session.id,
      participantId: 'agent-on-another-session',
    };
    expect(runRegistry.start({ ...blockingRun, cancel: () => undefined })).toBe(true);
    try {
      const response = await POST_MESSAGE(new Request('http://localhost/api/agent/message', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(requestBody(session)),
      }));
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        error: 'This session already has an agent turn queued or running.',
        activeRun: expect.objectContaining({ ...blockingRun, startedAt: expect.any(Number) }),
      });
      expect(routeState.runnersCreated).toBe(0);
      expect(runRegistry.currentRuns).toHaveLength(1);
    } finally {
      runRegistry.finish(blockingRun.runId);
    }
  });

  it.each([
    ['remote repository', (record: DurableSession) => {
      record.repositories[0].hostId = crypto.randomUUID();
    }, /another host/, true],
    ['stale checkout', (_record: DurableSession) => {
      routeState.checkoutAvailable = false;
    }, /Choose another checkout or reattach it/, false],
    ['foreign session', (record: DurableSession) => {
      const agent = serverAgent(record, record.primaryAgentId)!;
      agent.session = {
        provider: agent.provider,
        started: true,
        sessionId: 'foreign-provider-session',
        hostId: crypto.randomUUID(),
      };
    }, /provider session belongs to another host/, true],
  ])('rejects a %s before registry admission or provider spawn', async (_label, mutate, expected, editFile) => {
    const direct = new SessionStore(routeState.dataDir, { hostLabel: 'Route host' });
    const project = await direct.createProject('Test project', ['checkout-a']);
    const created = await direct.createSession({ projectId: project.id, provider: 'claude' });
    const publicSession = {
      ...created,
      participants: created.participants.map((item) => item.kind === 'human' ? item : {
        id: item.id, kind: item.kind, displayName: item.displayName, provider: item.provider,
        role: item.role, defaultMode: item.defaultMode,
      }),
    } as PublicSession;
    await direct.close();

    const sessionPath = path.join(routeState.dataDir, 'session-store-v2', 'sessions', `${created.id}.json`);
    const record = JSON.parse(await readFile(sessionPath, 'utf8')) as DurableSession;
    mutate(record);
    if (editFile) await writeFile(sessionPath, `${JSON.stringify(record, null, 2)}\n`);

    const response = await POST_MESSAGE(new Request('http://localhost/api/agent/message', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(requestBody(publicSession)),
    }));
    expect(response.status).toBe(409);
    expect((await response.json()).error).toMatch(expected);
    expect(routeState.healthChecks).toBe(0);
    expect(routeState.runnersCreated).toBe(0);
  });
});
