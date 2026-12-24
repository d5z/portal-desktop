import { t } from '../locales/common';
import { rememberConnectorImport } from './connector-workspace-store';
import {
  connectorImport,
  feishuBotPath,
  botReadTools,
  feishuBotStates,
  connectorResourceMethods,
  isWeixinAutoChannelPath,
  weixinAutoChannelStates,
  type ConnectorAccess,
  type ConnectorContext,
  type ConnectorResourceMethod,
  type ConnectorResources,
  type WeixinAutoChannel,
  type WeixinQR,
} from '../../../shared/home/connectors';

const importReads = new Map<string, Promise<unknown>>();

/** IPC supplies local access credentials; business requests stay visible in Network. */
export function homeConnectorResources(access: ConnectorAccess): ConnectorResources {
  async function request<T>(
    context: ConnectorContext,
    path: string,
    method: ConnectorResourceMethod = 'GET',
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    if (!connectorResourceMethods(path)?.includes(method))
      throw new Error(t('unsupportedConnectorResource'));
    const key = await access.access();
    const response = await fetch(`beings://desktop${path}`, {
      method,
      signal,
      credentials: 'omit',
      cache: 'no-store',
      headers: {
        'X-Connector-Access': key,
        'X-Home-Session': String(context.session),
        'X-Home-Endpoint': context.endpoint,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let value: any;
    try {
      value = text ? JSON.parse(text) : undefined;
    } catch {
      if (response.ok) throw new Error(t('invalidConnectorResponse'));
    }
    if (!response.ok) {
      const code =
        typeof value?.error === 'string'
          ? value.error
          : path === feishuBotPath
            ? value?.error?.code
            : undefined;
      const message = path.includes('/weixin-qr')
        ? `HTTP ${response.status}${code && /^[a-zA-Z0-9_.-]{1,80}$/.test(code) ? ` · ${code}` : ''}`
        : code || t('requestFailedHttpStatus', { status: response.status });
      throw Object.assign(new Error(message), { status: response.status, code });
    }
    if (method === 'GET' && path.startsWith('/v1/me/connector-imports/')) {
      const parsed = connectorImport(value);
      if (!parsed || parsed.import_id !== decodeURIComponent(path.split('/').at(-1)!))
        throw new Error(t('invalidWorkspaceSaveStatusResponse'));
      rememberConnectorImport(context, parsed);
      return parsed as unknown as T;
    }
    if (path === feishuBotPath) {
      if (
        typeof value?.being_id !== 'string' ||
        !value.being_id ||
        !feishuBotStates.includes(value.state)
      )
        throw new Error(t('invalidMessagingResponse'));
      if (value.state === 'pending') {
        const u = new URL(value.verification_url);
        if (
          !['https://accounts.feishu.cn', 'https://open.feishu.cn'].includes(u.origin) ||
          u.protocol !== 'https:' ||
          u.username ||
          u.password
        )
          throw new Error(t('invalidMessagingResponse'));
        return { being_id: value.being_id, state: value.state, verification_url: u.href } as T;
      }
      const settings = value.settings;
      if (
        settings !== undefined &&
        (typeof settings?.private_chat !== 'boolean' ||
          typeof settings?.group_mention !== 'boolean' ||
          typeof settings?.proactive !== 'boolean' ||
          (settings.allow_other_mentions !== undefined &&
            typeof settings.allow_other_mentions !== 'boolean') ||
          (settings.owner_verified !== undefined && typeof settings.owner_verified !== 'boolean') ||
          (settings.pairing_receipt !== undefined &&
            (typeof settings.pairing_receipt !== 'string' ||
              !/^[a-f0-9]{32}$/.test(settings.pairing_receipt))) ||
          (settings.pairing_code !== undefined &&
            (typeof settings.pairing_code !== 'string' ||
              !/^[a-f0-9]{32}$/.test(settings.pairing_code))))
      )
        throw new Error(t('invalidMessagingResponse'));
      const appId = value.app_id;
      if (
        appId !== undefined &&
        (typeof appId !== 'string' || !/^cli_[a-zA-Z0-9_]{4,76}$/.test(appId))
      )
        throw new Error(t('invalidMessagingResponse'));
      const tools = value.tools;
      if (
        tools !== undefined &&
        (value.state !== 'connected' ||
          typeof tools?.channel_id !== 'string' ||
          !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(tools.channel_id) ||
          (tools.installation_id != null &&
            (typeof tools.installation_id !== 'string' ||
              !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(tools.installation_id))) ||
          !Array.isArray(tools.items) ||
          tools.items.length > botReadTools.length ||
          !tools.items.every(
            (item: any) => botReadTools.includes(item?.tool) && typeof item.enabled === 'boolean',
          ) ||
          new Set(tools.items.map((item: any) => item.tool)).size !== tools.items.length ||
          (tools.output !== undefined &&
            (!tools.output || typeof tools.output !== 'object' || Array.isArray(tools.output))))
      )
        throw new Error(t('invalidMessagingResponse'));
      return { being_id: value.being_id, state: value.state, settings, app_id: appId, tools } as T;
    }
    if (isWeixinAutoChannelPath(path)) {
      if (
        typeof value?.enabled !== 'boolean' ||
        !weixinAutoChannelStates.includes(value.state) ||
        (value.binding_id != null && typeof value.binding_id !== 'string')
      )
        throw new Error(t('invalidMessagingResponse'));
      const channel: WeixinAutoChannel = {
        enabled: value.enabled,
        state: value.state,
        binding_id: value.binding_id || null,
        error_code:
          typeof value.error_code === 'string' && /^[a-zA-Z0-9_.-]{1,160}$/.test(value.error_code)
            ? value.error_code
            : undefined,
      };
      return channel as T;
    }
    if (path.includes('/weixin-qr') && method !== 'DELETE') {
      if (
        !value ||
        ![
          'waiting',
          'scanned',
          'needs_verification',
          'connecting',
          'ready',
          'expired',
          'cancelled',
          'failed',
        ].includes(value.state) ||
        typeof value.session_id !== 'string' ||
        !Number.isFinite(Date.parse(value.expires_at))
      )
        throw new Error(t('invalidWechatQrSignInSession'));
      const enable = value.enable;
      if (
        enable != null &&
        (enable.id !== decodeURIComponent(path.split('/')[4]) ||
          typeof enable.release_id !== 'string' ||
          ![
            'awaiting_account',
            'needs_auth',
            'preparing',
            'ready',
            'paused',
            'failed',
            'unknown',
            'cancelled',
            'expired',
          ].includes(enable.status) ||
          (enable.status === 'ready' &&
            (typeof enable.connection_id !== 'string' ||
              !enable.connection_id ||
              typeof enable.installation_id !== 'string' ||
              !enable.installation_id)))
      )
        throw new Error(t('invalidWechatConnectionStatus'));
      // Home may omit enable until the user confirms the scan.
      const qr: WeixinQR = {
        state: value.state,
        session_id: value.session_id,
        expires_at: value.expires_at,
        qr_content: typeof value.qr_content === 'string' ? value.qr_content : null,
        error_code:
          typeof value.error_code === 'string' && /^[a-zA-Z0-9_.-]{1,160}$/.test(value.error_code)
            ? value.error_code
            : null,
        enable:
          enable == null
            ? null
            : {
                id: enable.id,
                release_id: enable.release_id,
                status: enable.status,
                connection_id: enable.connection_id,
                installation_id: enable.installation_id,
              },
      };
      return qr as unknown as T;
    }
    return value as T;
  }
  return {
    context: () => access.context(),
    request<T>(
      context: ConnectorContext,
      path: string,
      method: ConnectorResourceMethod = 'GET',
      body?: unknown,
      signal?: AbortSignal,
    ): Promise<T> {
      if (method !== 'GET' || !path.startsWith('/v1/me/connector-imports/') || signal)
        return request<T>(context, path, method, body, signal);
      const key = JSON.stringify([context.session, context.endpoint, context.account, path]);
      const pending = importReads.get(key);
      if (pending) return pending as Promise<T>;
      const flight = request<T>(context, path).finally(() => importReads.delete(key));
      importReads.set(key, flight);
      return flight;
    },
  };
}
