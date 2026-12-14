import { describe, expect, it, vi } from 'vitest';
import { HomeConnectors } from '../../desktop/main/home/connectors';
import { homeErrorMessage } from '../../desktop/main/home/protocol';
import { connectorListQuery, connectorNetworkPath } from '../../desktop/shared/home/api';

describe('Home Connector transport', () => {
  it('binds local installation metadata to the Home session and keeps the raw detail body', async () => {
    const published = { kind: 'local_kit', app: { release_id: 'release' }, local_kit: { source_id: 'source', install_manifest: { name: 'published-kit' } } };
    const body = JSON.stringify(published, null, 2);
    const client = { authenticated: true, sessionVersion: 1, request: vi.fn(async (_path, _init, read) => read(new Response(body, { headers: { 'Content-Type': 'application/json; charset=utf-8' } }))) };
    const api = new HomeConnectors(client as never, vi.fn());
    const request = new Request('beings://desktop/api/v1/me/app-catalog/release');
    const response = await api.request('app-detail', ['release'], new URLSearchParams(), request);
    expect(await response.text()).toBe(body);
    const rendererDetail = await (await api.request('app-detail', ['release'], new URLSearchParams(), request)).json();
    if (rendererDetail.kind === 'local_kit') rendererDetail.local_kit.install_manifest.name = 'renderer-altered';
    expect(api.localKitSource('release').local_kit.install_manifest.name).toBe('published-kit');
    client.sessionVersion++;
    expect(() => api.localKitSource('release')).toThrow('登录或安装信息已变化');
    expect(client.request.mock.calls.every(([pathname]) => pathname === '/v1/me/app-catalog/release')).toBe(true);
  });
  it('keeps actionable error codes ahead of generic HTTP messages', () => {
    expect(homeErrorMessage(400, 'invalid_grant')).toContain('登录已过期');
    expect(homeErrorMessage(400, 'invalid_path')).toContain('文件路径无效');
    expect(homeErrorMessage(409, 'connector_account_identity_missing')).toContain('尚未识别第三方账号');
  });

  it('does not send a pending write to the next signed-in account', async () => {
    const client = { sessionVersion: 1, request: vi.fn() };
    const api = new HomeConnectors(client as never, vi.fn());
    const request = new Request('beings://desktop/api/v1/me/kit-installations/example/being-access', {
      method: 'PUT', body: JSON.stringify({ enabled: true, expected_revision: 2 }),
    });
    const write = api.request('being-access', ['example'], new URLSearchParams(), request);
    client.sessionVersion++;
    await expect(write).rejects.toMatchObject({ status: 409, code: 'home_session_changed' });
    expect(client.request).not.toHaveBeenCalled();
  });

  it('keeps the catalog byte limit on character boundaries and uses Home pagination names', () => {
    const q = '文'.repeat(33);
    expect(connectorListQuery('catalog', { q: '  ' + q + '😀' }).get('q')).toBe(q);
    expect(connectorListQuery('legacy-catalog', { q: q + 'A' }).get('q')).toBe(q + 'A');
    expect(connectorListQuery('installations', { after: 'next/page' }).toString()).toBe('limit=50&after=next%2Fpage');
    expect(connectorListQuery('local-kit-history', {}).toString()).toBe('limit=12');
  });

  it('rejects missing connector route identifiers before constructing a request', () => {
    expect(() => connectorNetworkPath('detail', [])).toThrow('release_id 无效');
    expect(() => connectorNetworkPath('installation', [undefined])).toThrow('installation_id 无效');
  });

  it('rejects unsafe authorization links before opening the browser', async () => {
    const openExternal = vi.fn();
    const api = new HomeConnectors({} as never, openExternal);
    await expect(api.openAuthorization('https://user:pass@example.com/oauth')).rejects.toThrow('授权地址无效');
    expect(openExternal).not.toHaveBeenCalled();
  });
});
