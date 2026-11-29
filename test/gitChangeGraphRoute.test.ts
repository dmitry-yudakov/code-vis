import { beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ denied: undefined as Response | undefined, resolve: vi.fn(), read: vi.fn() }));
vi.mock('@/server/config', () => ({ getConfig: () => ({ repositoriesRoot: '/repos', repositoryDiscoveryDepth: 1 }) }));
vi.mock('@/server/devices/deviceAuthorization', () => ({ authorizeDeviceRequest: async () => state.denied }));
vi.mock('@/server/repository/checkoutRegistry', () => ({ getCheckoutRegistry: () => ({ resolve: state.resolve }) }));
vi.mock('@/server/repository/gitChangeGraph', () => ({ readGitChangeGraph: state.read }));
import { GET } from '@/app/api/repository/change-graph/route';
import { machineOperationAllowed } from '@/server/machines/machineRoutePolicy';

const get = (query: string) => GET(new Request(`http://localhost/api/repository/change-graph?${query}`));
beforeEach(() => {
  vi.clearAllMocks();
  state.denied = undefined;
  state.resolve.mockResolvedValue({ realPath: '/repos/alpha' });
  state.read.mockResolvedValue({ files: [], edges: [], notices: [] });
});

it('authorizes the device before resolving or scanning a checkout', async () => {
  state.denied = new Response(null, { status: 401 });
  expect((await get('checkoutId=alpha')).status).toBe(401);
  expect(state.resolve).not.toHaveBeenCalled();
  expect(state.read).not.toHaveBeenCalled();
});

it('scans only the registry-resolved checkout and exposes only GET to attached machines', async () => {
  expect((await get('path=/tmp/example')).status).toBe(400);
  expect(state.resolve).not.toHaveBeenCalled();
  expect(await (await get('checkoutId=alpha&path=/tmp/example')).json()).toEqual({ graph: { files: [], edges: [], notices: [] } });
  expect(state.resolve).toHaveBeenCalledWith('alpha');
  expect(state.read).toHaveBeenCalledWith('/repos/alpha', { summary: false, baseRef: undefined });
  expect(machineOperationAllowed('GET', ['repository', 'change-graph'])).toBe(true);
  expect(machineOperationAllowed('POST', ['repository', 'change-graph'])).toBe(false);
});


it('forwards an import-free branch overview request through the same checkout gate', async () => {
  expect((await get('checkoutId=alpha&baseRef=origin%2Fmain&summary=1')).status).toBe(200);
  expect(state.read).toHaveBeenCalledWith('/repos/alpha', { summary: true, baseRef: 'origin/main' });
});

it('rejects incomplete comparison pins and forwards full commit IDs', async () => {
  const base = 'a'.repeat(40);
  const head = 'b'.repeat(40);
  expect((await get(`checkoutId=alpha&baseRef=main&base=${base}`)).status).toBe(400);
  expect(state.resolve).not.toHaveBeenCalled();
  expect((await get(`checkoutId=alpha&baseRef=main&base=${base}&head=${head}`)).status).toBe(200);
  expect(state.read).toHaveBeenCalledWith('/repos/alpha', { baseRef: 'main', summary: false, comparison: { baseRef: 'main', base, head } });
});
