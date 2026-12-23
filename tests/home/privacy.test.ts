import { describe, expect, it, vi } from 'vitest';
import { parseConnection } from '../../desktop/main/chat/connection';
import type { HomeClient } from '../../desktop/main/home/client';
import { ConnectorNetwork } from '../../desktop/main/home/network';
import { HomePrivacy } from '../../desktop/main/home/privacy';
import { HomeService } from '../../desktop/main/home/service';
import { impactFor, type ResourceLifecycle } from '../../desktop/shared/home/privacy';

const revision = '11111111-1111-4111-8111-111111111111';
const id = '33333333-3333-4333-8333-333333333333';
function fixture() {
  const lifecycle: ResourceLifecycle = {
    revision,
    computer: 'enabled',
    filesystem: 'enabled',
    allowed_actions: ['close_filesystem'],
    impacts: [
      {
        action: 'close_filesystem',
        will_close: ['computer', 'filesystem'],
        will_erase: ['workspace'],
        will_keep: ['account'],
        irreversible: true,
      },
    ],
    operation: null,
  };
  const computer = {
    id: 'pc',
    being_profile_id: 'profile',
    status: 'running',
    browser_reset_state: 'idle',
    browser_reset_pending: false,
  };
  const client = {
    accountId:'test',authenticated: true,
    sessionVersion: 1,
    scopes: ['account:write', 'computer:write', 'files:write'],
    cancelRequests: vi.fn(),
    saveResource: vi.fn(),
    resource: undefined as HomeClient['resource'],
    request: vi.fn(async (path: string) => {
      if(path==='/v1/me/eligibility')return {state:'active',can_redeem:false};
      if(path==='/v1/me/onboarding')return {status:'ready',being_id:'being'};
      if(path==='/v1/me/first-use')return {being_id:'being',version:'1',requires_read:false};
      if (path === '/v1/me')
        return {
          user:{id:'test'},being: { id: 'profile',being_id:'being' },
          storage: { status: 'ready' },
          computer_enabled: true,
          storage_enabled: true,
          files_enabled: true,
          lifecycle,
        };
      if (path === '/v1/me/heart')
        return { configured: true, heart_being_id: 'test', origin: 'https://loom.example' };
      if (path === '/v1/me/computer') return computer;
      if (path === '/v1/me/computer/browser') return { ready: true };
      if (path === '/v1/me/computer/operations/' + id)
        return { id, status: 'succeeded', error_code: null };
      throw Error('Unexpected upstream call: ' + path);
    }),
  };
  const viewer = { open: vi.fn(), close: vi.fn() };
  const home = new HomeService(
    client as unknown as HomeClient,
    viewer,
    () => parseConnection('https://loom.example/test/?token=fixture'),
    vi.fn(),
  );
  const network = new ConnectorNetwork(() => 'beings://desktop/');
  const privacy = new HomePrivacy(client as unknown as HomeClient, home);
  network.privacy = (request) => privacy.handle(request);
  const request = (
    path: string,
    method: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    network.handle(
      new Request('beings://desktop/v1/me/' + path, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: {
          'X-Connector-Access': network.key,
          'X-Home-Context': home.state.contextVersion ?? '',
          'Content-Type': 'application/json',
          'Idempotency-Key': 'test',
          ...headers,
        },
      }),
    );
  return { client, viewer, home, request, computer, lifecycle };
}

