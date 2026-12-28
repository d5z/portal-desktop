import { afterEach, expect, test, vi } from 'vitest';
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
  const context = { account: 'a', session: 3, endpoint };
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
  return { run, openAppSettings, state, fetch };
}
test('disconnected bot opens only built-in settings and revalidates on click', async () => {
  const { run, openAppSettings, state, fetch } = fixture();
  expect(await run('read')).toMatchObject({ status: 'available', reconnect: true });
  expect(openAppSettings).not.toHaveBeenCalled();
  await run('connect');
  expect(isFeishuEntry(openAppSettings.mock.calls[0][0])).toBe(true);
  Object.assign(state, { state: 'connected' });
  expect(await run('connect')).toMatchObject({ status: 'ready', reconnect: false });
  state.being_id = 'another';
  expect(await run('connect')).toBeNull();
  expect(openAppSettings).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledTimes(8);
});
test('a pending registration without URL still opens the existing application flow', async () => {
  const { run, openAppSettings, state } = fixture();
  state.previously_connected = false;
  expect(await run('read')).toMatchObject({ reconnect: false });
  Object.assign(state, {
    state: 'starting',
    registration_id: '00000000-0000-4000-8000-000000000001',
  });
  expect(await run('connect')).toMatchObject({ reconnect: false, status: 'available' });
  expect(openAppSettings.mock.calls[0][0].bound).toBe(true);
});
