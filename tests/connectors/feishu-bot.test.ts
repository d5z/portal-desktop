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
  isFeishuEntry,
  isFeishuKit,
  localKitFor,
} from '../../desktop/renderer/connectors/models/catalog';
import type {
  HomeConnectorCatalogItem,
  HomeConnectorInstallation,
} from '../../desktop/shared/home/api';

const channel_id = '12345678-1234-4567-8910-123456789abc';
const bot = { being_id: 'test', state: 'connected', app_id: 'cli_example' };
const command = (action: unknown) =>
  validFeishuRequest({ expected_being_id: bot.being_id, action });

describe('Feishu bot resource', () => {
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
    expect(command('disable')).toBe(true);
    expect(command({ configure: { setting: 'pair_owner', enabled: true } })).toBe(true);
    expect(command({ configure: { setting: 'owner_verified', enabled: true } })).toBe(false);
    expect(command({ configure: { setting: 'proactive', enabled: true }, extra: true })).toBe(
      false,
    );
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
  it('keeps local kits and third-party kits distinct and preserves active personal connections', () => {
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
    };
    const installed = [{ id: 'active', desired_state: 'enabled' }] as HomeConnectorInstallation[];
    expect(isFeishuKit({ ...kit, runtimes: ['local'] })).toBe(false);
    expect(isFeishuKit({ ...kit, kit_id: 'other/report' })).toBe(false);
    const entry = feishuEntry(
      [kit, { ...kit, installation_ids: ['removed'] }],
      installed,
      'Feishu',
      '',
      false,
    );
    expect(entry.legacy).toEqual([kit]);
    expect(isFeishuEntry(entry)).toBe(true);
    expect(isFeishuEntry(kit)).toBe(false);
    expect(
      localKitFor(entry, [{ name: 'Feishu' } as Parameters<typeof localKitFor>[1][number]]),
    ).toBeUndefined();
  });
});
