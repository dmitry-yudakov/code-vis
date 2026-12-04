import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const routeState = vi.hoisted(() => ({ dataDir: '', additionalOrigins: [] as string[] }));

vi.mock('@/server/config', () => ({
  getConfig: () => ({
    remoteAccess: 'paired',
    publicOrigin: 'https://codeai.test',
    publicOrigins: ['https://codeai.test', ...routeState.additionalOrigins],
    dataDir: routeState.dataDir,
    hostLabel: 'Home desktop',
    repositoriesRoot: '/repositories',
    repositoryDiscoveryDepth: 1,
  }),
}));

import { GET as GET_STATUS } from '@/app/api/auth/status/route';
import { POST as POST_PAIR } from '@/app/api/auth/pair/route';
import { DELETE as DELETE_DEVICE, GET as GET_DEVICES } from '@/app/api/auth/devices/route';
import { GET as GET_SESSIONS } from '@/app/api/sessions/route';
import { GET as GET_REPOSITORY } from '@/app/api/repository/status/route';
import { GET as GET_GIT_HISTORY } from '@/app/api/repository/history/route';
import { GET as GET_REPOSITORY_FILE } from '@/app/api/repository/file/route';
import { GET as GET_REPOSITORY_FILES } from '@/app/api/repository/files/route';
import { GET as GET_RUNS } from '@/app/api/agent/runs/route';
import { POST as POST_MESSAGE } from '@/app/api/agent/message/route';
import { POST as POST_CANCEL } from '@/app/api/agent/cancel/route';
import { POST as POST_PERMISSION } from '@/app/api/agent/permission/route';
import { POST as POST_UNDO } from '@/app/api/agent/undo/route';
import { GET as GET_CHECKPOINT } from '@/app/api/agent/checkpoint/route';
import { PATCH as PATCH_DOCKER } from '@/app/api/execution/docker/route';
import { DeviceAuthStore } from '@/server/devices/deviceAuthStore';

const MARKER = 'test-tls-marker';

function request(pathname: string, init: RequestInit = {}, credential?: string, origin = 'https://codeai.test'): Request {
  const headers = new Headers(init.headers);
  headers.set('x-codeai-internal-transport', MARKER);
  if (init.method && !/^(GET|HEAD)$/i.test(init.method)) headers.set('Origin', origin);
  if (credential) headers.set('Cookie', `__Host-codeai-device=${credential}`);
  return new Request(`${origin}${pathname}`, { ...init, headers });
}

function credentialFrom(response: Response): string {
  const cookie = response.headers.get('set-cookie') || '';
  expect(cookie).toContain('HttpOnly');
  expect(cookie).toContain('Secure');
  expect(cookie).toContain('SameSite=Strict');
  expect(cookie).not.toContain('Domain=');
  return cookie.match(/__Host-codeai-device=([^;]+)/)![1];
}

async function pair(label = 'Test tablet', origin = 'https://codeai.test'): Promise<{ credential: string; code: string }> {
  const challenge = await new DeviceAuthStore(routeState.dataDir).issuePairingCode();
  const response = await POST_PAIR(request('/api/auth/pair', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ label, code: challenge.code }),
  }, undefined, origin));
  expect(response.status).toBe(201);
  return { credential: credentialFrom(response), code: challenge.code };
}

