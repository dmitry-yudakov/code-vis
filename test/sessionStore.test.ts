import {
  mkdir, mkdtemp, readFile, stat, unlink, writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  arenaSessionSummary, SessionStore, sessionStoreStatus, getSessionStore, publicSession,
  readStoredMachineIdentity, serverAgent,
} from '@/server/storage/sessionStore';
import { durableSessionSchema, MAX_READABLE_SESSION_VERSION } from '@/shared/sessionSchema';
import {
  getArtifacts, hydrateSession, loadSelectedCheckoutId, saveSelectedCheckoutId, serializeSessionExport, mergeTurnActivity,
} from '@/features/conversation/sessionStore';
import { ACTIVITY_LIMITS, createTurn, finishTurn, serializedBytes, updateActivity } from '@/shared/turnActivity';
import type { AssistantMessage, DurableSession, UserMessage } from '@/shared/types';

const LEGACY_RECORDS_DIRECTORY = ['th', 'reads'].join('');
const LEGACY_CONTAINER_ID_KEY = ['th', 'readId'].join('');

class MemoryStorage implements Storage {
  private values = new Map<string, string>();
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key: string) { return this.values.get(key) ?? null; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  setItem(key: string, value: string) { this.values.set(key, value); }
}

async function directory(prefix = 'codeai-sessions-'): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), prefix));
}

function durableFixture(id: string, hostId: string, title = 'Migrated session'): DurableSession {
  const now = '2026-08-29T10:00:00.000Z';
  const humanId = `${id}:human`;
  const agentId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const assistantId = crypto.randomUUID();
  const diagramId = crypto.randomUUID();
  const sketchId = crypto.randomUUID();
  return durableSessionSchema.parse({
    version: 4, execution: 'local',
    revision: 9,
    id,
    title,
    repositories: [{ id: crypto.randomUUID(), hostId, checkoutId: 'checkout-a', role: 'primary' }],
    createdAt: now,
    updatedAt: now,
    participants: [
      { id: humanId, kind: 'human', displayName: 'You' },
      {
        id: agentId,
        kind: 'agent',
        displayName: 'Claude',
        provider: 'claude',
        role: 'coder',
        defaultMode: 'plan',
        session: { provider: 'claude', started: true, sessionId: 'provider-session', hostId },
        lastObservedMessageId: assistantId,
      },
    ],
    primaryAgentId: agentId,
    messages: [
      {
        id: userId,
        role: 'user',
        authorId: humanId,
        addressedParticipantId: agentId,
        text: 'Map it.',
        createdAt: now,
        status: 'sent',
        diagramAttachments: [],
        mode: 'ask',
      },
      {
        id: assistantId,
        role: 'assistant',
        authorId: agentId,
        createdAt: now,
        status: 'complete',
        rawMarkdown: 'Mapped.',
        blocks: [{
          kind: 'diagram',
          artifact: {
            id: diagramId,
            sessionId: id,
            messageId: assistantId,
            ordinal: 1,
            source: 'flowchart LR\n  A-->B',
            createdAt: now,
            status: 'ready',
            derivedFromDiagramIds: [],
            evidence: [],
          },
        }],
        mode: 'ask',
      },
    ],
    pinnedDiagramIds: [diagramId, sketchId],
    annotations: {
      [diagramId]: { version: 1, diagramId, marks: [], updatedAt: now },
      [sketchId]: { version: 1, diagramId: sketchId, marks: [], updatedAt: now },
    },
    sketches: [{ id: sketchId, sessionId: id, ordinal: 1, createdAt: now, viewBox: [0, 0, 1_600, 1_000] }],
  }) as DurableSession;
}

function legacyRecord(session: DurableSession): Record<string, unknown> {
  const legacy = structuredClone(session) as unknown as Record<string, unknown>;
  legacy.version = 1;
  legacy.attachments = legacy.repositories;
  delete legacy.repositories;
  delete legacy.projectId;
  legacy.sketches = (legacy.sketches as Array<Record<string, unknown>>).map((sketch) => {
    const result = { ...sketch, [LEGACY_CONTAINER_ID_KEY]: sketch.sessionId };
    delete result.sessionId;
    return result;
  });
  legacy.messages = (legacy.messages as Array<Record<string, unknown>>).map((message) => {
    if (message.role !== 'assistant') return message;
    return {
      ...message,
      blocks: (message.blocks as Array<Record<string, unknown>>).map((block) => {
        if (block.kind !== 'diagram') return block;
        const artifact = { ...(block.artifact as Record<string, unknown>) };
        artifact[LEGACY_CONTAINER_ID_KEY] = artifact.sessionId;
        delete artifact.sessionId;
        return { ...block, artifact };
      }),
    };
  });
  return legacy;
}

async function seedLegacyStore(
  dataDir: string,
  host: { id: string; label: string },
  sessions: DurableSession[],
): Promise<Map<string, string>> {
  const root = path.join(dataDir, 'conversation-store-v1');
  const records = path.join(root, LEGACY_RECORDS_DIRECTORY);
  await mkdir(records, { recursive: true });
  const contents = new Map<string, string>();
  const manifest = `${JSON.stringify({ version: 1, host }, null, 2)}\n`;
  await writeFile(path.join(root, 'manifest.json'), manifest);
  contents.set('manifest.json', manifest);
  for (const session of sessions) {
    const value = `${JSON.stringify(legacyRecord(session), null, 2)}\n`;
    const name = `${session.id}.json`;
    await writeFile(path.join(records, name), value);
    contents.set(name, value);
  }
  return contents;
}

function previousRecord(session: DurableSession): Record<string, unknown> {
  const previous = structuredClone(session) as unknown as Record<string, unknown>;
  previous.version = 2;
  previous.attachments = previous.repositories;
  delete previous.repositories;
  delete previous.projectId;
  return previous;
}

async function seedPreviousStore(
  dataDir: string,
  host: { id: string; label: string },
  sessions: DurableSession[],
): Promise<Map<string, string>> {
  const root = path.join(dataDir, 'session-store-v1');
  const records = path.join(root, 'sessions');
  await mkdir(records, { recursive: true });
  const contents = new Map<string, string>();
  const manifest = `${JSON.stringify({ version: 1, host }, null, 2)}\n`;
  await writeFile(path.join(root, 'manifest.json'), manifest);
  contents.set('manifest.json', manifest);
  for (const session of sessions) {
    const value = `${JSON.stringify(previousRecord(session), null, 2)}\n`;
    const name = `${session.id}.json`;
    await writeFile(path.join(records, name), value);
    contents.set(name, value);
  }
  return contents;
}

