import { describe, expect, it, vi } from 'vitest';
import type { AppModel } from '../desktop/renderer/app/models/app';
import type { ChatItem } from '../desktop/renderer/chat/models/chat';
import { connectorCards } from '../desktop/renderer/chat/models/connector-cards';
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
const searchRequest = '20000000-0000-4000-8000-000000000001';
const prepare = `kit_prepare_tool_enablement installation_id="${installation}" component_id="${component}" connection_id="${account}" export="create_calendar_event"`;
const list = `kit_list_installed installation_id="${installation}" tool="feishu.create_calendar_event"`;

function receipt(body: string, summary: string, is_error = false) {
  const entry = newToolActivity([], { name: 'act', call_id: 'act', input: { body } }, 'row', 1)!;
  completeToolActivity([entry], { call_id: 'act', summary, is_error });
  return entry.connectorActions?.[0];
}

function directSearch({
  place = 'being-home-dev',
  query = 'feishu create document',
  effect = 'write',
  failed = false,
  length = 120,
  resultPlace = 'being-home-dev',
} = {}) {
  const bytes = Buffer.alloc(56);
  Buffer.from(installation.replaceAll('-', ''), 'hex').copy(bytes, 0);
  Buffer.from(searchRequest.replaceAll('-', ''), 'hex').copy(bytes, 16);
  bytes.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000) + 600), 32);
  const result = {
    _connector_action_v1: { kind: 'enable_tool', reference: bytes.toString('base64url') },
  };
  const summary = ('[' + resultPlace + '] ' + JSON.stringify(result)).slice(0, length);
  const entry = newToolActivity([], {
    name: 'kit_search_tools', call_id: 'search', input: { effect, limit: 10, place, query },
  }, 'search-row', Date.now())!;
  completeToolActivity([entry], { name: 'kit_search_tools', call_id: 'search', summary, is_error: failed });
  return entry.connectorActions ?? [];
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

  it('recovers the exact Feishu document lookup from the clipped direct-search receipt', () => {
    expect(directSearch()).toMatchObject([{
      kind: 'connector_tool_enablement_lookup',
      request_id: searchRequest,
      installation_id: installation,
      export: 'create_document',
    }]);
    expect(directSearch({ length: 200 })).toMatchObject([{ kind: 'connector_tool_enablement_ref' }]);
    expect(directSearch({ length: 110 })).toEqual([]);
    expect(directSearch({ failed: true })).toEqual([]);
    expect(directSearch({ effect: 'read_only' })).toEqual([]);
    expect(directSearch({ place: 'being-home' })).toEqual([]);
    expect(directSearch({ resultPlace: 'being-home' })).toEqual([]);
    expect(directSearch({ query: '帮我在飞书新建文档' })).toEqual([]);
    expect(directSearch({ query: 'notion create page' })).toEqual([]);
  });

  it('retains all exact lookups when ACT only forwards the last of three enablement receipts', () => {
    const exports = ['create_task', 'create_document', 'create_calendar_event'];
    const body = exports.map(name => prepare.replace('create_calendar_event', name)).join('\n');
    const entry = newToolActivity([], { name: 'act', call_id: 'act', input: { body } }, 'row', 1)!;
    const bytes = Buffer.alloc(56);
    bytes[31] = 3;
    bytes.writeBigUInt64BE(1_900_000_000n, 32);
    const reference = bytes.toString('base64url');
    completeToolActivity([entry], {
      call_id: 'act',
      summary: '[being-home-dev] [act ✓ 3step completed] act 3步: kit_prepare_tool_enablement → {',
      structuredContent: { place: 'being-home-dev', _connector_action_v1: { kind: 'enable_tool', reference } },
    });

    const items: ChatItem[] = [
      { kind: 'message', id: 'user', role: 'user', text: '打开飞书创建任务、文档和日程的工具', streaming: false, timestamp: '', label: '', consecutive: false },
      { kind: 'run', id: 'run', entries: [entry], start: 1, end: 2, label: '', hint: '', arg: '' },
      { kind: 'message', id: 'reply', role: 'being', text: '等你确认。', streaming: false, timestamp: '', label: '', consecutive: false },
    ];
    const actions = [...connectorCards(items, {}).get('reply')!.values()];
    expect(actions).toMatchObject([
      { action: { kind: 'connector_tool_enablement_ref', reference } },
      ...exports.map(name => ({ action: { kind: 'connector_tool_enablement_lookup', export: name } })),
    ]);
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
      const documentAction = directSearch()[0];
      tools = [{ ...tool, action: 'feishu.create_document', export: 'create_document' }];
      const readDocument = () => runChatConnectorAction(app, documentAction, 'read', () => true);
      expect(await readDocument()).toMatchObject({
        status: 'available', toolBinding: { connection_id: account, export: 'create_document', request_id: searchRequest },
      });
      expect(await runChatConnectorAction(app, documentAction, 'enable', () => true)).toBeNull();
      tools.push({ ...tools[0], connection_id: profile });
      expect(await readDocument()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
