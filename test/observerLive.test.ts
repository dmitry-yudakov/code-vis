import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/observer/live/route';
import { getDeviceAuthStore } from '@/server/devices/deviceAuthStore';
import { readNdjson } from '@/features/conversation/ndjson';
import type { ObserverLiveEvent } from '@/shared/observer';
import type { ArenaSnapshot } from '@/shared/types';

const mocks = vi.hoisted(() => ({ spawn: vi.fn(), snapshot: vi.fn(), ask: vi.fn() }));
vi.mock('node:child_process', async load => ({ ...(await load<typeof import('node:child_process')>()), spawn: mocks.spawn }));
vi.mock('@/server/observer/observerService', () => ({ observerSnapshot: mocks.snapshot, askObserver: mocks.ask }));

const machineId = '2888deba-290b-4ca1-9854-8be0e879d849';
const sessionId = 'bbc1f926-cc51-4409-8ac3-fe9eaa50cc23';
const threadId = 'observer-live-thread';
const sdp = 'v=0\r\n';
let dataDir: string;
let credential: string;
let deviceId: string;

function request(sdpOffer = sdp) {
  return new Request('https://codeai.test/api/observer/live', { method: 'POST', body: JSON.stringify({ sdp: sdpOffer }),
    headers: { 'Content-Type': 'application/json', Origin: 'https://codeai.test',
      'x-codeai-internal-transport': 'observer-live-test', Cookie: `__Host-codeai-device=${credential}` } });
}

function codex(account = 'chatgpt') {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(), stdin: new PassThrough(), kill: vi.fn(() => { child.emit('close'); return true; }),
  });
  const sent: Record<string, any>[] = [];
  const send = (message: object) => child.stdout.write(`${JSON.stringify(message)}\n`);
  const handoff = (id: string, text: string) => send({ method: 'thread/realtime/itemAdded', params: {
    threadId, item: { type: 'handoff_request', handoff_id: id, input_transcript: text },
  } });
  mocks.spawn.mockImplementation((_bin, _args, { cwd }) => {
    child.stdin.on('data', (chunk: Buffer) => {
      const rpc = JSON.parse(chunk.toString()); sent.push(rpc);
      if (rpc.id === undefined || !rpc.method) return;
      const result = rpc.method === 'account/read' ? { account: { type: account } }
        : ['mcpServerStatus/list', 'hooks/list', 'skills/list'].includes(rpc.method) ? { data: [] }
        : rpc.method === 'thread/start' ? {
          thread: { id: threadId }, cwd, approvalPolicy: 'never', sandbox: { type: 'readOnly', networkAccess: false }, instructionSources: [],
        } : {};
      send({ id: rpc.id, result });
      if (rpc.method === 'thread/realtime/start') send({ method: 'thread/realtime/sdp', params: { threadId, sdp } });
      if (rpc.method === 'thread/realtime/stop') child.emit('close');
    });
    return child;
  });
  return { child, sent, send, handoff };
}

const preview = { proposal: { machineId, sessionId, text: 'Continue on the same branch.' } };

