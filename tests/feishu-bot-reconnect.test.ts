import { afterEach, expect, test, vi } from 'vitest';
import { homeConnectorResources } from '../desktop/renderer/shared/services/home-connector-resources';
import { feishuBotPath } from '../desktop/shared/home/feishu';
import { connectorCards } from '../desktop/renderer/chat/models/connector-cards';
import type { ChatItem } from '../desktop/renderer/chat/models/chat';
import { runChatConnectorAction } from '../desktop/renderer/connectors/services/chat-connectors';
import { isFeishuEntry } from '../desktop/renderer/connectors/models/catalog';
import type { AppModel } from '../desktop/renderer/app/models/app';
import {
  CHAT_HOME_PLACE,
  chatConnectorAction,
  feishuBotSettings,
} from '../desktop/shared/chat/connectors';

const action = { kind: 'connect', releaseId: feishuBotSettings } as const;
const scene = { sceneId: 'main', strict: true };
function turn(text: string, answer = 'Use settings') {
  return [
    { kind: 'message', id: 'user', role: 'user', sceneId: 'main', text },
    { kind: 'message', id: 'reply', role: 'being', sceneId: 'main', text: answer },
  ] as ChatItem[];
}
test('the current desktop question gets one built-in destination without a market receipt', () => {
  for (const query of [
    '如何连接飞书机器人',
    '怎么重新连接飞书 Bot？',
    '帮我接入 Feishu Bot',
    '飞书机器人如何连接',
  ]) {
    const messages = turn(query);
    const entries = connectorCards(messages, scene, true).get('reply');
    expect([...entries!.values()]).toEqual([{ action }]);
    expect(connectorCards(messages, scene).size).toBe(0);
    expect(connectorCards(messages, { ...scene, sceneId: 'other' }, true).size).toBe(0);
  }
  expect(chatConnectorAction(action)).toEqual(action);
});
test('never derive a bot card from replies, unrelated requests or an old turn', () => {
  for (const q of [
    '不要连接飞书机器人',
    '断开飞书机器人',
    '如何连接飞书账号',
    '帮我开通飞书 CLI',
    '请解释「如何连接飞书机器人」',
  ]) {
    expect(connectorCards(turn(q, '如何连接飞书机器人'), scene, true).size).toBe(0);
  }
  const messages = turn('如何连接飞书机器人');
  expect(connectorCards([...messages, ...turn('thanks')], scene, true).size).toBe(0);
  Object.assign(messages[1], { streaming: true });
  expect(connectorCards(messages, scene, true).size).toBe(0);
});

test('a market receipt and a bot question share one destination', () => {
  const reference = CHAT_HOME_PLACE + '/abc00000-0000-4000-8000-000000000001';
  const receipt = JSON.stringify({ _connector_action_v1: { kind: 'connect', reference } });
  const messages = turn('如何连接飞书机器人', receipt);
  expect(connectorCards(messages, scene).get('reply')?.size).toBe(1);
  const entries = connectorCards(messages, scene, true).get('reply');
  expect([...entries!.values()]).toEqual([{ action }]);
});