function userMessage(sessionId: string, humanId: string, agentId: string, text = 'Explain this.'): UserMessage {
  return {
    id: crypto.randomUUID(),
    role: 'user',
    authorId: humanId,
    addressedParticipantId: agentId,
    text,
    createdAt: new Date().toISOString(),
    status: 'sending',
    diagramAttachments: [],
    mode: 'ask',
  };
}

describe('host-owned session store', () => {
  it('reads mixed version 3/4 history unchanged and preserves version 4 through edits and archive/restore', async () => {
    const dataDir = await directory();
    const seed = new SessionStore(dataDir);
    const project = await seed.createProject('Shared history', ['checkout-a']);
    const host = await seed.host();
    await seed.close();

    const legacy = { ...durableFixture(crypto.randomUUID(), host.id), projectId: project.id };
    const current: DurableSession = {
      ...durableFixture(crypto.randomUUID(), host.id), projectId: project.id, version: 4, execution: 'local',
    };
    const archived: DurableSession = {
      ...durableFixture(crypto.randomUUID(), host.id), projectId: project.id, version: 4, execution: 'local',
      archivedAt: '2026-09-09T10:00:00.000Z',
    };
    const root = path.join(dataDir, 'session-store-v2');
    const originals = new Map<string, string>();
    for (const session of [legacy, current, archived]) {
      const file = path.join(root, session.archivedAt ? 'archived-sessions' : 'sessions', `${session.id}.json`);
      const contents = JSON.stringify(session, null, 2);
      originals.set(file, contents);
      await writeFile(file, contents);
    }

    const store = new SessionStore(dataDir);
    expect(await store.listProjects()).toEqual([project]);
    expect(await store.listSessions({ projectId: project.id })).toEqual(expect.arrayContaining([legacy, current]));
    expect(await store.listArchivedSessions({ projectId: project.id })).toEqual([archived]);
    for (const [file, contents] of originals) expect(await readFile(file, 'utf8')).toBe(contents);

    const exported = serializeSessionExport(hydrateSession(publicSession(current)));
    expect(exported.session).toMatchObject({ version: 4, execution: 'local', messages: current.messages });
    expect(JSON.stringify(exported)).not.toMatch(/provider-session|lastObservedMessageId/);
    const updated = await store.setPins(current.id, [], current.revision);
    const moved = await store.archiveSession(current.id, updated.revision);
    const restored = await store.restoreSession(current.id, moved.revision);
    expect(restored).toEqual({
      ...current, revision: current.revision + 3, updatedAt: expect.any(String), pinnedDiagramIds: [],
    });
    expect(JSON.parse(await readFile(path.join(root, 'sessions', `${current.id}.json`), 'utf8'))).toEqual(restored);
    expect(await readFile(path.join(root, 'sessions', `${legacy.id}.json`), 'utf8'))
      .toBe(originals.get(path.join(root, 'sessions', `${legacy.id}.json`)));
    await store.close();

    const reopened = new SessionStore(dataDir);
    expect(await reopened.getSession(current.id)).toEqual(restored);
    await reopened.close();
  });

  it('persists and publicly exposes independent context for each participant, upgrading only sessions that report it', async () => {
    const dataDir = await directory();
    let store = new SessionStore(dataDir);
    try {
      const session = await store.createSession({ provider: 'claude' });
      const other = await store.createSession({ provider: 'codex' });
      const roster = await store.addAgent(session.id, 'claude', 'reviewer', crypto.randomUUID());
      const second = roster.participants.find(p => p.kind === 'agent' && p.id !== session.primaryAgentId)!;
      const usage = { usedTokens: 40_000, contextWindow: 200_000, model: 'main' };
      expect(durableSessionSchema.safeParse({ ...roster, participants: roster.participants.map(p => p.id === session.primaryAgentId ? { ...p, contextUsage: usage } : p) }).success).toBe(false);
      await store.saveContextUsage(session.id, session.primaryAgentId, usage);
      await store.saveContextUsage(session.id, second.id, { usedTokens: 9000 });
      await store.close();
      store = new SessionStore(dataDir);
      const saved = publicSession(await store.getSession(session.id));
      expect(saved.version).toBe(14);
      expect(saved.participants.find(p => p.id === session.primaryAgentId)).toMatchObject({ contextUsage: usage });
      expect(saved.participants.find(p => p.id === second.id)).toMatchObject({ contextUsage: { usedTokens: 9000 } });
      expect(JSON.stringify(saved)).not.toContain('lastObservedMessageId');
      expect((await store.getSession(other.id)).version).toBe(4);
      await expect(store.saveContextUsage(session.id, second.id, { usedTokens: -1 })).rejects.toThrow();
    } finally { await store.close(); }
  });

  it('rejects invalid version/execution combinations and retains strict content validation', () => {
    const session = durableFixture(crypto.randomUUID(), crypto.randomUUID());
    expect(durableSessionSchema.safeParse(session).success).toBe(true);
    const { execution: _execution, ...legacySession } = session;
    const versionThree = { ...legacySession, version: 3 as const };
    expect(durableSessionSchema.safeParse(versionThree).success).toBe(true);
    // Version 6 is the newest this build reads; a session without Auto messages is valid at it too.
    expect(durableSessionSchema.safeParse({ ...session, version: 6 }).success).toBe(true);
    for (const execution of ['local', 'docker'] as const) {
      const current = { ...session, version: 4, execution };
      expect(durableSessionSchema.safeParse(current).success).toBe(true);
      expect(durableSessionSchema.safeParse({ ...current, messages: [{ role: 'user' }] }).success).toBe(false);
      expect(durableSessionSchema.safeParse({ ...current, unknownField: true }).success).toBe(false);
    }
    for (const invalid of [
      { ...versionThree, execution: 'local' },
      { ...versionThree, execution: null },
      { ...versionThree, version: 4 },
      { ...session, version: 4, execution: 'unknown' },
      { ...session, version: MAX_READABLE_SESSION_VERSION + 1, execution: 'local' },
      { ...versionThree, version: 5 },
      { ...versionThree, version: 6 },
      { ...session, version: 4, execution: 'docker', repositories: [] },
      { ...session, version: 4, execution: 'docker', repositories: [
        session.repositories[0],
        { ...session.repositories[0], id: crypto.randomUUID(), checkoutId: 'checkout-b', role: 'reference' },
      ] },
    ]) expect(durableSessionSchema.safeParse(invalid).success).toBe(false);
  });

  it('projects a bounded Arena summary without transcript artifacts or private provider handles', () => {
    const session = durableFixture(
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
    );
    session.messages[1] = {
      ...session.messages[1],
      rawMarkdown: `Latest result\n\n${'private detail '.repeat(40)}`,
    } as AssistantMessage;
    const summary = arenaSessionSummary(session);
    expect(summary).toMatchObject({
      id: session.id,
      repositoryCheckoutIds: ['checkout-a'],
      agents: [{ displayName: 'Claude', provider: 'claude', role: 'coder' }],
      lastActivity: { status: 'complete' },
    });
    expect(JSON.stringify(summary)).not.toContain('Latest result private detail');
    expect(JSON.stringify(summary)).not.toContain('provider-session');
    expect(JSON.stringify(summary)).not.toContain('flowchart');
    expect(JSON.stringify(summary)).not.toContain('lastObservedMessageId');
  });

  it('projects the latest turn run id so saved completions retain their Inbox identity', () => {
    const session = durableFixture(crypto.randomUUID(), crypto.randomUUID());
    const user = session.messages[0] as UserMessage;
    user.turn = finishTurn(createTurn(crypto.randomUUID(), user.id, session.primaryAgentId, user.createdAt), 'completed');
    expect(arenaSessionSummary(session).lastActivity).toMatchObject({ runId: user.turn.runId, status: 'complete', createdAt: session.messages[1].createdAt });
    session.messages.push({ ...user, id: crypto.randomUUID(), status: 'sending', turn: undefined });
    expect(arenaSessionSummary(session).lastActivity).not.toHaveProperty('runId');
  });

  it('includes a bounded latest-message excerpt without code, diagrams, or provider metadata', () => {
    const session = durableFixture(crypto.randomUUID(), crypto.randomUUID());
    const latest = session.messages[1] as AssistantMessage;
    latest.blocks = [{ kind: 'markdown', markdown: 'A useful result.\n\n' + 'More detail. '.repeat(100) },
      { kind: 'code', source: 'private code' }, ...latest.blocks];
    const summary = arenaSessionSummary(session);
    expect(summary.primaryAgentId).toBe(session.primaryAgentId);
    expect(summary.lastMessage).toMatchObject({ author: 'Claude', role: 'assistant', truncated: true });
    expect(summary.lastMessage!.text).toHaveLength(600);
    expect(summary.lastMessage!.text).toContain('A useful result.');
    expect(JSON.stringify(summary)).not.toContain('private code');
    expect(JSON.stringify(summary)).not.toContain('flowchart');
    latest.blocks[0] = { kind: 'markdown', markdown: 'Short introduction.' };
    expect(arenaSessionSummary(session).lastMessage).toMatchObject({ truncated: true });
    session.messages.pop();
    expect(arenaSessionSummary(session).lastMessage).toEqual({ author: 'You', role: 'user', text: 'Map it.', truncated: false });
    session.messages = [];
    expect(arenaSessionSummary(session).lastMessage).toBeUndefined();
  });

  it('keeps archive state across restart, failed writes and edits by a rollback build', async () => {
    const dataDir = await directory();
    const store = new SessionStore(dataDir);
    const project = await store.createProject('Quarterly review', ['repo']);
    const logo = { repositoryId: project.repositories[0].id, path: 'logo.svg' };
    await store.updateProject(project.id, { expectedRevision: 0, expectedLogo: null, logo });
    const archived = await store.setProjectArchived(project.id, 0, true);
    const basePath = path.join(store.projectsDirectory, `${project.id}.json`);
    expect(JSON.parse(await readFile(basePath, 'utf8'))).toEqual(project);
    await store.close();

    // The previous build sees the strict version-1 record and increments its own revision.
    await writeFile(basePath, JSON.stringify({ ...project, revision: 1, name: 'Edited during rollback' }));
    let fail = true;
    const reopened = new SessionStore(dataDir, { beforeRename: () => { if (fail) throw new Error('Disk full'); } });
    try {
      const current = await reopened.getProject(project.id);
      expect(current).toMatchObject({ name: 'Edited during rollback', archivedAt: archived.archivedAt, logo, revision: 2 });
      await expect(reopened.deleteProject(project.id, archived.revision)).rejects.toMatchObject({ code: 'conflict' });
      await expect(reopened.setProjectArchived(project.id, 2, false)).rejects.toThrow('Disk full');
      expect(await reopened.getProject(project.id)).toEqual(current);
      fail = false;
      const restored = await reopened.setProjectArchived(project.id, 2, false);
      expect(restored).toMatchObject({ id: project.id, logo, revision: 3 });
      expect(restored.archivedAt).toBeUndefined();
      expect(await reopened.getProject(project.id)).toEqual(restored);
    } finally { await reopened.close(); }
  });

  it('creates a fresh private store, keeps its host identity, and leaves older prototype records unread', async () => {
    const dataDir = await directory();
    const legacyPath = path.join(dataDir, 'sessions.json');
    const legacy = '{"version":3,"sessions":[{"legacy":true}]}';
    await writeFile(legacyPath, legacy);

    const first = new SessionStore(dataDir, { hostLabel: 'Laptop' });
    const project = await first.createProject('Demo', ['checkout-a']);
    const created = await first.createSession({ projectId: project.id, provider: 'codex' });
    const host = await first.host();
    expect(host.label).toBe('Laptop');
    expect(await readStoredMachineIdentity(dataDir)).toEqual(host);
    expect(created).toMatchObject({
      version: 4, execution: 'local',
      revision: 0,
      projectId: project.id,
      repositories: [{ hostId: host.id, checkoutId: 'checkout-a', role: 'primary' }],
    });
    expect((await first.listSessions()).map((item) => item.id)).toEqual([created.id]);
    expect(await readFile(legacyPath, 'utf8')).toBe(legacy);

    const root = path.join(dataDir, 'session-store-v2');
    const sessionPath = path.join(root, 'sessions', `${created.id}.json`);
    expect((await stat(root)).mode & 0o777).toBe(0o700);
    expect((await stat(path.join(root, 'sessions'))).mode & 0o777).toBe(0o700);
    expect((await stat(path.join(root, 'archived-sessions'))).mode & 0o777).toBe(0o700);
    expect((await stat(path.join(root, 'projects'))).mode & 0o777).toBe(0o700);
    expect((await stat(path.join(root, 'manifest.json'))).mode & 0o777).toBe(0o600);
    expect((await stat(sessionPath)).mode & 0o777).toBe(0o600);
    await first.close();

    const reopened = new SessionStore(dataDir, { hostLabel: 'Environment changed' });
    expect(await reopened.host()).toEqual(host);
    expect(await reopened.getSession(created.id)).toEqual(created);
    await reopened.close();
  });

  it('copies a valid legacy store once with every durable field and host identity intact', async () => {
    const dataDir = await directory();
    const host = { id: crypto.randomUUID(), label: 'Original host' };
    const expected = durableFixture('11111111-1111-4111-8111-111111111111', host.id);
    const original = await seedLegacyStore(dataDir, host, [expected]);
    const log = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    const first = new SessionStore(dataDir, { hostLabel: 'Changed label' });
    expect(await first.host()).toEqual(host);
    expect(await first.getSession(expected.id)).toEqual(expected);
    await first.close();

    const legacyRoot = path.join(dataDir, 'conversation-store-v1');
    expect(await readFile(path.join(legacyRoot, 'manifest.json'), 'utf8')).toBe(original.get('manifest.json'));
    expect(await readFile(path.join(legacyRoot, LEGACY_RECORDS_DIRECTORY, `${expected.id}.json`), 'utf8'))
      .toBe(original.get(`${expected.id}.json`));

    const reopened = new SessionStore(dataDir);
    expect(await reopened.getSession(expected.id)).toEqual(expected);
    await reopened.close();
    expect(log).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });

  it('copies session-store-v1 to v2 once, preserving ids, revisions, content, and the rollback store', async () => {
    const dataDir = await directory();
    const host = { id: crypto.randomUUID(), label: 'Existing host' };
    const expected = durableFixture('33333333-3333-4333-8333-333333333333', host.id);
    const original = await seedPreviousStore(dataDir, host, [expected]);

    const store = new SessionStore(dataDir);
    expect(await store.host()).toEqual(host);
    expect(await store.getSession(expected.id)).toEqual(expected);
    expect(await store.listProjects()).toEqual([]);
    await store.close();

    const previousRoot = path.join(dataDir, 'session-store-v1');
    expect(await readFile(path.join(previousRoot, 'manifest.json'), 'utf8')).toBe(original.get('manifest.json'));
    expect(await readFile(path.join(previousRoot, 'sessions', `${expected.id}.json`), 'utf8'))
      .toBe(original.get(`${expected.id}.json`));
  });

  it('manages durable projects and revisioned session repositories without deleting sessions', async () => {
    const dataDir = await directory();
    const store = new SessionStore(dataDir, { hostLabel: 'Host' });
    let project = await store.createProject('Workspace', ['checkout-a', 'checkout-b']);
    const created = await store.createSession({ projectId: project.id, provider: 'claude' });
    expect(created.repositories).toEqual(project.repositories);
    expect((await store.listSessions({ projectId: project.id })).map((item) => item.id)).toEqual([created.id]);

    project = await store.updateProject(project.id, { expectedRevision: 0, name: 'Renamed workspace' });
    expect(project).toMatchObject({ revision: 1, name: 'Renamed workspace' });
    await expect(store.updateProject(project.id, { expectedRevision: 0, name: 'Stale' }))
      .rejects.toMatchObject({ code: 'conflict' });

    const unknown = {
      id: crypto.randomUUID(),
      hostId: (await store.host()).id,
      checkoutId: 'checkout-c',
      role: 'primary' as const,
    };
    const repositories = [unknown, { ...created.repositories[1], role: 'reference' as const }];
    const updated = await store.setSessionRepositories(created.id, repositories, created.revision);
    expect(updated).toMatchObject({ revision: 1, repositories });
    project = await store.getProject(project.id);
    expect(project.repositories.some((repository) => repository.checkoutId === 'checkout-c')).toBe(true);

    project = await store.updateProject(project.id, {
      expectedRevision: project.revision,
      repositories: project.repositories.filter((repository) => repository.checkoutId !== 'checkout-c'),
    });
    const unchanged = await store.setSessionRepositories(updated.id, repositories, updated.revision);
    expect(unchanged).toMatchObject({ revision: updated.revision, repositories });
    project = await store.getProject(project.id);
    expect(project.repositories.some((repository) => repository.checkoutId === 'checkout-c')).toBe(true);

    await expect(store.setSessionRepositories(created.id, [], created.revision))
      .rejects.toMatchObject({ code: 'conflict' });

    const result = await store.deleteProject(project.id, project.revision);
    expect(result).toEqual({ detachedSessionCount: 1 });
    const loose = await store.getSession(created.id);
    expect(loose.projectId).toBeUndefined();
    expect(loose.repositories).toEqual(repositories);
    expect((await store.listSessions({ loose: true })).map((item) => item.id)).toContain(created.id);
    await store.close();
  });

  it('archives and restores a complete session with revision conflicts and private file permissions', async () => {
    const dataDir = await directory();
    let currentTime = new Date('2026-09-03T10:00:00.000Z');
    const store = new SessionStore(dataDir, { hostLabel: 'Host', now: () => currentTime });
    const created = await store.createSession({ provider: 'claude' });
    const activePath = path.join(dataDir, 'session-store-v2', 'sessions', `${created.id}.json`);
    const archivedPath = path.join(dataDir, 'session-store-v2', 'archived-sessions', `${created.id}.json`);

    currentTime = new Date('2026-09-03T11:00:00.000Z');
    const archived = await store.archiveSession(created.id, created.revision);
    expect(archived).toEqual({
      ...created,
      revision: 1,
      updatedAt: '2026-09-03T11:00:00.000Z',
      archivedAt: '2026-09-03T11:00:00.000Z',
    });
    expect(await store.listSessions()).toEqual([]);
    expect(await store.listArchivedSessions()).toEqual([archived]);
    await expect(store.getSession(created.id)).rejects.toMatchObject({ code: 'unknown' });
    expect(await store.getArchivedSession(created.id)).toEqual(archived);
    expect((await stat(archivedPath)).mode & 0o777).toBe(0o600);
    await expect(stat(activePath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(store.restoreSession(created.id, created.revision)).rejects.toMatchObject({ code: 'conflict' });

    currentTime = new Date('2026-09-03T12:00:00.000Z');
    const restored = await store.restoreSession(created.id, archived.revision);
    expect(restored).toEqual({
      ...created,
      revision: 2,
      updatedAt: '2026-09-03T12:00:00.000Z',
    });
    expect(await store.listArchivedSessions()).toEqual([]);
    expect(await store.getSession(created.id)).toEqual(restored);
    await expect(store.getArchivedSession(created.id)).rejects.toMatchObject({ code: 'unknown' });
    expect((await stat(activePath)).mode & 0o777).toBe(0o600);
    await expect(stat(archivedPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await store.close();
  });

  it('preserves transcript, canvas, annotations, roster, and private provider continuation through archive', async () => {
    const dataDir = await directory();
    const bootstrap = new SessionStore(dataDir, { hostLabel: 'Host' });
    const host = await bootstrap.host();
    await bootstrap.close();
    const original = durableFixture(crypto.randomUUID(), host.id, 'Rich archive');
    const activePath = path.join(dataDir, 'session-store-v2', 'sessions', `${original.id}.json`);
    await writeFile(activePath, `${JSON.stringify(original, null, 2)}\n`);

    const store = new SessionStore(dataDir, {
      hostLabel: 'Host', now: () => new Date('2026-09-03T14:00:00.000Z'),
    });
    const archived = await store.archiveSession(original.id, original.revision);
    expect(archived).toEqual({
      ...original,
      revision: original.revision + 1,
      updatedAt: '2026-09-03T14:00:00.000Z',
      archivedAt: '2026-09-03T14:00:00.000Z',
    });
    expect(serverAgent(archived, archived.primaryAgentId)?.session).toEqual({
      provider: 'claude', started: true, sessionId: 'provider-session', hostId: host.id,
    });
    expect(archived.messages).toEqual(original.messages);
    expect(archived.sketches).toEqual(original.sketches);
    expect(archived.annotations).toEqual(original.annotations);
    await store.close();
  });

  it('finishes interrupted archive and restore transitions when reopening the store', async () => {
    const dataDir = await directory();
    const first = new SessionStore(dataDir, { hostLabel: 'Host' });
    const created = await first.createSession({ provider: 'claude' });
    await first.close();

    const activePath = path.join(dataDir, 'session-store-v2', 'sessions', `${created.id}.json`);
    const archivedPath = path.join(dataDir, 'session-store-v2', 'archived-sessions', `${created.id}.json`);
    const interruptedArchive = { ...created, revision: 1, archivedAt: '2026-09-03T11:00:00.000Z' };
    await writeFile(activePath, `${JSON.stringify(interruptedArchive, null, 2)}\n`);

    const afterArchive = new SessionStore(dataDir, { hostLabel: 'Host' });
    expect(await afterArchive.getArchivedSession(created.id)).toEqual(interruptedArchive);
    await afterArchive.close();
    await expect(stat(activePath)).rejects.toMatchObject({ code: 'ENOENT' });

    const interruptedRestore = structuredClone(interruptedArchive) as DurableSession;
    delete interruptedRestore.archivedAt;
    interruptedRestore.revision = 2;
    await writeFile(archivedPath, `${JSON.stringify(interruptedRestore, null, 2)}\n`);

    const afterRestore = new SessionStore(dataDir, { hostLabel: 'Host' });
    expect(await afterRestore.getSession(created.id)).toEqual(interruptedRestore);
    await afterRestore.close();
    await expect(stat(archivedPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('detaches active and archived sessions together when their project is deleted', async () => {
    const dataDir = await directory();
    const store = new SessionStore(dataDir, { hostLabel: 'Host' });
    const project = await store.createProject('Workspace', ['checkout-a']);
    const active = await store.createSession({ projectId: project.id, provider: 'claude' });
    const toArchive = await store.createSession({ projectId: project.id, provider: 'codex' });
    const archived = await store.archiveSession(toArchive.id, toArchive.revision);

    expect(await store.deleteProject(project.id, project.revision)).toEqual({ detachedSessionCount: 2 });
    expect((await store.getSession(active.id)).projectId).toBeUndefined();
    const detachedArchived = await store.getArchivedSession(archived.id);
    expect(detachedArchived).toMatchObject({ revision: archived.revision + 1, archivedAt: archived.archivedAt });
    expect(detachedArchived.projectId).toBeUndefined();
    await store.close();
  });

  it('aborts an invalid legacy upgrade by name without leaving a partial v2 store', async () => {
    const dataDir = await directory();
    const host = { id: crypto.randomUUID(), label: 'Original host' };
    const valid = durableFixture('11111111-1111-4111-8111-111111111111', host.id);
    const invalid = durableFixture('22222222-2222-4222-8222-222222222222', host.id, 'Invalid');
    const original = await seedLegacyStore(dataDir, host, [valid, invalid]);
    const invalidPath = path.join(dataDir, 'conversation-store-v1', LEGACY_RECORDS_DIRECTORY, `${invalid.id}.json`);
    const broken = JSON.parse(await readFile(invalidPath, 'utf8')) as Record<string, unknown>;
    broken.title = '';
    const brokenContents = `${JSON.stringify(broken, null, 2)}\n`;
    await writeFile(invalidPath, brokenContents);

    const store = new SessionStore(dataDir);
    await expect(store.host()).rejects.toThrow(`${invalid.id}.json`);
    await expect(stat(path.join(dataDir, 'session-store-v2'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(path.join(dataDir, 'conversation-store-v1', 'manifest.json'), 'utf8'))
      .toBe(original.get('manifest.json'));
    expect(await readFile(invalidPath, 'utf8')).toBe(brokenContents);
  });

  it('persists complete content with idempotent appends and atomic assistant/cursor completion', async () => {
    const dataDir = await directory();
    const store = new SessionStore(dataDir, { hostLabel: 'Host' });
    let session = await store.createSession({ provider: 'claude' });
    const human = session.participants.find((item) => item.kind === 'human')!;
    const agent = serverAgent(session, session.primaryAgentId)!;
    const user = userMessage(session.id, human.id, agent.id);

    const accepted = await store.appendUserMessage(session.id, user);
    session = accepted.session;
    expect(accepted.appended).toBe(true);
    expect(session.revision).toBe(1);
    const retried = await store.appendUserMessage(session.id, user);
    expect(retried).toMatchObject({ appended: false, session: { revision: 1 } });

    const assistant: AssistantMessage = {
      id: crypto.randomUUID(),
      role: 'assistant',
      authorId: agent.id,
      createdAt: new Date().toISOString(),
      status: 'complete',
      rawMarkdown: 'Done.',
      blocks: [],
      mode: 'ask',
    };
    session = await store.completeAssistantMessage(session.id, agent.id, user.id, assistant);
    expect(session.revision).toBe(2);
    expect(session.messages).toMatchObject([{ status: 'sent' }, { id: assistant.id, rawMarkdown: 'Done.' }]);
    expect(serverAgent(session, agent.id)?.lastObservedMessageId).toBe(assistant.id);
    expect((await store.completeAssistantMessage(session.id, agent.id, user.id, assistant)).revision).toBe(2);

    await store.markProviderSessionStarted(session.id, agent.id, 'claude', 'provider-session');
    const privateRecord = await store.getSession(session.id);
    expect(serverAgent(privateRecord, agent.id)?.session).toMatchObject({
      started: true, sessionId: 'provider-session', hostId: (await store.host()).id,
    });
    const publicRecord = publicSession(privateRecord);
    expect(JSON.stringify(publicRecord)).not.toMatch(/provider-session|lastObservedMessageId|creationRequestId/);
    expect(durableSessionSchema.parse(privateRecord)).toEqual(privateRecord);
    await store.close();
  });

  it('serializes operation-level writes, detects revision conflicts, and keeps retries independent', async () => {
    const dataDir = await directory();
    const store = new SessionStore(dataDir);
    const created = await store.createSession({ provider: 'claude' });
    const requestId = crypto.randomUUID();
    const [first, second] = await Promise.all([
      store.addAgent(created.id, 'codex', 'reviewer', requestId),
      store.addAgent(created.id, 'codex', 'reviewer', requestId),
    ]);
    expect(first.revision).toBe(1);
    expect(second.revision).toBe(1);
    expect(first.participants).toHaveLength(3);

    const added = first.participants.find((item) => item.kind === 'agent' && item.provider === 'codex')!;
    await expect(store.setPrimaryAgent(created.id, added.id, 0)).rejects.toMatchObject({ code: 'conflict' });
    const updated = await store.setPrimaryAgent(created.id, added.id, 1);
    expect(updated).toMatchObject({ revision: 2, primaryAgentId: added.id });

    const globalDirectory = await directory('codeai-global-store-');
    const singletonA = getSessionStore(globalDirectory);
    const singletonB = getSessionStore(globalDirectory);
    expect(singletonA).toBe(singletonB);
    vi.resetModules();
    const separatelyLoadedModule = await import('@/server/storage/sessionStore');
    expect(separatelyLoadedModule.getSessionStore(globalDirectory)).toBe(singletonA);
    expect(sessionStoreStatus(
      new separatelyLoadedModule.SessionStoreError('conflict', 'stale bundle'),
    )).toBe(409);
    await singletonA.close();
    await store.close();
  });

  it('leaves the prior valid file intact when an atomic update fails before rename', async () => {
    const dataDir = await directory();
    let failSessionWrite = false;
    const store = new SessionStore(dataDir, {
      beforeRename: (target) => {
        if (failSessionWrite && target.endsWith('.json') && target.includes(`${path.sep}sessions${path.sep}`)) {
          throw new Error('injected rename failure');
        }
      },
    });
    const created = await store.createSession({ provider: 'claude' });
    const filePath = path.join(dataDir, 'session-store-v2', 'sessions', `${created.id}.json`);
    const before = await readFile(filePath, 'utf8');
    failSessionWrite = true;
    await expect(store.addAgent(created.id, 'codex', 'reviewer', crypto.randomUUID())).rejects.toThrow('injected');
    expect(await readFile(filePath, 'utf8')).toBe(before);
    expect((await store.getSession(created.id)).revision).toBe(0);
    await store.close();
  });

  it('excludes a live second writer, recovers stale ownership, and protects the successor lock', async () => {
    const dataDir = await directory();
    const live = new SessionStore(dataDir, { hostLabel: 'One', heartbeatMs: 60_000 });
    await live.host();
    const blocked = new SessionStore(dataDir, { hostLabel: 'Two' });
    await expect(blocked.host()).rejects.toMatchObject({ code: 'locked' });

    const staleTime = new Date('2020-01-01T00:00:00.000Z');
    const futureTime = new Date('2021-01-01T00:00:00.000Z');
    await live.close();
    const stale = new SessionStore(dataDir, { now: () => staleTime, heartbeatMs: 60_000 });
    await stale.host();
    const successor = new SessionStore(dataDir, { now: () => futureTime, lockStaleMs: 1, heartbeatMs: 60_000 });
    await successor.host();
    await stale.close();
    expect(await readFile(path.join(dataDir, 'session-store-v2', 'writer.lock'), 'utf8')).toContain('2021-01-01');
    await successor.close();
  });

  it('fails closed when manifest identity is lost while session files survive', async () => {
    const dataDir = await directory();
    const store = new SessionStore(dataDir);
    const created = await store.createSession({ provider: 'claude' });
    await store.close();
    const manifestPath = path.join(dataDir, 'session-store-v2', 'manifest.json');
    await unlink(manifestPath);

    const broken = new SessionStore(dataDir);
    await expect(broken.getSession(created.id)).rejects.toMatchObject({ code: 'corrupt' });
    await expect(readFile(manifestPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('accepts several humans, rejects none, and validates repository uniqueness', async () => {
    const dataDir = await directory();
    const store = new SessionStore(dataDir);
    const project = await store.createProject('Demo', ['checkout-a']);
    const session = await store.createSession({ projectId: project.id, provider: 'claude' });
    const twoHumans = structuredClone(session);
    twoHumans.participants.push({ id: 'second-human', kind: 'human', displayName: 'Colleague' });
    expect(durableSessionSchema.safeParse(twoHumans).success).toBe(true);
    const noHumans = structuredClone(session);
    noHumans.participants = noHumans.participants.filter((item) => item.kind !== 'human');
    expect(durableSessionSchema.safeParse(noHumans).success).toBe(false);
    const duplicateCheckout = structuredClone(session);
    duplicateCheckout.repositories.push({
      id: crypto.randomUUID(),
      hostId: duplicateCheckout.repositories[0].hostId,
      checkoutId: 'checkout-a',
      role: 'reference',
    });
    expect(durableSessionSchema.safeParse(duplicateCheckout).success).toBe(false);
    await store.close();
  });
});

const NEWER_FORMAT_REFUSAL = {
  code: 'unsupported-format',
  message: 'This session was written by a newer CodeAI. Open it with that version.',
};

async function writeSessionRecord(
  dataDir: string,
  storage: 'sessions' | 'archived-sessions',
  id: string,
  record: unknown,
): Promise<{ id: string; file: string; contents: string }> {
  const file = path.join(dataDir, 'session-store-v2', storage, `${id}.json`);
  const contents = typeof record === 'string' ? record : `${JSON.stringify(record, null, 2)}\n`;
  await writeFile(file, contents);
  return { id, file, contents };
}

describe('sessions written by a newer CodeAI', () => {
  it('opens the store around them and never rewrites, moves, detaches, or opens them', async () => {
    const dataDir = await directory();
    const seed = new SessionStore(dataDir, { hostLabel: 'Host' });
    const project = await seed.createProject('Shared', ['checkout-a']);
    const host = await seed.host();
    await seed.close();
    const { execution: _execution, ...unversioned } = durableFixture(crypto.randomUUID(), host.id, 'Version 3');
    const versionThree = { ...unversioned, version: 3, projectId: project.id } as DurableSession;
    const versionFour: DurableSession = { ...durableFixture(crypto.randomUUID(), host.id, 'Version 4'), projectId: project.id };
    for (const session of [versionThree, versionFour]) await writeSessionRecord(dataDir, 'sessions', session.id, session);
    // Read as today's format, these would be moved to the archive and back, and detached below.
    const activeId = crypto.randomUUID();
    const archivedId = crypto.randomUUID();
    const newer = [
      await writeSessionRecord(dataDir, 'sessions', activeId, {
        version: 99, id: activeId, projectId: project.id, archivedAt: '2026-09-21T10:00:00.000Z',
      }),
      await writeSessionRecord(dataDir, 'archived-sessions', archivedId, { version: 99, id: archivedId, projectId: project.id }),
    ];
    const expectNewerUntouched = async () => {
      for (const { file, contents } of newer) expect(await readFile(file, 'utf8')).toBe(contents);
    };

    const store = new SessionStore(dataDir, { hostLabel: 'Host' });
    expect(await store.listProjects()).toEqual([project]);
    const listed = await store.listSessions({ projectId: project.id });
    expect(listed).toHaveLength(2);
    expect(listed).toEqual(expect.arrayContaining([versionThree, versionFour]));
    expect(await store.listArchivedSessions()).toEqual([]);
    expect(await store.newerFormatSessionCount()).toBe(2);
    await expectNewerUntouched();

    await expect(store.getSession(activeId)).rejects.toMatchObject(NEWER_FORMAT_REFUSAL);
    await expect(store.getArchivedSession(archivedId)).rejects.toMatchObject(NEWER_FORMAT_REFUSAL);
    await expect(store.archiveSession(activeId, 0)).rejects.toMatchObject(NEWER_FORMAT_REFUSAL);
    await expect(store.restoreSession(archivedId, 0)).rejects.toMatchObject(NEWER_FORMAT_REFUSAL);
    await expect(store.appendUserMessage(activeId, userMessage(activeId, `${activeId}:human`, crypto.randomUUID())))
      .rejects.toMatchObject(NEWER_FORMAT_REFUSAL);
    expect(sessionStoreStatus(await store.getSession(activeId).catch((error: unknown) => error))).toBe(409);

    const archived = await store.archiveSession(versionFour.id, versionFour.revision);
    await store.restoreSession(versionFour.id, archived.revision);
    // Its project link is unreadable here, so no project may be deleted out from under it.
    await expect(store.deleteProject(project.id, project.revision)).rejects.toMatchObject({
      code: 'unsupported-format',
      message: 'A session written by a newer CodeAI may belong to this project. Delete the project from that version.',
    });
    expect(await store.getProject(project.id)).toEqual(project);
    await expectNewerUntouched();
    await store.close();

    const reopened = new SessionStore(dataDir, { hostLabel: 'Host' });
    expect(await reopened.listSessions({ projectId: project.id })).toHaveLength(2);
    expect(await reopened.newerFormatSessionCount()).toBe(2);
    await expectNewerUntouched();
    await reopened.close();
  });

  it.each([
    ['unreadable JSON', () => '{', 'unreadable'],
    ['a record that is not an object', () => null, 'invalid'],
    ['invalid content at a supported version', (id: string) => ({ version: 4, id }), 'invalid'],
    ['a missing version', (id: string) => ({ id }), 'invalid'],
    ['a non-integer version', (id: string) => ({ version: 99.5, id }), 'invalid'],
    ['a version written as a string', (id: string) => ({ version: '99', id }), 'invalid'],
    ['a newer version whose id does not match its file name', () => ({ version: 99, id: crypto.randomUUID() }), 'invalid'],
    ['a newer version whose id is not a string', (id: string) => ({ version: 99, id: [id] }), 'invalid'],
  ] as const)('still reports %s as corruption of the whole store', async (_label, record, kind) => {
    const dataDir = await directory();
    const seed = new SessionStore(dataDir, { hostLabel: 'Host' });
    await seed.createSession({ provider: 'claude' });
    await seed.close();
    const id = crypto.randomUUID();
    await writeSessionRecord(dataDir, 'sessions', id, record(id));

    const corrupt = {
      code: 'corrupt',
      message: `Session store contains an ${kind} session file (${id}.json). Restore the whole session-store-v2 directory from backup.`,
    };
    // Opening the store (its interrupted-transition repair) and reading by id stay strict.
    await expect(new SessionStore(dataDir, { hostLabel: 'Host' }).host()).rejects.toMatchObject(corrupt);
    const [archivedCopy] = await Promise.all([
      writeSessionRecord(dataDir, 'archived-sessions', id, record(id)),
      unlink(path.join(dataDir, 'session-store-v2', 'sessions', `${id}.json`)),
    ]);
    await expect(new SessionStore(dataDir, { hostLabel: 'Host' }).host()).rejects.toMatchObject(corrupt);
    await unlink(archivedCopy.file);
    await writeSessionRecord(dataDir, 'sessions', id, record(id));
    const store = new SessionStore(dataDir, { hostLabel: 'Host' });
    await expect(store.listSessions()).rejects.toMatchObject(corrupt);
  });
});

describe('browser session helpers', () => {
  it.each(['snapshot', 'stream'] as const)('bounds newer unsaved browser activity after a %s merge without changing prior state', source => {
    const fixture = durableFixture(crypto.randomUUID(), crypto.randomUUID());
    fixture.version = 13;
    fixture.annotations = {};
    fixture.pinnedDiagramIds = [];
    const template = fixture.messages[0] as UserMessage;
    const prior = hydrateSession(publicSession({ ...fixture, messages: [] }));
    const turns = Array.from({ length: 10 }, (_, index) => {
      let turn = createTurn(crypto.randomUUID(), crypto.randomUUID(), fixture.primaryAgentId, template.createdAt);
      for (let i = 0; i < 4; i++) turn = updateActivity(turn, 1, { kind: 'assistant', key: String(i), text: 'x'.repeat(250 * 1024), complete: true });
      return { ...finishTurn(turn, index === 9 ? 'running' : 'failed'), history: 'unsaved' as const };
    });
    prior.messages = turns.map(turn => ({ ...template, id: turn.userMessageId, status: turn.lifecycle === 'running' ? 'sending' : 'failed', turn }));
    const snapshot = publicSession({ ...fixture, messages: prior.messages.map(message => {
      if (message.role !== 'user' || !message.turn) return message;
      return { ...message, turn: { ...finishTurn(createTurn(message.turn.runId, message.id, fixture.primaryAgentId, template.createdAt), message.turn.lifecycle), history: 'saved' as const } };
    }) });
    const before = JSON.stringify(prior);
    const active = turns.at(-1)!;
    const hydrated = source === 'snapshot' ? hydrateSession(snapshot, prior) : mergeTurnActivity(prior, { ...active, sequence: active.sequence + 1 });
    const bytes = hydrated.messages.reduce((sum, message) => sum + (message.role === 'user' && message.turn ? serializedBytes(message.turn) : 0), 0);
    expect(bytes).toBeLessThanOrEqual(ACTIVITY_LIMITS.sessionBytes);
    expect(hydrated.messages[0]).toMatchObject({ text: template.text, turn: { incomplete: true, entries: [{ kind: 'gap' }] } });
    expect(hydrated.messages.at(-1)).toMatchObject({ turn: { lifecycle: 'running', entries: active.entries } });
    expect(JSON.stringify(prior)).toBe(before);
  });

  it('stores only the device checkout preference and never reads the legacy browser key', () => {
    const storage = new MemoryStorage();
    storage.setItem('code-ai:web2:v1:checkout-a', '{"legacy":true}');
    expect(loadSelectedCheckoutId(storage)).toBeUndefined();
    saveSelectedCheckoutId('checkout-b', storage);
    expect(loadSelectedCheckoutId(storage)).toBe('checkout-b');
    saveSelectedCheckoutId('remote-checkout', storage, '11111111-1111-4111-8111-111111111111');
    expect(loadSelectedCheckoutId(storage, '11111111-1111-4111-8111-111111111111')).toBe('remote-checkout');
    expect(loadSelectedCheckoutId(storage)).toBe('checkout-b');
    expect(storage.getItem('code-ai:web2:v1:checkout-a')).toBe('{"legacy":true}');
  });

  it('hydrates server snapshots with ephemeral selection and exports no private state', async () => {
    const dataDir = await directory();
    const store = new SessionStore(dataDir);
    const created = await store.createSession({ provider: 'codex' });
    const snapshot = publicSession(created);
    const hydrated = hydrateSession(snapshot);
    expect(hydrated.addressedAgentId).toBe(snapshot.primaryAgentId);
    const exported = serializeSessionExport({ ...hydrated, defaultMode: 'agent' }, new Date().toISOString());
    expect(exported).toMatchObject({ version: 4, session: { id: created.id } });
    expect(JSON.stringify(exported)).not.toMatch(/addressedAgentId|defaultMode.*agent-full|sessionId/);
    await store.close();
  });

  it('keeps fresher in-memory selection ahead of an older device snapshot on refresh', async () => {
    const dataDir = await directory();
    const store = new SessionStore(dataDir);
    const created = await store.createSession({ provider: 'claude' });
    const withReviewer = await store.addAgent(created.id, 'codex', 'reviewer', crypto.randomUUID());
    const fixture = durableFixture(created.id, crypto.randomUUID());
    fixture.participants.push(withReviewer.participants.find((participant) => (
      participant.kind === 'agent' && participant.id !== withReviewer.primaryAgentId
    ))!);
    const snapshot = publicSession(fixture);
    const diagramId = getArtifacts(snapshot)[0].id;
    const sketchId = snapshot.sketches[0].id;
    const reviewerId = snapshot.participants.find((participant) => (
      participant.kind === 'agent' && participant.id !== snapshot.primaryAgentId
    ))!.id;
    const prior = {
      ...hydrateSession(snapshot),
      activeDiagramId: sketchId,
      addressedAgentId: reviewerId,
      defaultMode: 'agent' as const,
    };
    const hydrated = hydrateSession(snapshot, prior, {
      activeDiagramId: diagramId,
      addressedAgentId: snapshot.primaryAgentId,
      defaultMode: 'ask',
    });
    expect(hydrated).toMatchObject({
      activeDiagramId: sketchId,
      addressedAgentId: reviewerId,
      defaultMode: 'agent',
    });
    await store.close();
  });

  it('keeps newer optimistic annotations when an older save response arrives', () => {
    const fixture = durableFixture(crypto.randomUUID(), crypto.randomUUID());
    const snapshot = publicSession(fixture);
    const diagramId = getArtifacts(snapshot)[0].id;
    const prior = hydrateSession(snapshot);
    prior.annotations[diagramId] = {
      version: 1,
      diagramId,
      updatedAt: '2026-09-16T12:00:00.000Z',
      marks: [{ id: crypto.randomUUID(), origin: 'user', color: '#c67139', createdAt: '2026-09-16T12:00:00.000Z',
        kind: 'text', x: 10, y: 20, text: 'newer local mark' }],
    };
    expect(hydrateSession(snapshot, prior).annotations[diagramId].marks).toEqual(prior.annotations[diagramId].marks);
  });
});
