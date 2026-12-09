import { describe, expect, it, vi } from 'vitest';
import type { AppModel } from '../desktop/renderer/app/models/app';
import { runChatConnectorAction } from '../desktop/renderer/app/services/chat-connectors';
import { completeToolActivity, newToolActivity } from '../desktop/renderer/chat/models/tool-activity';

vi.mock('../desktop/shared/home', async importOriginal => ({
  ...await importOriginal<typeof import('../desktop/shared/home')>(),
  HOME_DEV: true,
}));

const installation = '10000000-0000-4000-8000-000000000001';
const component = '10000000-0000-4000-8000-000000000002';
const account = '10000000-0000-4000-8000-000000000003';
const profile = '10000000-0000-4000-8000-000000000004';
const release = '10000000-0000-4000-8000-000000000005';
const prepare = `kit_prepare_tool_enablement installation_id="${installation}" component_id="${component}" connection_id="${account}" export="create_calendar_event"`;
const list = `kit_list_installed installation_id="${installation}" tool="feishu.create_calendar_event"`;

function receipt(body: string, summary: string, is_error = false) {
  const entry = newToolActivity([], { name: 'act', call_id: 'act', input: { body } }, 'row', 1)!;
  completeToolActivity([entry], { call_id: 'act', summary, is_error });
  return entry.connectorActions?.[0];
}

describe('DEV Connector enablement fallback', () => {
  it('uses exact Home tool arguments when the two-step receipt is truncated', () => {
    expect(receipt(list + '\n' + prepare, '[being-home-dev] [act ✓ 2step completed] act 2步: kit_list_installed → {')).toMatchObject({
      kind: 'connector_tool_enablement_lookup', installation_id: installation, component_id: component,
      connection_id: account, export: 'create_calendar_event',
    });
    expect(receipt(list, '[being-home-dev] [act ✓ 1step completed] {')).toMatchObject({
      kind: 'connector_tool_enablement_lookup', installation_id: installation, export: 'create_calendar_event',
    });
    expect(receipt(prepare, '[being-home] [act ✓ 1step completed] {')).toBeUndefined();
    expect(receipt(prepare, '[being-home-dev] [act ✓ 1step completed] {', true)).toBeUndefined();
    expect(receipt('kit_search_tools query="创建日程"', '[being-home-dev] [act ✓ 1step completed] {')).toBeUndefined();
  });

  it('only offers confirmation for a unique authorized disabled Feishu tool', async () => {
    const action = receipt(list, '[being-home-dev] [act ✓ 1step completed] {')!;
    const endpoint = 'https://dev.beings.town/being-home';
    const app = {
      api: { home: { connectorResources: { context: async () => ({ account, endpoint, session: 1 }), access: async () => 'fixture' } } },
      homeState: { desktopAccess: 'home', chatBeingId: profile, accountId: account, sessionVersion: 1 },
    } as unknown as AppModel;
    const tool = { component_id: component, connection_id: account, action: 'feishu.create_calendar_event',
      export: 'create_calendar_event', revision: 5, contract_digest: 'fixture', account_authorized: true, enabled: false };
    let tools = [tool];
    const fetchFixture = vi.fn(async (url: string, init: RequestInit) => {
      expect(init.method).toBe('GET');
      const value = url.endsWith('/heart') ? { configured: true, conflicted: false }
        : url.endsWith('/being-access') ? { enabled: true, being_profile_id: profile }
        : url.endsWith('/connector-tools') ? tools
        : url.endsWith('/connector') ? { name: 'Feishu', skills: [], accounts: [{ id: account, usable: true, installation_ids: [installation] }] }
        : url.includes('/app-catalog/') ? { kind: 'cloud_connector', app: { name: 'Feishu', release_id: release, account_providers: ['feishu'] } }
        : { status: 'ready', desired_state: 'enabled', root_release_id: release };
      return Response.json(value);
    });
    vi.stubGlobal('fetch', fetchFixture);
    try {
      const read = () => runChatConnectorAction(app, action, 'read', () => true);
      expect(await read()).toMatchObject({ status: 'available', toolBinding: { connection_id: account, expected_revision: 5 } });
      expect(await runChatConnectorAction(app, action, 'enable', () => true)).toBeNull();
      for (const unavailable of [
        [{ ...tool, enabled: true }],
        [{ ...tool, account_authorized: false }],
        [{ ...tool, action: 'notion.create_calendar_event' }],
        [tool, { ...tool, connection_id: profile }],
      ]) {
        tools = unavailable;
        expect(await read()).toBeNull();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
