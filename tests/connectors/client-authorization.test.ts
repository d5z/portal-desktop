import { afterEach, expect, it, vi } from 'vitest';
import type { AppModel } from '../../desktop/renderer/app/models/app';
import {
  enableChatConnectorBatch,
  runChatConnectorAction,
} from '../../desktop/renderer/connectors/services/chat-connectors';
import type { ToolAction } from '../../desktop/shared/chat/connectors';

afterEach(() => vi.unstubAllGlobals());

function setup() {
  const binding: ToolAction = {
    kind: 'connector_tool_enablement',
    version: 1,
    status: 'confirmation_required',
    request_id: crypto.randomUUID(),
    installation_id: crypto.randomUUID(),
    connection_id: crypto.randomUUID(),
    component_id: crypto.randomUUID(),
    being_profile_id: crypto.randomUUID(),
    export: 'draft.create',
    expected_revision: 5,
    expires_at: new Date(Date.now() + 60000).toISOString(),
    contract_digest: 'contract',
  };
  const tool = {
    component_id: binding.component_id,
    connection_id: binding.connection_id,
    export: binding.export,
    contract_digest: binding.contract_digest,
    revision: binding.expected_revision,
    account_authorized: true,
    read_only: false,
    enabled: false,
    available: false,
  };
  const account = {
    id: binding.connection_id,
    usable: true,
    grant_revoked: false,
    requires_adoption: false,
    status: 'ready',
    installation_ids: [binding.installation_id],
  };
  const access = { enabled: true, revision: 2, being_profile_id: binding.being_profile_id };
  const context = { account: 'home', session: 1, endpoint: 'home' };
  const app = {
    api: {
      home: { connectorResources: { context: async () => context, access: async () => 'local' } },
    },
    homeState: {
      accountId: context.account,
      sessionVersion: context.session,
      desktopAccess: 'home',
      chatBeingId: 'being',
      beingProfileId: binding.being_profile_id,
    },
  } as unknown as AppModel;
  const updated = { ...tool, enabled: true, available: true, revision: tool.revision + 1 };
  const post = vi.fn(async () => Response.json([updated]));
  const root = 'beings://desktop/v1/me/kit-installations/' + binding.installation_id;
  vi.stubGlobal('fetch', async (url: string, request: RequestInit) => {
    if (request.method === 'POST') {
      expect(url).toBe(root + '/connector-tools/enable-all');
      expect(JSON.parse(String(request.body))).toEqual({
        tools: [
          {
            component_id: binding.component_id,
            connection_id: account.id,
            export: binding.export,
            contract_digest: binding.contract_digest,
            request_id: binding.request_id,
            expected_revision: binding.expected_revision,
            being_profile_id: binding.being_profile_id,
            enabled: true,
            confirm_write: true,
          },
        ],
      });
      return post();
    }
    expect(request.method).toBe('GET');
    if (url.endsWith('/heart')) return Response.json({ configured: true, conflicted: false });
    if (url === root)
      return Response.json({
        id: binding.installation_id,
        status: 'ready',
        desired_state: 'enabled',
        root_release_id: 'release',
      });
    if (url.endsWith('/being-access')) return Response.json(access);
    if (url.endsWith('/connector-tools')) return Response.json([tool]);
    if (url.endsWith('/connector')) return Response.json({ accounts: [account], skills: [] });
    return Response.json({});
  });
  const current = () => true;
  const item = {
    action: binding,
    binding: { ...binding, accessRevision: access.revision },
    writes: !tool.read_only,
  };
  return {
    binding,
    account,
    access,
    tool,
    post,
    updated,
    read: () => runChatConnectorAction(app, binding, 'read', current),
    enable: (writes = item.writes) => enableChatConnectorBatch(app, [{ ...item, writes }], current),
  };
}

it('confirms a scoped write using the unchanged Home request and an independent status read', async () => {
  const f = setup();
  expect(await f.read()).toMatchObject({
    accountName: f.account.id,
    writes: true,
    status: 'available',
  });
  expect(f.post).not.toHaveBeenCalled();
  expect(await f.enable()).toEqual({ statuses: ['ready'] });
  Object.assign(f.tool, f.updated);
  expect(await f.read()).toMatchObject({ status: 'ready' });
  expect(await f.enable()).toEqual({ rejected: true });
  expect(f.post).toHaveBeenCalledOnce();
});

it('does not upgrade a reviewed read-only request even with unchanged revision and digest', async () => {
  const f = setup();
  f.tool.read_only = true;
  expect(await f.read()).toMatchObject({ writes: false, status: 'available' });
  f.tool.read_only = false;
  expect(await f.enable(false)).toEqual({ rejected: true });
  expect(f.post).not.toHaveBeenCalled();
});

it('does not submit after a Being change, account revocation or required reauthorization', async () => {
  const f = setup();
  for (const state of [
    { requires_adoption: true },
    { requires_adoption: false, status: 'reauth_required' },
    { status: 'ready', grant_revoked: true },
  ]) {
    Object.assign(f.account, state);
    expect(await f.enable()).toEqual({ rejected: true });
  }
  f.account.grant_revoked = false;
  f.access.being_profile_id = f.binding.being_profile_id = crypto.randomUUID();
  expect(await f.enable()).toEqual({ rejected: true });
  expect(f.post).not.toHaveBeenCalled();
});

it('does not accept an ambiguous or changed contract receipt', async () => {
  const f = setup();
  f.post.mockResolvedValueOnce(Response.json([f.updated, f.updated]));
  expect(await f.enable()).toEqual({ rejected: true });
  const other = setup();
  other.updated.contract_digest = 'different';
  expect(await other.enable()).toEqual({ rejected: true });
});

it('can verify a lost receipt by reading the same account without replaying the write', async () => {
  const f = setup();
  f.post.mockRejectedValueOnce(new Error('Connection closed'));
  await expect(f.enable()).rejects.toThrow('Connection closed');
  Object.assign(f.tool, f.updated);
  expect(await f.read()).toMatchObject({ status: 'ready' });
  expect(f.post).toHaveBeenCalledOnce();
});

it('invalidates an old review after access is disabled and enabled again', async () => {
  const f = setup();
  expect(await f.read()).toMatchObject({ status: 'available' });
  f.access.enabled = false;
  f.access.revision++;
  expect(await f.enable()).toEqual({ rejected: true });
  f.access.enabled = true;
  f.access.revision++;
  expect(await f.enable()).toEqual({ rejected: true });
  expect(f.post).not.toHaveBeenCalled();
});