describe('Observer Live route and App Server', () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    dataDir = await mkdtemp(path.join(tmpdir(), 'observer-live-test-'));
    vi.stubEnv('CODEAI_REMOTE_ACCESS', 'paired'); vi.stubEnv('CODEAI_PUBLIC_ORIGIN', 'https://codeai.test');
    vi.stubEnv('CODEAI_ADDITIONAL_ORIGINS', ''); vi.stubEnv('CODEAI_WEB2_ADDITIONAL_ORIGINS', ''); vi.stubEnv('CODEAI_DATA_DIR', dataDir);
    vi.stubEnv('OPENAI_API_KEY', 'test-api-key');
    (globalThis as typeof globalThis & { __codeaiInternalTlsMarker?: string }).__codeaiInternalTlsMarker = 'observer-live-test';
    const store = getDeviceAuthStore(dataDir); const challenge = await store.issuePairingCode();
    const paired = await store.pair(challenge.code, 'Live device');
    credential = paired.credential;
    deviceId = paired.device.id;
    mocks.snapshot.mockResolvedValue({ machines: [{
      machine: { id: machineId, state: 'online', kind: 'local', label: 'Test machine' },
      projects: [], runs: { active: [] }, sessions: [{ id: sessionId, title: 'Test session' }],
    }] } as unknown as ArenaSnapshot);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('requires a paired device and a bounded SDP offer before spawning a process', async () => {
    const anonymous = request(); anonymous.headers.delete('Cookie');
    expect((await POST(anonymous)).status).toBe(401);
    const foreign = request(); foreign.headers.set('Origin', 'https://other.test');
    expect((await POST(foreign)).status).toBe(403);
    expect((await POST(request('invalid'))).status).toBe(400);
    expect((await POST(request(sdp + 'a'.repeat(64 * 1024)))).status).toBe(400);
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('negotiates a signed-in call, reads workspace facts and emits one proposal per turn', async () => {
    const fake = codex();
    const response = await POST(request());
    const events = readNdjson<ObserverLiveEvent>(response);
    try {
      expect((await events.next()).value).toEqual({ type: 'ready', sdp });
      expect((await POST(request())).status).toBe(429);
      expect(fake.sent.find(entry => entry.method === 'thread/start')?.params).toMatchObject({
        ephemeral: true, sandbox: 'read-only', approvalPolicy: 'never',
      });
      expect(fake.sent.find(entry => entry.method === 'thread/realtime/start')?.params).toMatchObject({
        version: 'v3', includeStartupContext: false, clientManagedHandoffs: true, transport: { type: 'webrtc', sdp },
      });
      expect(mocks.spawn.mock.calls[0][2].env.OPENAI_API_KEY).toBeUndefined();
      fake.handoff('briefing-1', 'How many active sessions are there?');
      expect((await events.next()).value).toEqual({ type: 'message', role: 'user', text: 'How many active sessions are there?' });
      await vi.waitFor(() => expect(fake.sent.find(entry => entry.method === 'thread/realtime/appendSpeech')?.params.text).toContain('1 active session'));
      expect(mocks.ask).not.toHaveBeenCalled();
      mocks.ask.mockResolvedValueOnce({ ...preview, answer: 'Review that follow-up.' });
      fake.handoff('preview-1', 'Prepare a follow-up.');
      expect((await events.next()).value).toEqual({ type: 'message', role: 'user', text: 'Prepare a follow-up.' });
      expect((await events.next()).value).toEqual({ type: 'preview', preview });
      await vi.waitFor(() => expect(fake.sent.filter(entry => entry.method === 'thread/realtime/appendSpeech')).toHaveLength(2));
      fake.handoff('preview-1', 'Duplicate follow-up.');
      fake.send({ method: 'thread/realtime/transcript/done', params: { threadId, role: 'assistant', text: 'Review that follow-up.' } });
      expect((await events.next()).value).toEqual({ type: 'message', role: 'assistant', text: 'Review that follow-up.' });
      expect(mocks.ask).toHaveBeenCalledTimes(1);
      fake.send({ method: 'thread/realtime/closed', params: { threadId } });
      expect((await events.next()).value).toEqual({ type: 'closed' });
      expect(fake.sent.some(entry => entry.method === 'thread/realtime/stop')).toBe(true);
    } finally {
      await events.return(undefined);
    }
  });

  it('resolves an exact voice target without inference, leaving ambiguous requests unprepared', async () => {
    const fake = codex();
    const events = readNdjson<ObserverLiveEvent>(await POST(request()));
    expect((await events.next()).value).toEqual({ type: 'ready', sdp });
    const text = 'Prepare a follow-up for the Test session, saying Continue on the same branch.';
    fake.handoff('follow-up-1', text);
    expect((await events.next()).value).toEqual({ type: 'message', role: 'user', text });
    expect((await events.next()).value).toEqual({ type: 'preview', preview });
    await vi.waitFor(() => expect(fake.sent.find(entry => entry.method === 'thread/realtime/appendSpeech')?.params.text).toBe('Review the preview in CodeAI.'));
    const arena = await mocks.snapshot() as ArenaSnapshot;
    mocks.snapshot.mockResolvedValueOnce({ machines: [...arena.machines, ...arena.machines] });
    fake.handoff('follow-up-2', text);
    expect((await events.next()).value).toEqual({ type: 'message', role: 'user', text });
    await vi.waitFor(() => expect(fake.sent.find(entry => entry.params?.text?.startsWith('Which session did you mean?'))).toBeDefined());
    expect(mocks.ask).not.toHaveBeenCalled();
    fake.send({ method: 'thread/realtime/closed', params: { threadId } });
    expect((await events.next()).value).toEqual({ type: 'closed' });
  });

  it('marks a follow-up requested in Bulgarian for screen review even when the draft is English', async () => {
    const fake = codex();
    const events = readNdjson<ObserverLiveEvent>(await POST(request()));
    try {
      expect((await events.next()).value).toEqual({ type: 'ready', sdp });
      const text = 'Изпрати съобщение до Test session: Continue on the same branch.';
      mocks.ask.mockResolvedValueOnce({ ...preview, answer: 'Съобщението е готово за преглед.' });
      fake.handoff('bulgarian-follow-up', text);
      expect((await events.next()).value).toEqual({ type: 'message', role: 'user', text });
      expect((await events.next()).value).toEqual({ type: 'preview', preview: { ...preview, screenOnly: true } });
      await vi.waitFor(() => expect(fake.sent.find(entry => entry.method === 'thread/realtime/appendSpeech')?.params.text)
        .toBe('Review the preview in CodeAI.'));
    } finally {
      fake.send({ method: 'thread/realtime/closed', params: { threadId } });
      await events.next();
      await events.return(undefined);
    }
  });

  it('hands new-session requests to Observer and emits the setup action for review', async () => {
    const fake = codex();
    const events = readNdjson<ObserverLiveEvent>(await POST(request()));
    expect((await events.next()).value).toEqual({ type: 'ready', sdp });
    const question = 'Queue a new session in Test project.';
    const action = { kind: 'new-session', machineId, projectId: crypto.randomUUID(), launch: 'queue', text: 'Run tests.' };
    mocks.ask.mockResolvedValueOnce({ answer: 'Review the setup.', action });
    fake.handoff('new-session-1', question);
    expect((await events.next()).value).toEqual({ type: 'message', role: 'user', text: question });
    expect((await events.next()).value).toEqual({ type: 'preview', preview: { action } });
    expect(mocks.ask).toHaveBeenCalledWith(expect.objectContaining({ text: question }), expect.any(AbortSignal), expect.anything(), true);
    fake.send({ method: 'thread/realtime/closed', params: { threadId } });
    expect((await events.next()).value).toEqual({ type: 'closed' });
  });

  it('lets a later handoff supersede a pending proposal before it reaches the browser', async () => {
    const fake = codex();
    const events = readNdjson<ObserverLiveEvent>(await POST(request()));
    expect((await events.next()).value).toEqual({ type: 'ready', sdp });
    mocks.ask.mockImplementationOnce((_request, signal: AbortSignal) => new Promise(resolve => {
      signal.addEventListener('abort', () => resolve({ ...preview, answer: 'Old proposal' }), { once: true });
    }));
    fake.handoff('correction-1', 'Draft a follow-up.');
    expect((await events.next()).value).toEqual({ type: 'message', role: 'user', text: 'Draft a follow-up.' });
    fake.handoff('correction-2', 'What needs me?');
    expect((await events.next()).value).toEqual({ type: 'message', role: 'user', text: 'What needs me?' });
    await vi.waitFor(() => expect(fake.sent.find(entry => entry.method === 'thread/realtime/appendSpeech')?.params.text).toContain('No sessions'));
    fake.send({ method: 'thread/realtime/closed', params: { threadId } });
    expect((await events.next()).value).toEqual({ type: 'closed' });
  });

  it('rejects API-key accounts and releases admission for the next device', async () => {
    codex('apiKey');
    const response = await POST(request());
    const events = readNdjson<ObserverLiveEvent>(response);
    expect((await events.next()).value).toMatchObject({ type: 'error', error: expect.stringContaining('sign in with ChatGPT') });
    expect((await events.next()).value).toEqual({ type: 'closed' });
    const next = codex();
    const nextEvents = readNdjson<ObserverLiveEvent>(await POST(request()));
    expect((await nextEvents.next()).value).toEqual({ type: 'ready', sdp });
    next.send({ method: 'thread/realtime/closed', params: { threadId } });
    expect((await nextEvents.next()).value).toEqual({ type: 'closed' });
  });

  it('checks revocation after an in-flight read before returning any session data', async () => {
    const fake = codex();
    const events = readNdjson<ObserverLiveEvent>(await POST(request()));
    expect((await events.next()).value).toEqual({ type: 'ready', sdp });
    mocks.ask.mockImplementationOnce(async () => {
      await getDeviceAuthStore(dataDir).revoke(deviceId);
      return { answer: 'Private session detail' };
    });
    fake.handoff('read-1', 'What did the test session finish?');
    expect((await events.next()).value).toMatchObject({ type: 'message', role: 'user' });
    expect((await events.next()).value).toMatchObject({ type: 'error', error: expect.stringContaining('Pair this device') });
    expect((await events.next()).value).toEqual({ type: 'closed' });
    expect(fake.sent.some(entry => entry.method === 'thread/realtime/appendSpeech')).toBe(false);
  });
});