describe.sequential('paired device route boundary', () => {
  beforeEach(async () => {
    routeState.additionalOrigins = [];
    routeState.dataDir = await mkdtemp(path.join(os.tmpdir(), 'codeai-device-routes-'));
    (globalThis as typeof globalThis & { __codeaiInternalTlsMarker?: string })
      .__codeaiInternalTlsMarker = MARKER;
  });

  it('exposes only bounded bootstrap status and requires the dedicated secure origin', async () => {
    const insecure = await GET_STATUS(new Request('http://codeai.test/api/auth/status'));
    expect(await insecure.json()).toEqual({
      mode: 'paired', authenticated: false, transportSecure: false, hostLabel: 'Home desktop',
    });
    expect((await GET_SESSIONS(new Request('http://codeai.test/api/sessions'))).status).toBe(426);
    const wrongHost = new Request('https://other.test/api/sessions', {
      headers: { 'x-codeai-internal-transport': MARKER },
    });
    expect((await GET_SESSIONS(wrongHost)).status).toBe(426);

    const unpaired = await GET_STATUS(request('/api/auth/status'));
    expect(await unpaired.json()).toEqual({
      mode: 'paired', authenticated: false, transportSecure: true, hostLabel: 'Home desktop',
    });
  });

  it('rejects every sensitive read and action class before parsing or domain work', async () => {
    expect((await GET_SESSIONS(request('/api/sessions'))).status).toBe(401);
    expect((await GET_REPOSITORY(request('/api/repository/status'))).status).toBe(401);
    expect((await GET_GIT_HISTORY(request('/api/repository/history'))).status).toBe(401);
    expect((await GET_REPOSITORY_FILE(request('/api/repository/file'))).status).toBe(401);
    expect((await GET_REPOSITORY_FILES(request('/api/repository/files'))).status).toBe(401);
    expect((await GET_RUNS(request('/api/agent/runs'))).status).toBe(401);
    expect((await POST_MESSAGE(request('/api/agent/message', { method: 'POST' }))).status).toBe(401);
    expect((await POST_CANCEL(request('/api/agent/cancel', { method: 'POST' }))).status).toBe(401);
    expect((await POST_PERMISSION(request('/api/agent/permission', { method: 'POST' }))).status).toBe(401);
    expect((await POST_UNDO(request('/api/agent/undo', { method: 'POST' }))).status).toBe(401);
    expect((await GET_CHECKPOINT(request('/api/agent/checkpoint'))).status).toBe(401);
    expect((await PATCH_DOCKER(request('/api/execution/docker', { method: 'PATCH' }))).status).toBe(401);
  });

  it('pairs once, authenticates without exposing secrets, and rejects cross-origin actions', async () => {
    const paired = await pair();
    const replay = await POST_PAIR(request('/api/auth/pair', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'Replay', code: paired.code }),
    }));
    expect(replay.status).toBe(401);

    const status = await GET_STATUS(request('/api/auth/status', {}, paired.credential));
    expect(await status.json()).toMatchObject({
      mode: 'paired', authenticated: true, transportSecure: true,
      device: { label: 'Test tablet' }, hasOtherPairedDevices: false,
    });
    expect((await GET_RUNS(request('/api/agent/runs', {}, paired.credential))).status).toBe(200);

    const wrongOrigin = request('/api/agent/cancel', { method: 'POST' }, paired.credential);
    wrongOrigin.headers.set('Origin', 'https://attacker.test');
    expect((await POST_CANCEL(wrongOrigin)).status).toBe(403);
    const dockerOrigin = request('/api/execution/docker', { method: 'PATCH' }, paired.credential);
    dockerOrigin.headers.set('Origin', 'https://attacker.test');
    expect((await PATCH_DOCKER(dockerOrigin)).status).toBe(403);

    const devices = await GET_DEVICES(request('/api/auth/devices', {}, paired.credential));
    const body = await devices.json();
    expect(body.devices).toEqual([expect.objectContaining({ label: 'Test tablet', current: true })]);
    expect(JSON.stringify(body)).not.toMatch(/digest|salt|credential|pairingChallenge/i);
    const persisted = await readFile(path.join(routeState.dataDir, 'device-auth-v1.json'), 'utf8');
    expect(persisted).not.toContain(paired.credential);
  });

  it.each([
    ['grouped', '-'], ['unhyphenated', ''], ['spaced', ' '],
  ])('exchanges an eight-letter code with %s input', async (_format, separator) => {
    const challenge = await new DeviceAuthStore(routeState.dataDir).issuePairingCode();
    expect(challenge.code).toMatch(/^[A-HJ-NP-Z]{4}-[A-HJ-NP-Z]{4}$/);
    const code = challenge.code.toLowerCase().replace('-', separator);
    const response = await POST_PAIR(request('/api/auth/pair', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'Short-code device', code }),
    }));
    expect(response.status).toBe(201);
    const status = await GET_STATUS(request('/api/auth/status', {}, credentialFrom(response)));
    expect(await status.json()).toMatchObject({ authenticated: true, device: { label: 'Short-code device' } });
  });

  it('invalidates a short challenge after five wrong HTTP exchanges', async () => {
    const store = new DeviceAuthStore(routeState.dataDir);
    const challenge = await store.issuePairingCode();
    const wrongCode = `${challenge.code[0] === 'A' ? 'B' : 'A'}${challenge.code.slice(1)}`;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await POST_PAIR(request('/api/auth/pair', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: 'Guess', code: wrongCode }),
      }));
      expect(response.status).toBe(401);
    }
    await expect(store.pair(challenge.code, 'Too late')).rejects.toMatchObject({ code: 'invalid-code' });
  });

  it('revokes another device and self-signs out with immediate server-side effect', async () => {
    const first = await pair('Laptop');
    const second = await pair('Headset');
    const statusRequest = () => request('/api/auth/status', {}, first.credential);
    expect(await (await GET_STATUS(statusRequest())).json()).toMatchObject({ hasOtherPairedDevices: true });
    const list = await (await GET_DEVICES(request('/api/auth/devices', {}, first.credential))).json();
    const headset = list.devices.find((device: { label: string }) => device.label === 'Headset');

    const revoked = await DELETE_DEVICE(request('/api/auth/devices', {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: headset.id }),
    }, first.credential));
    expect(await revoked.json()).toEqual({ ok: true, signedOut: false });
    expect((await GET_RUNS(request('/api/agent/runs', {}, second.credential))).status).toBe(401);

    const status = await (await GET_STATUS(statusRequest())).json();
    expect(status).toMatchObject({ hasOtherPairedDevices: false });
    const selfId = status.device.id;
    const signedOut = await DELETE_DEVICE(request('/api/auth/devices', {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: selfId }),
    }, first.credential));
    expect((await signedOut.json()).signedOut).toBe(true);
    expect(signedOut.headers.get('set-cookie')).toContain('Max-Age=0');
    expect((await GET_RUNS(request('/api/agent/runs', {}, first.credential))).status).toBe(401);
  });

  it.each(['https://codeai.test', 'https://100.64.0.10'])('pairs, reads, mutates and signs out through %s', async (origin) => {
    routeState.additionalOrigins = ['https://100.64.0.10'];
    const { credential } = await pair('Remote laptop', origin);
    const status = await (await GET_STATUS(request('/api/auth/status', {}, credential, origin))).json();
    expect(status).toMatchObject({ authenticated: true, transportSecure: true });
    expect((await GET_RUNS(request('/api/agent/runs', {}, credential, origin))).status).toBe(200);
    // This reaches Docker's body validation only after its stricter exact-origin guard passes.
    expect((await PATCH_DOCKER(request('/api/execution/docker', { method: 'PATCH' }, credential, origin))).status).toBe(400);
    const signedOut = await DELETE_DEVICE(request('/api/auth/devices', {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: status.device.id }),
    }, credential, origin));
    expect(signedOut.status).toBe(200);
    expect((await GET_RUNS(request('/api/agent/runs', {}, credential, origin))).status).toBe(401);
  });

  it('authorizes the actual Host when Next.js normalizes the URL to the primary hostname', async () => {
    routeState.additionalOrigins = ['https://100.64.0.10'];
    const { credential } = await pair();
    const normalized = request('/api/execution/docker', { method: 'PATCH' }, credential);
    normalized.headers.set('Host', '100.64.0.10');
    normalized.headers.set('Origin', 'https://100.64.0.10');
    expect((await PATCH_DOCKER(normalized)).status).toBe(400);
    normalized.headers.set('Origin', 'https://codeai.test');
    expect((await PATCH_DOCKER(normalized)).status).toBe(403);
    normalized.headers.set('Host', 'attacker.test');
    expect((await PATCH_DOCKER(normalized)).status).toBe(426);
  });

  it.each([null, 'https://attacker.test', 'https://codeai.test'])('rejects secondary-address pairing with Origin %s without consuming the code', async (origin) => {
    routeState.additionalOrigins = ['https://100.64.0.10'];
    const challenge = await new DeviceAuthStore(routeState.dataDir).issuePairingCode();
    const pairing = request('/api/auth/pair', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'Remote laptop', code: challenge.code }),
    }, undefined, 'https://100.64.0.10');
    if (origin) pairing.headers.set('Origin', origin);
    else pairing.headers.delete('Origin');
    expect((await POST_PAIR(pairing)).status).toBe(403);
    pairing.headers.set('Origin', 'https://100.64.0.10');
    expect((await POST_PAIR(pairing)).status).toBe(201);
  });

  it('still requires pairing and the private TLS marker on an additional address', async () => {
    routeState.additionalOrigins = ['https://100.64.0.10'];
    const unpaired = request('/api/agent/runs', {}, undefined, 'https://100.64.0.10');
    expect((await GET_RUNS(unpaired)).status).toBe(401);
    const { credential } = await pair();
    const forged = request('/api/agent/runs', {}, credential, 'https://100.64.0.10');
    forged.headers.set('x-codeai-internal-transport', 'forged');
    expect((await GET_RUNS(forged)).status).toBe(426);
    forged.headers.delete('x-codeai-internal-transport');
    expect((await GET_RUNS(forged)).status).toBe(426);
  });

  it('does not let forwarded headers select a different allowed origin', async () => {
    routeState.additionalOrigins = ['https://100.64.0.10'];
    const { credential } = await pair();
    const forwarded = request('/api/execution/docker', { method: 'PATCH' }, credential);
    forwarded.headers.set('Host', 'codeai.test');
    forwarded.headers.set('X-Forwarded-Host', '100.64.0.10');
    forwarded.headers.set('X-Forwarded-Proto', 'https');
    forwarded.headers.set('Forwarded', 'host=100.64.0.10;proto=https');
    expect((await PATCH_DOCKER(forwarded)).status).toBe(400);
    forwarded.headers.set('Origin', 'https://100.64.0.10');
    expect((await PATCH_DOCKER(forwarded)).status).toBe(403);
  });
});
