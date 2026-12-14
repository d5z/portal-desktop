import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DesktopAPI } from '../../desktop/shared/types';
import { HomeConnectors } from '../../desktop/main/home/connectors';
import { registerHomeIpc } from '../../desktop/main/home/ipc';
import { HomeError } from '../../desktop/main/home/protocol';
import { ConnectorNetwork } from '../../desktop/main/home/network';
import { chatConnectorResources } from '../../desktop/renderer/shared/services/connector-resources';

const electron = vi.hoisted(() => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: { invoke: vi.fn() },
  webUtils: {},
}));
vi.mock('electron', () => electron);
afterEach(() => vi.unstubAllGlobals());

it('keeps a workspace deletion decision open past the network timeout', async () => {
  const postMessage = vi.fn();
  vi.stubGlobal('window', { parent: { postMessage } });
  vi.stubGlobal('location', { search: '?revision=fixture' });
  vi.useFakeTimers();
  try {
    const decision = chatConnectorResources.confirmDelete!();
    const context = { session: 1, endpoint: 'being', account: 'owner', canWriteFiles: true };
    const read = chatConnectorResources.request(context, '/v1/me/connector-imports/export');
    vi.advanceTimersByTime(66_000);
    const [prompt] = postMessage.mock.calls;
    expect(prompt[0]).toMatchObject({ operation: 'confirm-delete', revision: 'fixture' });
    prompt[2][0].postMessage({ value: true });
    await Promise.all([
      expect(read).rejects.toThrow('工作区请求超时'),
      expect(decision).resolves.toBe(true),
    ]);
  } finally {
    for (const [, , [port]] of postMessage.mock.calls) port.close();
    vi.useRealTimers();
  }
});

async function connect() {
  vi.stubGlobal('process', { ...process, isMainFrame: true });
  await import('../../desktop/preload/preload');
  const desktop = electron.contextBridge.exposeInMainWorld.mock.calls.find(([name]) => name === 'beings')![1] as DesktopAPI;
  const handlers = new Map<string, (...args: any[]) => unknown>();
  const request = vi.fn();
  const network = new ConnectorNetwork(() => 'beings://desktop/');
  registerHomeIpc((channel, callback) => handlers.set(channel, callback), {} as never, {} as never, {} as never,
    new HomeConnectors({ request } as never, vi.fn()), network);
  electron.ipcRenderer.invoke.mockImplementation((channel, ...args) => handlers.get(channel)!(...args));
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => network.handle(new Request(url, init)));
  return { api: desktop.home!.connectors!, request, network };
}

