import { describe, expect, it } from 'vitest';
import { botAccessDenied } from '../../desktop/renderer/connectors/models/feishu';
import { appMethods } from '../../web/app-routes';
import { connectorResourceMethods } from '../../desktop/shared/home/connectors';
import {
  feishuBotPath,
  parseFeishuBot,
  validFeishuRequest,
} from '../../desktop/shared/home/feishu';
import {
  feishuEntry,
  isFeishuBotKit,
  isFeishuEntry,
  localKitFor,
} from '../../desktop/renderer/connectors/models/catalog';
import type { HomeConnectorCatalogItem } from '../../desktop/shared/home/api';

const channel_id = '12345678-1234-4567-8910-123456789abc';
const bot = { being_id: 'test', state: 'connected', app_id: 'cli_example' };
const command = (action: unknown) =>
  validFeishuRequest({ expected_being_id: bot.being_id, action });

describe('Feishu bot resource', () => {
  it('distinguishes release checks from registration and rejects conflicting online claims', () => {
    const starting = { being_id: 'test', state: 'starting' };
    for (const publication_status of ['reviewing', 'unpublished', 'rejected', 'unknown']) {
      const waiting = { ...starting, publication_status };
      expect(parseFeishuBot(waiting)?.publication_status).toBe(publication_status);
      expect(parseFeishuBot({ ...waiting, registration_id: channel_id })).toBeUndefined();
      expect(parseFeishuBot({ ...bot, publication_status })).toBeUndefined();
    }
    for (const publication_status of ['published', 'updating']) {
      expect(parseFeishuBot({ ...bot, publication_status })?.state).toBe('connected');
      expect(parseFeishuBot({ ...starting, publication_status })).toBeUndefined();
    }
    expect(parseFeishuBot({ ...bot, publication_status: 'invalid' })).toBeUndefined();
    expect(parseFeishuBot(bot)?.state).toBe('connected');
  });
  it('distinguishes Home access restrictions from Feishu permissions and network errors', () => {
    expect(botAccessDenied({ status: 403, code: 'access_denied' })).toBe(true);
    expect(botAccessDenied({ status: 403, code: 'insufficient_scope' })).toBe(true);
    expect(botAccessDenied({ status: 403, code: 'feishu_bot_permission_denied' })).toBe(false);
    expect(botAccessDenied({ status: 401, code: 'access_denied' })).toBe(false);
    expect(botAccessDenied(new TypeError('network'))).toBe(false);
  });

  it('only accepts targeted commands on the fixed route', () => {
    expect(connectorResourceMethods(feishuBotPath)).toEqual(['GET', 'PUT']);
    expect(connectorResourceMethods(feishuBotPath + '/other')).toBeUndefined();
    expect(appMethods(feishuBotPath)).toEqual(['GET', 'PUT']);
    expect(appMethods(feishuBotPath + '/other')).toEqual([]);
    expect(validFeishuRequest({ action: 'unlink' })).toBe(false);
    for (const action of ['begin', 'poll', 'disable', 'resume', 'unlink'])
      expect(command(action)).toBe(true);
    expect(command({ configure: { setting: 'pair_owner', enabled: true } })).toBe(true);
    expect(command({ configure: { setting: 'owner_verified', enabled: true } })).toBe(false);
    expect(command({ configure: { setting: 'proactive', enabled: true }, extra: true })).toBe(
      false,
    );
  });
  it('accepts only targeted registration commands with a single UUID', () => {
    for (const name of ['reopen', 'cancel']) {
      expect(command({ [name]: { registration_id: channel_id } })).toBe(true);
      expect(command(name)).toBe(false);
      expect(command({ [name]: { registration_id: 'bad' } })).toBe(false);
      expect(command({ [name]: { registration_id: channel_id, extra: true } })).toBe(false);
    }
    const registration = { registration_id: channel_id };
    expect(command({ reopen: registration, cancel: registration })).toBe(false);
  });
  it('distinguishes a resumable request from actual bot startup and validates reopened links', () => {
    const read = { being_id: 'bot', state: 'starting', registration_id: channel_id };
    expect(parseFeishuBot(read)).toEqual({ ...read, state: 'pending' });
    expect(parseFeishuBot({ ...read, registration_id: undefined })?.state).toBe('starting');
    expect(parseFeishuBot({ ...read, registration_id: 'bad' })).toBeUndefined();
    expect(parseFeishuBot({ ...read, app_id: 'cli_example' })).toBeUndefined();
    expect(parseFeishuBot({ ...bot, registration_id: channel_id })).toBeUndefined();
    const verification_url = 'https://open.feishu.cn/confirm';
    const pending = { ...read, state: 'pending', verification_url };
    expect(parseFeishuBot(pending)).toEqual(pending);
    expect(parseFeishuBot({ ...read, verification_url })).toBeUndefined();
    expect(parseFeishuBot({ ...pending, verification_url: 'https://example.org' })).toBeUndefined();
  });
  it('restricts tool commands to installation and scoped reads', () => {
    const tool = (command: unknown) => ({ tool: { channel_id, command } });
    expect(command(tool({ install: {} }))).toBe(true);
    expect(command(tool({ read: { tool: 'list_chats' } }))).toBe(true);
    expect(
      command(tool({ read: { tool: 'list_messages', target: 'group', page_token: 'page' } })),
    ).toBe(true);
    expect(command(tool({ read: { tool: 'list_messages' } }))).toBe(false);
    expect(command(tool({ read: { tool: 'send_message', target: 'group' } }))).toBe(false);
    expect(command(tool({ set: { tool: 'list_chats', enabled: true } }))).toBe(false);
  });
  it('allows only the trusted confirmation sites and valid app identifiers', () => {
    const pending = (verification_url: string) =>
      parseFeishuBot({ ...bot, state: 'pending', verification_url });
    expect(pending('https://accounts.feishu.cn/confirm')?.state).toBe('pending');
    expect(pending('https://open.feishu.cn/confirm')?.state).toBe('pending');
    for (const url of [
      'http://open.feishu.cn',
      'https://open.feishu.cn.example.org',
      'https://user@accounts.feishu.cn',
      'not a URL',
    ])
      expect(pending(url)).toBeUndefined();
    expect(parseFeishuBot({ ...bot, app_id: 'cli_example&redirect=other' })).toBeUndefined();
  });
  it('rejects invalid challenges, duplicate readers and tools for offline bots', () => {
    const settings = { private_chat: true, group_mention: true, proactive: false };
    const item = { tool: 'list_chats', enabled: true };
    const tools = { channel_id, installation_id: null, items: [item] };
    expect(parseFeishuBot({ ...bot, settings, tools })?.tools?.installation_id).toBeNull();
    expect(
      parseFeishuBot({ ...bot, settings: { ...settings, pairing_receipt: 'bad' } }),
    ).toBeUndefined();
    expect(parseFeishuBot({ ...bot, tools: { ...tools, items: [item, item] } })).toBeUndefined();
    expect(parseFeishuBot({ ...bot, state: 'offline', tools })).toBeUndefined();
  });
});

