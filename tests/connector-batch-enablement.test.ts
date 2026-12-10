import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppModel } from '../desktop/renderer/app/models/app';
import { enableChatConnectorTools } from '../desktop/renderer/app/services/chat-connectors';
import type { ChatConnectorToolBinding } from '../desktop/shared/chat-connectors';

const installation = '10000000-0000-4000-8000-000000000001';
const component = '10000000-0000-4000-8000-000000000002';
const connection = '10000000-0000-4000-8000-000000000003';
const profile = '10000000-0000-4000-8000-000000000004';
const account = '10000000-0000-4000-8000-000000000005';
const endpoint = 'https://dev.beings.town/being-home';
const app = {
  api: { home: { connectorResources: {
    context: async () => ({ account, endpoint, session: 1 }),
    access: async () => 'fixture',
  } } },
  homeState: { desktopAccess: 'home', chatBeingId: profile, accountId: account, sessionVersion: 1 },
} as unknown as AppModel;

function bindings(): ChatConnectorToolBinding[] {
  return ['create_calendar_event', 'create_task', 'create_document'].map((exportName, index) => ({
    kind: 'connector_tool_enablement', version: 1, status: 'confirmation_required',
    installation_id: installation, component_id: component, connection_id: connection,
    being_profile_id: profile, expires_at: new Date(Date.now() + 60_000).toISOString(),
    request_id: '10000000-0000-4000-8000-00000000000' + (index + 6),
    contract_digest: 'fixture-' + index, export: exportName, expected_revision: index,
  }));
}

afterEach(() => vi.unstubAllGlobals());

describe('chat Connector batch enablement', () => {
  it('submits three confirmed tools in one request and matches the returned states by tool', async () => {
    const selected = bindings();
    const fetchFixture = vi.fn(async (url: string) => url.endsWith('/heart')
      ? Response.json({ configured: true, conflicted: false })
      : Response.json(selected.map((action, i) => ({
        component_id: action.component_id, connection_id: action.connection_id, export: action.export,
        enabled: true, available: i === 0,
      })).reverse()));
    vi.stubGlobal('fetch', fetchFixture);

    expect(await enableChatConnectorTools(app, selected, () => true)).toEqual({
      [selected[0].request_id]: 'ready',
      [selected[1].request_id]: 'unavailable',
      [selected[2].request_id]: 'unavailable',
    });
    expect(fetchFixture).toHaveBeenCalledTimes(2);
    expect(fetchFixture).toHaveBeenLastCalledWith(
      'beings://desktop/v1/me/kit-installations/' + installation + '/connector-tools/enable-all',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ tools: selected.map(action => ({
          component_id: component, connection_id: connection, export: action.export,
          contract_digest: action.contract_digest, request_id: action.request_id,
          expected_revision: action.expected_revision, being_profile_id: profile,
          enabled: true, confirm_write: true,
        })) }),
      }),
    );
  });

  it('leaves Home to reject the whole batch on conflict, without retrying individual tools', async () => {
    const fetchFixture = vi.fn(async (url: string) => url.endsWith('/heart')
      ? Response.json({ configured: true, conflicted: false })
      : Response.json({ error: 'kit_connector_tool_revision_changed' }, { status: 409 }));
    vi.stubGlobal('fetch', fetchFixture);

    await expect(enableChatConnectorTools(app, bindings(), () => true)).rejects.toMatchObject({ status: 409 });
    expect(fetchFixture).toHaveBeenCalledTimes(2);
    expect(fetchFixture).toHaveBeenLastCalledWith(expect.stringMatching(/\/enable-all$/), expect.objectContaining({ method: 'POST' }));
  });

  it('rejects a mixed-account selection before issuing any Home requests', async () => {
    const fetchFixture = vi.fn();
    vi.stubGlobal('fetch', fetchFixture);
    const selected = bindings();
    selected[1].connection_id = account;

    expect(await enableChatConnectorTools(app, selected, () => true)).toBeNull();
    expect(fetchFixture).not.toHaveBeenCalled();
  });
});
