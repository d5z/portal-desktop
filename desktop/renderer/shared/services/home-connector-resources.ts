import { t } from '../locales/common';
import { feishuBotPath, parseFeishuBot } from '../../../shared/home/feishu';
import { personalPath } from '../../../shared/home/feishu-cli';
import { rememberConnectorImport } from './connector-workspace-store';
import {
  connectorImport,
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
      const error =
        path === feishuBotPath || path === personalPath
          ? (value?.error?.code ?? value?.error)
          : value?.error;
      const code = typeof error === 'string' ? error : undefined;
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
      const bot = parseFeishuBot(value);
      if (!bot) throw new Error(t('invalidMessagingResponse'));
      return bot as T;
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
    localFeishu: true,
    context: () => access.context(),
    request<T>(
      context: ConnectorContext,
      path: string,
      method: ConnectorResourceMethod = 'GET',
      body?: unknown,
      signal?: AbortSignal,
    ): Promise<T> {
      // Retry only the read-only Bot status, never a registration or binding change.
      if (method === 'GET' && path === feishuBotPath) {
        return request<T>(context, path, method, body, signal).catch(async (error) => {
          if (
            signal?.aborted ||
            !(error instanceof TypeError || [502, 503, 504].includes(error?.status))
          )
            throw error;
          await new Promise((resolve) => setTimeout(resolve, 300));
          signal?.throwIfAborted();
          return request<T>(context, path, method, body, signal);
        });
      }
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
