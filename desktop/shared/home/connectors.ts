import { localPersonalPath, personalPath } from './feishu-cli';
import { feishuBotPath } from './feishu';
import { workspacePath } from '../files/being';
import type { HomeConnectorEnableState } from './api';

export interface WeixinQR {
  state:
    | 'waiting'
    | 'scanned'
    | 'needs_verification'
    | 'connecting'
    | 'ready'
    | 'expired'
    | 'cancelled'
    | 'failed';
  qr_content?: string | null;
  expires_at: string;
  session_id: string;
  error_code?: string | null;
  enable: HomeConnectorEnableState | null;
}
export const weixinAutoChannelStates = [
  'starting',
  'running',
  'stopped',
  'reauth_required',
  'error',
] as const;
export interface WeixinAutoChannel {
  binding_id: string | null;
  enabled: boolean;
  state: (typeof weixinAutoChannelStates)[number];
  error_code?: string;
}
export interface WeixinAutoChannelSettings {
  enabled: boolean;
  profile_id: string;
  installation_id: string;
  initialize_only?: true;
}
export interface ConnectorImport {
  import_id: string;
  state:
    | 'pending'
    | 'copying'
    | 'write_unknown'
    | 'ready'
    | 'failed'
    | 'deleting'
    | 'delete_unknown'
    | 'deleted';
  path: string | null;
  name?: string;
  size_bytes?: number;
  sha256?: string | null;
  error_code?: string | null;
}
export type ConnectorImportReceipt = ConnectorImport | { import_id: string; state?: undefined };
export interface ConnectorContext {
  session: number;
  endpoint: string;
  account: string;
  canWriteFiles: boolean;
}
export const feishuConnectionChannel = 'beings:feishu-connection';
export const connectorContextChanged = 'beings:connector-context-changed';
export interface ConnectorAccess {
  context(): Promise<ConnectorContext>;
  access(): Promise<string>;
}
export type ConnectorResourceMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';
export interface ConnectorResources {
  localFeishu?: boolean;
  context(): Promise<ConnectorContext>;
  confirmDelete?(): Promise<boolean>;
  request<T>(
    context: ConnectorContext,
    path: string,
    method?: ConnectorResourceMethod,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<T>;
}
export const weixinAutoChannelPath = (connectionId: string) =>
  `/v1/me/connector-connections/${encodeURIComponent(connectionId)}/auto-channel`;
export const isWeixinAutoChannelPath = (path: string) =>
  /^\/v1\/me\/connector-connections\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/auto-channel$/i.test(
    path,
  );
/** These fixed resources preserve the Home paths; no arbitrary forwarding. */
export function connectorResourceMethods(path: string): readonly string[] | undefined {
  if (
    path === personalPath ||
    path === localPersonalPath ||
    path === feishuBotPath ||
    isWeixinAutoChannelPath(path)
  )
    return ['GET', 'PUT'];
  if (/^\/v1\/me\/kit-connector-enables\/[^/]+\/weixin-qr$/.test(path))
    return ['GET', 'POST', 'DELETE'];
  if (/^\/v1\/me\/kit-connector-enables\/[^/]+\/weixin-qr\/(advance|verify)$/.test(path))
    return ['POST'];
  if (/^\/v1\/me\/connector-imports\/[^/]+$/.test(path)) return ['GET', 'DELETE'];
  if (/^\/v1\/me\/connector-imports\/[^/]+\/retry$/.test(path)) return ['POST'];
  if (/^\/v1\/me\/kit-installations\/[^/]+\/actions$/.test(path)) return ['POST'];
  if (/^\/v1\/me\/kit-releases\/[^/]+\/connector-accounts\/[^/]+\/remove$/.test(path))
    return ['POST'];
  if (/^\/v1\/me\/kit-connector-enables\/[^/]+\/(?:advance|cancel|confirm)$/.test(path))
    return ['POST'];
  if (/^\/v1\/me\/kit-connector-enables\/[^/]+$/.test(path)) return ['GET'];
  if (/^\/v1\/me\/kit-releases\/[^\/]+\/connector-preview$/.test(path)) return ['POST'];
  if (/^\/v1\/me\/kit-installations\/[^\/]+$/.test(path)) return ['GET'];
  if (/^\/v1\/me\/kit-installations\/[^/]+\/connector-tools\/enable-all$/.test(path))
    return ['POST'];
  if (/^\/v1\/me\/kit-installations\/[^/]+\/connector-tools$/.test(path)) return ['GET', 'PUT'];
  if (
    /^\/v1\/me\/(?:heart|app-catalog\/[^/]+|kit-installations\/[^/]+\/being-access|kit-releases\/[^/]+\/connector)$/.test(
      path,
    )
  )
    return ['GET'];
  if (path === '/v1\/me\/files/download-reference') return ['POST'];
}

export function isConnectorImportId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
}

/** Validate untrusted tool metadata once before it enters chat history. */
export function connectorImport(value: unknown): ConnectorImport | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const item = value as Record<string, unknown>;
  if (
    !isConnectorImportId(item.import_id) ||
    ![
      'pending',
      'copying',
      'write_unknown',
      'ready',
      'failed',
      'deleting',
      'delete_unknown',
      'deleted',
    ].includes(String(item.state))
  )
    return;
  let path: string | null = null;
  if (typeof item.path === 'string') {
    try {
      path = workspacePath(item.path);
    } catch {
      return;
    }
  }
  return {
    import_id: item.import_id,
    state: item.state as ConnectorImport['state'],
    path,
    ...(typeof item.name === 'string' ? { name: item.name } : {}),
    ...(typeof item.size_bytes === 'number' &&
    Number.isSafeInteger(item.size_bytes) &&
    item.size_bytes >= 0
      ? { size_bytes: item.size_bytes }
      : {}),
    ...(typeof item.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(item.sha256)
      ? { sha256: item.sha256 }
      : {}),
    ...(typeof item.error_code === 'string' && /^[a-zA-Z0-9_.-]{1,160}$/.test(item.error_code)
      ? { error_code: item.error_code }
      : {}),
  };
}
