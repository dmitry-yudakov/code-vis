import { beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ denied: undefined as Response | undefined, resolve: vi.fn(), file: vi.fn(), download: vi.fn(), directory: vi.fn(), search: vi.fn(), reveal: vi.fn() }));
vi.mock('@/server/config', () => ({ getConfig: () => ({ repositoriesRoot: '/repositories', repositoryDiscoveryDepth: 1 }) }));
vi.mock('@/server/devices/deviceAuthorization', async importOriginal => ({
  ...await importOriginal<typeof import('@/server/devices/deviceAuthorization')>(),
  authorizeDeviceRequest: async () => state.denied,
  authorizePersonalDeviceRequest: async () => state.denied,
}));
vi.mock('@/server/repository/checkoutRegistry', () => ({ getCheckoutRegistry: () => ({ resolve: state.resolve, resolveForFileRecheck: state.resolve }) }));
vi.mock('@/server/repository/repositoryFiles', async importOriginal => ({
  ...await importOriginal<typeof import('@/server/repository/repositoryFiles')>(),
  readRepositoryFile: state.file, readRepositoryDownload: state.download, listRepositoryDirectory: state.directory, listRepositoryFiles: state.search,
  revealRepositoryFile: state.reveal,
}));
import { GET as file, POST as reveal } from '@/app/api/repository/file/route';
import { GET as files } from '@/app/api/repository/files/route';
import { GET as search } from '@/app/api/repository/file-search/route';
import { RepositoryFileError } from '@/server/repository/repositoryFiles';
import { machineOperationAllowed } from '@/server/machines/machineRoutePolicy';

beforeEach(() => {
  state.denied = undefined;
  state.resolve.mockReset().mockResolvedValue({ realPath: '/repositories/alpha' });
  state.file.mockReset().mockResolvedValue({ path: 'README.md', text: '# Read me' });
  state.download.mockReset();
  state.directory.mockReset().mockResolvedValue({ path: '', entries: [] });
  state.search.mockReset().mockResolvedValue({ paths: ['README.md'] });
  state.reveal.mockReset();
});

it('offers file-manager reveal on the Linux desktop and restricts it to the authorized local origin', async () => {
  vi.stubEnv('DBUS_SESSION_BUS_ADDRESS', 'test-bus');
  try {
    const url = 'http://localhost:3023/api/repository/file?checkoutId=alpha&path=README.md';
    const remote = url.replace('localhost', '192.0.2.1');
    const post = (target: string, origin: string) => reveal(new Request(target, { method: 'POST', headers: { origin } }));
    expect((await file(new Request(url))).headers.get('X-CodeAI-File-Reveal')).toBe('available');
    expect((await file(new Request(remote))).headers.get('X-CodeAI-File-Reveal')).toBeNull();
    state.resolve.mockClear();
    state.denied = new Response(null, { status: 401 });
    expect((await post(url, 'http://localhost:3023')).status).toBe(401);
    state.denied = undefined;
    expect((await post(url, 'http://localhost:3024')).status).toBe(403);
    expect((await post(remote, 'http://192.0.2.1:3023')).status).toBe(403);
    expect((await post(url.replace('README.md', '%2Ftmp%2Fsecret'), 'http://localhost:3023')).status).toBe(400);
    expect(state.resolve).not.toHaveBeenCalled();
    expect(state.reveal).not.toHaveBeenCalled();
    expect((await post(url, 'http://localhost:3023')).status).toBe(204);
    expect(state.reveal).toHaveBeenCalledWith('/repositories/alpha', 'README.md');
  } finally { vi.unstubAllEnvs(); }
});

for (const [operation, get, read] of [['file', file, state.file], ['files', files, state.directory]] as const) {
  const request = (query = 'checkoutId=alpha&path=README.md') => get(new Request(`http://localhost:3023/api/repository/${operation}?${query}`));
  it(`${operation}: authorizes before resolving the checkout or reading files`, async () => {
    state.denied = new Response(null, { status: 401 });
    expect((await request()).status).toBe(401);
    expect(state.resolve).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });
  it.each(['', 'checkoutId=', `checkoutId=${'x'.repeat(129)}`, `checkoutId=alpha&path=${'a'.repeat(4097)}`])(`${operation}: validates query %s`, async query => {
    expect((await request(query)).status).toBe(400);
    expect(state.resolve).not.toHaveBeenCalled();
  });
  it(`${operation}: reads only the registry-resolved root`, async () => {
    expect((await request()).status).toBe(200);
    expect(state.resolve).toHaveBeenCalledWith('alpha');
    expect(read).toHaveBeenCalledWith('/repositories/alpha', 'README.md');
  });
  it(`${operation}: rejects an unknown checkout and supports recoverable failures`, async () => {
    state.resolve.mockRejectedValueOnce(new Error('Unknown checkout.'));
    expect((await request()).status).toBe(400);
    expect(read).not.toHaveBeenCalled();
    read.mockRejectedValueOnce(new RepositoryFileError('Not found.', 404));
    const response = await request();
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'Not found.' });
  });
  it(`${operation}: permits only GET through the attached-machine gateway`, () => {
    expect(machineOperationAllowed('GET', ['repository', operation])).toBe(true);
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) expect(machineOperationAllowed(method, ['repository', operation])).toBe(false);
  });
}