describe('Home privacy', () => {
  it('validates method, local credential, origin, context and file scope before deletion', async () => {
    const { request, client, home } = fixture();
    await home.refresh();
    const file = 'files/content?path=a';
    expect((await request(file, 'OPTIONS')).headers.get('Access-Control-Allow-Methods')).toBe(
      'DELETE',
    );
    expect((await request(file, 'POST', {})).status).toBe(405);
    const invalidHeaders: Record<string, string>[] = [
      { Origin: 'beings://chat' },
      { 'X-Connector-Access': 'other' },
    ];
    for (const headers of invalidHeaders)
      expect((await request(file, 'DELETE', undefined, headers)).status).toBe(403);
    expect((await request(file, 'DELETE', undefined, { 'X-Home-Context': 'old' })).status).toBe(
      409,
    );
    for (const query of [
      'path=',
      'path=a&path=b',
      'path=..%2Fx',
      'path=%2Froot',
      'path=a&recursive=true',
    ])
      expect((await request('files/content?' + query, 'DELETE')).status).toBe(400);
    expect((await request(file, 'DELETE', {})).status).toBe(400);
    client.scopes = [];
    expect((await request(file, 'DELETE')).status).toBe(403);
    expect(client.request.mock.calls.every(([url]) => !url.includes('/files/'))).toBe(true);
  });
  it('requires a matching preview and limits the password in bytes only for filesystem closure', async () => {
    const { request, client, home, lifecycle } = fixture();
    await home.refresh();
    const body = { confirmed: true, revision };
    for (const current_password of ['', undefined, '密'.repeat(171)]) {
      expect(
        (await request('filesystem/close', 'POST', { ...body, current_password })).status,
      ).toBe(400);
    }
    for (const path of ['computer/close', 'computer/reopen', 'filesystem/reopen']) {
      expect((await request(path, 'POST', { ...body, current_password: 'no' })).status).toBe(400);
    }
    expect(
      (
        await request('filesystem/close', 'POST', {
          ...body,
          revision: id,
          current_password: 'test',
        })
      ).status,
    ).toBe(409);
    lifecycle.impacts = [];
    expect(impactFor(lifecycle, 'close_filesystem')).toBeUndefined();
    expect(
      (await request('filesystem/close', 'POST', { ...body, current_password: 'test' })).status,
    ).toBe(409);
    expect(client.request.mock.calls.every(([url]) => !url.endsWith('/close'))).toBe(true);
  });
  it.each(['pending', 'unavailable', 'unsupported'])(
    'closes and gates a running viewer during %s',
    async (status) => {
      const { home, client, viewer, computer } = fixture();
      computer.browser_reset_state = status;
      expect((await home.refreshComputer()).browserReady).toBe(false);
      await home.action('open');
      expect(viewer.close).toHaveBeenCalled();
      expect(viewer.open).not.toHaveBeenCalled();
      expect(
        client.request.mock.calls.every(
          ([url]) => !url.endsWith('/browser') && !url.endsWith('/desktop-ticket'),
        ),
      ).toBe(true);
      computer.browser_reset_state = 'idle';
      computer.browser_reset_pending = true;
      expect((await home.refreshComputer()).browserReady).toBe(false);
      computer.browser_reset_pending = false;
      expect((await home.refreshComputer()).browserReady).toBe(true);
    },
  );
  it('restores a saved computer operation independently of the filesystem task and keeps file access', async () => {
    const { home, client, lifecycle } = fixture();
    lifecycle.computer = 'closed';
    lifecycle.operation = {
      id: revision,
      action: 'reopen_filesystem',
      status: 'succeeded',
      phase: 'done',
      error_code: null,
    };
    client.resource = {
      profile: 'profile',
      progress: {
        id,
        action: 'close_computer',
        phase: 'drain',
        status: 'pending',
        error_code: null,
      },
    };
    const state = await home.refreshComputer();
    expect(state.enabled).toBe(false);
    expect(state.resourceProgress).toMatchObject({ id, status: 'succeeded' });
    expect(client.saveResource).toHaveBeenCalledWith(undefined);
    expect(client.request).toHaveBeenCalledWith('/v1/me/computer/operations/' + id);
    await expect(home.fileAccess()).resolves.toBeTypeOf('function');
  });
});

it('preserves Home acceptance when local persistence of the receipt fails', async () => {
  const { request, client, home } = fixture();
  await home.refresh();
  const read = client.request.getMockImplementation()!;
  const progress = {
    id,
    action: 'close_filesystem',
    phase: 'drain',
    status: 'pending',
    error_code: null,
  };
  const accepted = Response.json(progress, {
    status: 202,
    headers: { Location: '/v1/me' },
  });
  vi.spyOn(client as unknown as HomeClient, 'request').mockImplementation(async (path) =>
    path === '/v1/me/filesystem/close' ? accepted : read(path),
  );
  client.saveResource.mockRejectedValue(new Error('local write failure'));
  const response = await request('filesystem/close', 'POST', {
    confirmed: true,
    revision,
    current_password: 'fixture',
  });
  await home.refreshComputer();
  expect(home.state).toMatchObject({ resourceProgress: progress, resourceUnsaved: true });
  client.saveResource.mockImplementation(async (resource) => {
    client.resource = resource;
  });
  await home.refreshComputer();
  expect(home.state.resourceUnsaved).toBe(false);
  expect(client.resource).toEqual({ profile: 'profile', progress });
  expect(client.request.mock.calls.filter(([url]) => url.endsWith('/close'))).toHaveLength(1);
  expect(response.status).toBe(202);
  expect(response.headers.get('Location')).toBe('/v1/me');
  expect(await response.json()).toEqual(progress);
});

it('does not report a local write failure for an operation discovered through Home', async () => {
  const { client, home, lifecycle } = fixture();
  lifecycle.operation = {
    id,
    action: 'close_filesystem',
    status: 'pending',
    phase: 'drain',
    error_code: null,
  };
  expect(await home.refreshComputer()).toMatchObject({
    resourceProgress: lifecycle.operation,
    resourceUnsaved: false,
  });
  expect(client.saveResource).not.toHaveBeenCalled();
});

it('does not retry an older receipt over a newer one being written', async () => {
  const { client, home } = fixture();
  await home.refresh();
  const previous = {
    profile: 'profile',
    progress: {
      id,
      action: 'close_filesystem' as const,
      status: 'pending',
      phase: 'drain',
      error_code: null,
    },
  };
  const latest = {
    profile: 'profile',
    progress: { ...previous.progress, id: revision, action: 'reopen_filesystem' as const },
  };
  client.saveResource.mockRejectedValueOnce(new Error('local write failure'));
  await home.saveReceipt(previous);
  let finish!: () => void;
  const writing = new Promise<void>((resolve) => {
    finish = resolve;
  });
  client.saveResource.mockImplementation((resource) => {
    client.resource = resource;
    return resource === latest ? writing : Promise.resolve();
  });
  const accepted = home.saveReceipt(latest);
  const state = await home.refreshComputer();
  finish();
  await accepted;
  expect(client.resource).toBe(latest);
  expect(state.resourceProgress?.id).toBe(revision);
  expect(client.saveResource).toHaveBeenCalledTimes(2);
});
