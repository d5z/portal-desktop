export const feishuBotPath = '/v1/me/feishu-bot';
export const feishuAppId = /^cli_[a-zA-Z0-9_]{4,76}$/;
export const feishuChatUrl = (id: string) =>
  'https://applink.feishu.cn/client/bot/open?appId=' + id;
const uuid = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const receipt = /^[a-f0-9]{32}$/;
const publicationPending = ['reviewing', 'unpublished', 'rejected', 'unknown'] as const;
const publicationLive = ['published', 'updating'] as const;
const states = [
  'not_connected',
  'pending',
  'expired',
  'check_app',
  'starting',
  'connected',
  'offline',
  'disabled',
] as const;
const switches = ['private_chat', 'group_mention', 'proactive', 'allow_other_mentions'] as const;
const actions = ['begin', 'poll', 'disable', 'resume', 'unlink'] as const;
export const feishuReadTools = [
  'list_chats',
  'search_chats',
  'list_messages',
  'get_message',
  'get_wiki_node',
  'fetch_document',
] as const;
export type FeishuReadTool = (typeof feishuReadTools)[number];
export type FeishuSetting = (typeof switches)[number];
export type FeishuRead = { tool: FeishuReadTool; target?: string; page_token?: string };
export type FeishuAction =
  | (typeof actions)[number]
  | { reopen: { registration_id: string } }
  | { cancel: { registration_id: string } }
  | { connect: { app_id: string; app_secret: string } }
  | {
      configure: {
        setting: FeishuSetting | 'pair_owner' | 'allow_other_mentions_with_cli';
        enabled: boolean;
      };
    }
  | {
      tool: {
        channel_id: string;
        command: { install: Record<string, never> } | { read: FeishuRead };
      };
    };

export function feishuRegistrationId(action?: FeishuAction) {
  if (typeof action !== 'object') return;
  if ('reopen' in action) return action.reopen.registration_id;
  if ('cancel' in action) return action.cancel.registration_id;
}

export interface FeishuBot {
  being_id: string;
  state: (typeof states)[number];
  previously_connected?: boolean;
  publication_status?: (typeof publicationPending)[number] | (typeof publicationLive)[number];
  registration_id?: string;
  verification_url?: string;
  app_id?: string;
  settings?: {
    private_chat: boolean;
    group_mention: boolean;
    proactive: boolean;
    allow_other_mentions?: boolean;
    owner_verified?: boolean;
    pairing_code?: string;
    pairing_receipt?: string;
  };
  tools?: {
    channel_id: string;
    installation_id?: string | null;
    items: { tool: FeishuReadTool; enabled: boolean }[];
    output?: Record<string, unknown>;
  };
}

const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const matches = (v: unknown, pattern: RegExp) => typeof v === 'string' && pattern.test(v);
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T =>
  typeof v === 'string' && list.some((item) => item === v);
const only = (obj: Record<string, unknown>, ...keys: string[]) =>
  Object.keys(obj).every((key) => keys.includes(key));

export function validFeishuRequest(
  value: unknown,
): value is { expected_being_id: string; action: FeishuAction } {
  if (
    !record(value) ||
    !only(value, 'expected_being_id', 'action') ||
    typeof value.expected_being_id !== 'string' ||
    !value.expected_being_id.trim()
  )
    return false;
  const a = value.action;
  if (oneOf(actions, a)) return true;
  if (!record(a) || Object.keys(a).length !== 1) return false;
  if ('reopen' in a || 'cancel' in a) {
    const registration = 'reopen' in a ? a.reopen : a.cancel;
    return (
      record(registration) &&
      only(registration, 'registration_id') &&
      matches(registration.registration_id, uuid)
    );
  }
  const { connect, configure, tool } = a;
  if (record(connect))
    return (
      only(connect, 'app_id', 'app_secret') &&
      matches(connect.app_id, feishuAppId) &&
      typeof connect.app_secret === 'string' &&
      connect.app_secret.trim().length >= 10 &&
      connect.app_secret.length <= 256
    );
  if (record(configure))
    return (
      only(configure, 'setting', 'enabled') &&
      typeof configure.enabled === 'boolean' &&
      (oneOf(switches, configure.setting) ||
        ((configure.setting === 'pair_owner' ||
          configure.setting === 'allow_other_mentions_with_cli') &&
          configure.enabled))
    );
  if (
    !record(tool) ||
    !only(tool, 'channel_id', 'command') ||
    !matches(tool.channel_id, uuid) ||
    !record(tool.command) ||
    Object.keys(tool.command).length !== 1
  )
    return false;
  const { install, read } = tool.command;
  if (record(install)) return !Object.keys(install).length;
  return (
    record(read) &&
    only(read, 'tool', 'target', 'page_token') &&
    oneOf(feishuReadTools, read.tool) &&
    (read.tool === 'list_chats'
      ? read.target === undefined
      : typeof read.target === 'string' && !!read.target.trim()) &&
    (read.page_token === undefined || typeof read.page_token === 'string')
  );
}