it('lists the root with an omitted path, while file reads require a path', async () => {
  expect((await files(new Request('http://localhost/api/repository/files?checkoutId=alpha'))).status).toBe(200);
  expect(state.directory).toHaveBeenCalledWith('/repositories/alpha', '');
  expect((await file(new Request('http://localhost/api/repository/file?checkoutId=alpha'))).status).toBe(400);
});

it('validates file contents after authorization before returning an unchanged response', async () => {
  const request = (etag?: string) => file(new Request('http://localhost/api/repository/file?checkoutId=alpha&path=README.md', {
    headers: etag ? { 'If-None-Match': etag } : undefined,
  }));
  const original = await request();
  const etag = original.headers.get('ETag');
  expect(etag).toBeTruthy();
  expect(await original.json()).toEqual({ file: { path: 'README.md', text: '# Read me' } });
  const unchanged = await request(etag!);
  expect(unchanged.status).toBe(304);
  expect(unchanged.headers.get('Cache-Control')).toBe('no-store');
  expect(await unchanged.text()).toBe('');

  state.file.mockResolvedValueOnce({ path: 'README.md', text: '# See me!' });
  const changed = await request(etag!);
  expect(changed.status).toBe(200);
  expect(changed.headers.get('ETag')).not.toBe(etag);
  expect(await changed.json()).toEqual({ file: { path: 'README.md', text: '# See me!' } });

  state.file.mockRejectedValueOnce(new RepositoryFileError('Not found.', 404));
  expect((await request(etag!)).status).toBe(404);
  state.denied = new Response(null, { status: 401 });
  expect((await request(etag!)).status).toBe(401);
  expect(state.file).toHaveBeenCalledTimes(4);
});

it('authorizes downloads, binds the checkout and serves the exact bytes and filename', async () => {
  const path = "sessions/Smith's notes (1).zip";
  const query = new URLSearchParams({ checkoutId: 'alpha', path, format: 'download' });
  const request = () => file(new Request('http://localhost/api/repository/file?' + query));
  state.denied = new Response(null, { status: 401 });
  expect((await request()).status).toBe(401);
  expect(state.resolve).not.toHaveBeenCalled();
  expect(state.download).not.toHaveBeenCalled();
  state.denied = undefined;
  const bytes = new Uint8Array([0, 251, 3]);
  state.download.mockResolvedValue({ bytes, contentType: 'application/octet-stream' });
  const result = await request();
  expect(result.status).toBe(200);
  expect(result.headers.get('Content-Disposition')).toBe("attachment; filename*=UTF-8''Smith%27s%20notes%20%281%29.zip");
  expect(result.headers.get('Content-Security-Policy')).toContain('sandbox');
  expect(result.headers.get('X-Content-Type-Options')).toBe('nosniff');
  expect(new Uint8Array(await result.arrayBuffer())).toEqual(bytes);
  expect(state.resolve).toHaveBeenCalledWith('alpha');
  expect(state.download).toHaveBeenCalledWith('/repositories/alpha', path);
  expect(state.file).not.toHaveBeenCalled();
});

it('search authorizes before resolving and listing, and serves only the resolved checkout', async () => {
  const request = () => search(new Request('http://localhost/api/repository/file-search?checkoutId=alpha'));
  state.denied = new Response(null, { status: 401 });
  expect((await request()).status).toBe(401);
  expect(state.resolve).not.toHaveBeenCalled();
  expect(state.search).not.toHaveBeenCalled();
  state.denied = undefined;
  const response = await request();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ files: { paths: ['README.md'] } });
  expect(state.search).toHaveBeenCalledWith('/repositories/alpha');
});

it.each(['', 'checkoutId=', `checkoutId=${'x'.repeat(129)}`])('search rejects invalid checkout query %s', async query => {
  expect((await search(new Request(`http://localhost/api/repository/file-search?${query}`))).status).toBe(400);
  expect(state.resolve).not.toHaveBeenCalled();
});

it('search returns recoverable failures and is a read-only attached-machine operation', async () => {
  state.search.mockRejectedValueOnce(new RepositoryFileError('Busy. Try again.', 409));
  const response = await search(new Request('http://localhost/api/repository/file-search?checkoutId=alpha'));
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: 'Busy. Try again.' });
  expect(machineOperationAllowed('GET', ['repository', 'file-search'])).toBe(true);
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) expect(machineOperationAllowed(method, ['repository', 'file-search'])).toBe(false);
});