describe('Connector desktop Network contract', () => {
  it('exposes only local connector capabilities over IPC and enforces the shared HTTP methods', async () => {
    const channels: string[] = [];
    const request = vi.fn();
    const network = new ConnectorNetwork(() => 'beings://desktop/');
    registerHomeIpc(channel => channels.push(channel), {} as never, {} as never, {} as never,
      new HomeConnectors({ request } as never, vi.fn()), network);
    expect(channels.filter(channel => channel.startsWith('beings:home-connector-')).sort()).toEqual([
      'beings:home-connector-network-key', 'beings:home-connector-open',
    ]);
    const access = { 'X-Connector-Access': network.key };
    const path = 'beings://desktop/api/v1/me/kit-installations/example/being-access';
    const preflight = await network.handle(new Request(path, { method: 'OPTIONS' }));
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('Access-Control-Allow-Methods')?.split(', ').sort()).toEqual(['GET', 'PUT']);
    expect((await network.handle(new Request(path))).status).toBe(403);
    expect((await network.handle(new Request(path, { headers: { ...access, Origin: 'https://untrusted.example' } }))).status).toBe(403);
    expect((await network.handle(new Request(path, { method: 'POST', headers: access }))).status).toBe(405);
    expect((await network.handle(new Request(path.replace('example', '%zz'), { headers: access }))).status).toBe(400);
    for (const body of ['[true,4]', '{"enabled":true}', '{"enabled":true,"expected_revision":4,"workspace":"/local"}']) {
      expect((await network.handle(new Request(path, { method: 'PUT', headers: access, body }))).status).toBe(400);
    }
    expect(request).not.toHaveBeenCalled();
  });

  it('preserves a lifecycle retry through preload, the local route and the HTTP transport', async () => {
    const { api, request } = await connect();
    request.mockRejectedValueOnce(new Error('Response lost')).mockImplementation(async () => Response.json({}));
    const id = '00000000-0000-4000-8000-000000000001';
    await expect(api.lifecycle('installation', 'uninstall', 7, id)).rejects.toThrow('Response lost');
    await api.lifecycle('installation', 'uninstall', 7, id);
    expect(request.mock.calls.map(([, init]) => JSON.parse(init.body))).toEqual([
      { action: 'uninstall', expected_revision: 7, request_id: id },
      { action: 'uninstall', expected_revision: 7, request_id: id },
    ]);
    await api.cancel('pending-intent');
    expect(request).toHaveBeenLastCalledWith('/v1/me/kit-connector-enables/pending-intent/cancel', expect.objectContaining({ method: 'POST' }), expect.any(Function));
    request.mockResolvedValueOnce(undefined);
    await expect(api.removeAccount('release/id', 'account/id')).resolves.toBeUndefined();
    expect(request).toHaveBeenLastCalledWith('/v1/me/kit-releases/release%2Fid/connector-accounts/account%2Fid/remove', expect.objectContaining({ method: 'POST' }), expect.any(Function));
    request.mockResolvedValueOnce(Response.json({ id: 'installation', desired_state: 'removed' }));
    await expect(api.installation('installation')).resolves.toMatchObject({ desired_state: 'removed' });
    expect(request).toHaveBeenLastCalledWith('/v1/me/kit-installations/installation', expect.objectContaining({ method: 'GET' }), expect.any(Function));
    const access = { enabled: false, revision: 4, being_profile_id: 'being' };
    request.mockResolvedValueOnce(Response.json(access));
    await expect(api.beingAccess('installation')).resolves.toEqual(access);
    expect(request).toHaveBeenLastCalledWith('/v1/me/kit-installations/installation/being-access', expect.objectContaining({ method: 'GET' }), expect.any(Function));
    request.mockResolvedValueOnce(Response.json({ ...access, enabled: true, revision: 5 }));
    await expect(api.setBeingAccess('installation', true, 4)).resolves.toMatchObject({ enabled: true, revision: 5 });
    expect(request).toHaveBeenLastCalledWith('/v1/me/kit-installations/installation/being-access', expect.objectContaining({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true, expected_revision: 4 }) }), expect.any(Function));
    await expect(api.lifecycle('installation', 'uninstall', 8, 'new-request')).resolves.toEqual({ accepted: true });
  });

  it('only confirms a lifecycle operation after a valid response or 204', async () => {
    const { api, request } = await connect();
    request.mockResolvedValueOnce(new Response('<html>Login</html>'))
      .mockResolvedValueOnce(new Response('')).mockResolvedValueOnce(undefined);
    const retry = () => api.lifecycle('installation', 'enable', 3, 'same-request');
    await expect(retry()).rejects.toThrow('无效响应');
    await expect(retry()).rejects.toThrow('空响应');
    await expect(retry()).resolves.toEqual({ accepted: true });
    expect(request.mock.calls.map(([, init]) => JSON.parse(init.body).request_id))
      .toEqual(['same-request', 'same-request', 'same-request']);
  });

  it.each([
    ['kit_operation_changed', '应用状态已变化'],
    ['kit_operation_in_progress', '尚未完成的安装或变更任务'],
    ['kit_installation_removed', '此应用已断开'],
    ['unknown_conflict', '当前状态与此操作冲突'],
  ])('reports a rejected operation for %s without replaying the request', async (code, message) => {
    const { api, request } = await connect();
    request.mockRejectedValue(new HomeError(409, code, Response.json({ error: code }, { status: 409 })));
    await expect(api.lifecycle('installation', 'uninstall', 7, 'request')).resolves.toEqual({ accepted: false, message: expect.stringContaining(message) });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([0, 500])('keeps an uncertain lifecycle failure at HTTP %s as an error', async status => {
    const { api, request } = await connect();
    const error = new HomeError(status, status ? 'internal' : 'network');
    request.mockRejectedValue(error);
    await expect(api.lifecycle('installation', 'uninstall', 7, 'request')).rejects.toThrow(error.message);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('resolves service-relative icons in the public detail API', async () => {
    const { api, request } = await connect();
    request.mockResolvedValueOnce(Response.json({ kind: 'cloud_connector', app: {}, connector: {
      name: 'GitHub', icon_url: 'assets/connector-icons/github.svg', accounts: [], methods: [],
    } }));
    await expect(api.detail('release')).resolves.toMatchObject({ icon_url: 'https://home.beings.town/assets/connector-icons/github.svg' });
  });
});

it.each([404, 405])('makes catalog fallback a second visible request after HTTP %s', async status => {
  const { api, request, network } = await connect();
  const originalBody = '<html>Legacy deployment: app catalog unavailable</html>';
  request.mockRejectedValueOnce(new HomeError(status, '', new Response(originalBody, {
    status, headers: { 'Content-Type': 'text/html; charset=utf-8' },
  }))).mockResolvedValueOnce(Response.json({ enabled: true, items: [{ name: 'Fixture', icon_url: '/assets/icon.svg' }, { name: 'Invalid icon', icon_url: 'https://[' }], next_after: null }));
  const visible: { url: string; status: number; body: string; type: string | null }[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const response = await network.handle(new Request(url, init));
    visible.push({ url, status: response.status, body: await response.clone().text(), type: response.headers.get('Content-Type') });
    return response;
  });
  const catalog = await api.catalog({ q: 'fixture' });
  expect(catalog.items.map(item => item.icon_url)).toEqual(['https://home.beings.town/assets/icon.svg', null]);
  expect(visible.map(item => new URL(item.url).pathname)).toEqual(['/api/v1/me/app-catalog', '/api/v1/me/kit-catalog']);
  expect(visible[0]).toMatchObject({ status, body: originalBody, type: 'text/html; charset=utf-8' });
  expect(visible[1].status).toBe(200);
  expect(request.mock.calls.map(([url]) => url)).toEqual(['/v1/me/app-catalog?limit=12&q=fixture', '/v1/me/kit-catalog?limit=12&q=fixture']);
});

it('does not hide catalog failures other than unsupported endpoints', async () => {
  const { api } = await connect();
  const request = vi.fn().mockResolvedValue(new Response('Upstream unavailable', { status: 503, headers: { 'Content-Type': 'text/plain' } }));
  vi.stubGlobal('fetch', request);
  await expect(api.catalog()).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(1);
});