afterEach(() => vi.unstubAllGlobals());
function fixture() {
  const endpoint = 'https://example.invalid';
  const openAppSettings = vi.fn();
  const context = { account: 'a', session: 3, endpoint, canWriteFiles: false };
  const app = {
    snapshot: { settings: { endpoint, being: 'bot-being', hasToken: true } },
    api: {
      home: { connectorResources: { context: async () => context, access: async () => 'fixture' } },
    },
    openAppSettings,
  } as unknown as AppModel;
  const state: Record<string, unknown> = {
    being_id: 'bot-being',
    state: 'not_connected',
    previously_connected: true,
  };
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    expect(init.method).toBe('GET');
    if (url.endsWith('/heart'))
      return Response.json({ configured: true, heart_being_id: 'bot-being', origin: endpoint });
    expect(url).toBe('beings://desktop/v1/me/feishu-bot');
    return Response.json(state);
  });
  vi.stubGlobal('fetch', fetch);
  const run = (operation: 'read' | 'connect') =>
    runChatConnectorAction(app, action, operation, () => true);
  return { run, openAppSettings, state, fetch, context, app };
}
test('a verified reconnect card opens built-in settings without another network round trip', async () => {
  const { run, openAppSettings, fetch } = fixture();
  expect(await run('read')).toMatchObject({ status: 'available', botReconnect: true });
  expect(openAppSettings).not.toHaveBeenCalled();
  fetch.mockRejectedValue(new TypeError('offline'));
  await run('connect');
  expect(openAppSettings).toHaveBeenCalledTimes(1);
  const entry = openAppSettings.mock.calls[0][0];
  expect(isFeishuEntry(entry)).toBe(true);
  expect(entry).toMatchObject({ expectedBeingId: 'bot-being', bound: false });
  expect(fetch).toHaveBeenCalledTimes(2);
});
test.each([{ session: 4 }, { account: 'other' }, { endpoint: 'https://other.invalid' }])(
  'a previous connection card cannot open settings after context change %j',
  async (change) => {
    const { run, openAppSettings, context } = fixture();
    await run('read');
    Object.assign(context, change);
    expect(await run('connect')).toBeNull();
    expect(openAppSettings).not.toHaveBeenCalled();
  },
);
test('a previous card cannot open settings after changing the desktop Being', async () => {
  const { run, openAppSettings, app } = fixture();
  await run('read');
  Object.assign(app.snapshot!.settings, { being: 'other' });
  expect(await run('connect')).toBeNull();
  expect(openAppSettings).not.toHaveBeenCalled();
});
test('a new status read supersedes a disconnected card and still rejects another Being', async () => {
  const { run, openAppSettings, state } = fixture();
  await run('read');
  state.state = 'connected';
  expect(await run('read')).toMatchObject({ status: 'ready', botReconnect: false });
  state.being_id = 'another';
  expect(await run('connect')).toBeNull();
  expect(openAppSettings).not.toHaveBeenCalled();
});
test('a pending registration without URL still opens the existing application flow', async () => {
  const { run, openAppSettings, state } = fixture();
  Object.assign(state, {
    previously_connected: false,
    state: 'starting',
    registration_id: '00000000-0000-4000-8000-000000000001',
  });
  expect(await run('read')).toMatchObject({ botReconnect: false });
  expect(await run('connect')).toMatchObject({ botReconnect: false, status: 'available' });
  expect(openAppSettings.mock.calls[0][0].bound).toBe(true);
});

test.each([
  ['GET', 503, 2],
  ['GET', 403, 1],
  ['GET', 401, 1],
  ['PUT', 502, 1],
] as const)('%s status %i is attempted %i time(s)', async (method, status, count) => {
  const { fetch, context } = fixture();
  fetch.mockImplementation(async () => Response.json({ error: 'simulated' }, { status }));
  const resources = homeConnectorResources({
    context: async () => context,
    access: async () => 'fixture',
  });
  await expect(
    resources.request(
      context,
      feishuBotPath,
      method,
      method === 'PUT' ? { action: 'begin', expected_being_id: 'bot-being' } : undefined,
    ),
  ).rejects.toMatchObject({ status });
  expect(fetch).toHaveBeenCalledTimes(count);
});

test('leaving the detail cancels a scheduled status retry', async () => {
  const { fetch, context } = fixture();
  const controller = new AbortController();
  fetch.mockRejectedValueOnce(new TypeError('offline'));
  const resources = homeConnectorResources({
    context: async () => context,
    access: async () => 'fixture',
  });
  const read = resources.request(context, feishuBotPath, 'GET', undefined, controller.signal);
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  controller.abort();
  await expect(read).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetch).toHaveBeenCalledTimes(1);
});