describe('Feishu catalog destination', () => {
  it('keeps personal releases independent of the built-in bot and its connection state', () => {
    const kit: HomeConnectorCatalogItem = {
      name: 'Feishu',
      kit_id: 'home/feishu',
      release_id: 'release',
      version: '1',
      description: '',
      runtimes: ['cloud'],
      requires_accounts: true,
      account_providers: ['feishu'],
      category: '',
      availability: 'listed',
      unavailable_reason: null,
      installation_ids: ['active'],
      icon_url: 'https://example.org/feishu.png',
    };
    const botKit = { ...kit, account_providers: ['feishu_app_bot'] };
    expect(isFeishuBotKit(botKit)).toBe(true);
    expect(isFeishuBotKit({ ...botKit, runtimes: ['local'] })).toBe(false);
    expect(isFeishuBotKit({ ...kit, kit_id: 'other/report' })).toBe(false);
    expect(isFeishuBotKit({ ...kit, account_providers: ['feishu', 'feishu_app_bot'] })).toBe(false);
    expect(isFeishuBotKit(kit)).toBe(false);
    expect(isFeishuBotKit({ ...kit, installation_ids: [] })).toBe(false);
    const entry = feishuEntry([kit], 'Feishu Bot', '', false);
    expect(entry.icon_url).toBe(kit.icon_url);
    expect(entry.installation_ids).toEqual([]);
    expect(entry.bound).toBe(false);
    expect(entry.release_id).not.toBe(kit.release_id);
    expect(feishuEntry([], 'Feishu Bot', '', true).bound).toBe(true);
    expect(isFeishuEntry(entry)).toBe(true);
    expect(isFeishuEntry(kit)).toBe(false);
    expect(
      localKitFor(entry, [{ name: 'Feishu' } as Parameters<typeof localKitFor>[1][number]]),
    ).toBeUndefined();
  });
});