export function parseFeishuBot(v: unknown): FeishuBot | undefined {
  if (!record(v) || typeof v.being_id !== 'string' || !v.being_id.trim() || !oneOf(states, v.state))
    return;
  const { being_id, state, registration_id, app_id, settings, tools, publication_status } = v;
  if (
    publication_status !== undefined &&
    !(
      (state === 'starting' &&
        registration_id === undefined &&
        oneOf(publicationPending, publication_status)) ||
      (state === 'connected' && oneOf(publicationLive, publication_status))
    )
  )
    return;
  if (registration_id !== undefined) {
    if (typeof registration_id !== 'string' || !uuid.test(registration_id)) return;
    if (app_id !== undefined || settings !== undefined || tools !== undefined) return;
    // Home omits the link on status reads. Only a registration ID distinguishes
    // a resumable application from a bot that has already started binding.
    if (state === 'starting' && v.verification_url === undefined)
      return { being_id, state: 'pending', registration_id };
    if (state !== 'pending') return;
  }
  if (state === 'pending') {
    if (typeof v.verification_url !== 'string' || !URL.canParse(v.verification_url)) return;
    const url = new URL(v.verification_url);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      !['https://accounts.feishu.cn', 'https://open.feishu.cn'].includes(url.origin)
    )
      return;
    return { being_id, state, registration_id, verification_url: url.href };
  }
  if (app_id !== undefined && !matches(app_id, feishuAppId)) return;
  if (settings !== undefined) {
    if (
      !record(settings) ||
      typeof settings.private_chat !== 'boolean' ||
      typeof settings.group_mention !== 'boolean' ||
      typeof settings.proactive !== 'boolean'
    )
      return;
    if (
      ['allow_other_mentions', 'owner_verified'].some(
        (key) => settings[key] !== undefined && typeof settings[key] !== 'boolean',
      )
    )
      return;
    if (
      ['pairing_code', 'pairing_receipt'].some(
        (key) => settings[key] !== undefined && !matches(settings[key], receipt),
      )
    )
      return;
  }
  if (tools !== undefined) {
    if (
      state !== 'connected' ||
      !record(tools) ||
      !matches(tools.channel_id, uuid) ||
      (tools.installation_id != null && !matches(tools.installation_id, uuid))
    )
      return;
    if (
      !Array.isArray(tools.items) ||
      tools.items.length > feishuReadTools.length ||
      !tools.items.every(
        (item) =>
          record(item) && oneOf(feishuReadTools, item.tool) && typeof item.enabled === 'boolean',
      ) ||
      new Set(tools.items.map((item) => item.tool)).size !== tools.items.length ||
      (tools.output !== undefined && !record(tools.output))
    )
      return;
  }
  if (state === 'not_connected' && typeof v.previously_connected === 'boolean')
    return { being_id, state, previously_connected: v.previously_connected };
  return {
    being_id,
    state,
    app_id,
    settings,
    tools,
    ...(publication_status === undefined ? {} : { publication_status }),
  } as FeishuBot;
}
