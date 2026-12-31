import type { SyncFailure } from './sync';
import { ENVIRONMENT, HOME_BASE_URL } from '../environment';
import { t } from '../locales/common';
export { HOME_BASE_URL, HOME_ACCOUNT_URL } from '../environment';
export const HOME_DEV = ENVIRONMENT === 'dev';
export const HOME_SCHEME = HOME_DEV ? 'being-app-dev' : 'being-app';
const homeLocation = new URL(HOME_BASE_URL);
export const HOME_ORIGIN = homeLocation.origin;
export const HOME_PATH_PREFIX = homeLocation.pathname.replace(/\/$/, '');
export function resolveHomeResource(value: string, base = homeLocation): URL {
  const prefix = base.pathname.replace(/\/$/, '');
  if (
    value.startsWith('/') &&
    !value.startsWith('//') &&
    prefix &&
    value !== prefix &&
    !value.startsWith(prefix + '/')
  )
    return new URL(prefix + value, base.origin);
  return new URL(value, base.origin + prefix + '/');
}
export function homeConnectorIcon(url: string | null | undefined, base = homeLocation) {
  if (!url) return null;
  try {
    return resolveHomeResource(url, base).href;
  } catch {
    return null;
  }
}
export interface HomeHeart {
  configured: boolean;
  conflicted?: boolean;
  origin?: string;
  endpoint?: string;
  heart_being_id?: string;
  relay_endpoint?: string;
}
export function matchesHomeHeart(
  connection: { endpoint: string; being: string; relayEndpoint?: string } | null,
  heart?: HomeHeart,
) {
  return (
    !!connection &&
    !!heart?.configured &&
    !heart.conflicted &&
    heart.heart_being_id === connection.being &&
    (!connection.relayEndpoint ||
      ((heart.endpoint == null || heart.endpoint === connection.endpoint) &&
        (heart.relay_endpoint == null || heart.relay_endpoint === connection.relayEndpoint))) &&
    heart.origin === new URL(connection.endpoint).origin
  );
}
/** Credential-free native Home contract. Remote viewer URLs never cross IPC. */
export interface HomeComputer {
  browser_reset_state?: 'idle' | 'pending' | 'unsupported' | 'unavailable';
  browser_reset_pending?: boolean;
  browser_reset_error_code?: string | null;
  id: string;
  being_profile_id: string;
  status: string;
  desired_state: string;
  generation: number;
}
export interface HomeOperation {
  id: string;
  computer_id: string;
  kind: string;
  status: string;
  target_generation: number;
  error_code: string | null;
}
export type HomeAction =
  | 'login'
  | 'cancel-login'
  | 'initialize'
  | 'bind'
  | 'wake'
  | 'stop'
  | 'recreate'
  | 'open'
  | 'close'
  | 'logout'
  | 'retry-being'
  | 'manage-binding';
export const HOME_CHAT_PATH = '/v1/me/heart/chat';
// Set by the desktop proxy on history responses for the profile it sends as.
export const HOME_CHAT_SCENE_HEADER = 'X-Home-Scene-Id';
export type HomeDesktopAccess = 'legacy' | 'locked' | 'linked' | 'home';
export type HomeBeingConnectionState =
  'checking' | 'ready' | 'not_bound' | 'unavailable' | 'legacy';
export interface HomeState {
  access?: import('./onboarding').Access;
  accessError?: string;
  retryAccess?: boolean;
  syncFailure?: SyncFailure;
  beingConnection?: HomeBeingConnectionState;
  localPortalUnavailable?: boolean;
  subagentModelsUnavailable?: boolean;
  homeBound?: boolean;
  revision?: number;
  desktopAccess?: HomeDesktopAccess;
  relinkRequired?: boolean;
  accountId?: string;
  sessionVersion?: number;
  chatBeingId?: string;
  contextVersion?: string;
  authenticated: boolean;
  authenticating: boolean;
  username?: string;
  beingName?: string;
  needsInitialization?: boolean;
  binding?: 'matched' | 'missing' | 'mismatch' | 'no-connection';
  enabled?: boolean;
  storageReady?: boolean;
  lifecycle?: import('./privacy').ResourceLifecycle | null;
  resourceUnsaved?: boolean;
  resourceProgress?: import('./privacy').ResourceProgress;
  fileProfileId?: string;
  canReadFiles?: boolean;
  canWriteFiles?: boolean;
  browserReady?: boolean;
  computer?: HomeComputer;
  operation?: HomeOperation;
  pending?: 'ensure' | 'stop' | 'recreate';
  viewer: 'closed' | 'loading' | 'page' | 'error' | 'expired';
  error?: string;
}
export interface HomeBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
  presentation?: 'preview' | 'browser';
  dark?: boolean;
}
export interface HomeAPI {
  files?: HomeFilesAPI;
  checkFileAccess?(): Promise<string>;
  connectorResources?: import('./connectors').ConnectorAccess;
  connectors?: HomeConnectorAPI;
  state(): Promise<HomeState>;
  refresh(): Promise<HomeState>;
  refreshComputer(): Promise<HomeState>;
  action(action: HomeAction): Promise<HomeState>;
  preview(): Promise<string | null>;
  bounds(bounds: HomeBounds): Promise<void>;
  onExpand?(callback: () => void): () => void;
  subscribe(callback: (state: HomeState) => void): () => void;
}

export interface HomeConnectorCatalogItem {
  release_id: string;
  kit_id: string;
  name: string;
  /** Absolute URL resolved from Home's service-relative icon URL. */
  icon_url?: string | null;
  version: string;
  description: string;
  runtimes: string[];
  requires_accounts: boolean;
  account_providers: string[];
  category: string;
  availability: 'listed' | 'blocked' | 'unavailable' | string;
  unavailable_reason: string | null;
  installation_ids: string[];
  local_install_url?: string | null;
  local_install?: { kind: 'town'; source_id: string; used_before?: boolean } | null;
}
export interface HomeConnectorCatalogPage {
  enabled: boolean;
  items: HomeConnectorCatalogItem[];
  next_after: string | null;
}
export interface HomeLocalKitHistory {
  id: string;
  source_id: string;
  name: string;
  version: string;
  created_time: string;
  updated_time: string;
}
export interface HomeLocalKitHistoryPage {
  items: HomeLocalKitHistory[];
  next_after: string | null;
}
export interface HomeConnectorInstallation {
  id: string;
  install_key: string;
  kit_id: string;
  root_release_id: string;
  revision: number;
  policy_revision: number;
  desired_state: string;
  status:
    | 'preparing'
    | 'ready'
    | 'degraded'
    | 'needs_auth'
    | 'waiting_device'
    | 'unsupported_auth_channel'
    | 'blocked'
    | 'failed'
    | 'disabled'
    | 'removed'
    | 'unknown';
  active_plan_id: string;
  created_time: string;
  updated_time: string;
}
export interface HomeConnectorInstallationPage {
  items: HomeConnectorInstallation[];
  next_after: string | null;
}
export interface HomeConnectorAccount {
  enable_id?: string | null;
  id: string;
  auth_type: string;
  display_name?: string | null;
  grant_revoked: boolean;
  installation_ids: string[];
  requires_adoption: boolean;
  status: string;
  usable: boolean;
}
export interface HomeConnectorField {
  name: string;
  label?: string;
  type?: string;
  required?: boolean;
  secret?: boolean;
  description?: string | null;
  placeholder?: string | null;
}
export interface HomeConnectorSkill {
  export: string;
  name: string;
  description: string;
}
export interface HomeConnectorDetail {
  pairing?: 'weixin_qr' | null;
  name: string;
  /** Absolute URL resolved from Home's service-relative icon URL. */
  icon_url?: string | null;
  skills: HomeConnectorSkill[];
  accounts: HomeConnectorAccount[];
  methods: { method: 'oauth2' | 'api_key' | 'custom_credential'; fields: HomeConnectorField[] }[];
  reason?: string | null;
}
export interface HomeLocalKitDetail {
  source_id: string;
  installer: 'desktop_legacy';
  tools: { name: string; description: string; input_schema: Record<string, unknown> }[];
  install_manifest: Record<string, unknown>;
  bundle: { download_url: string; sha256: string; size_bytes: number } | null;
}
export type HomeAppDetail =
  | { kind: 'cloud_connector'; app: HomeConnectorCatalogItem; connector: HomeConnectorDetail }
  | { kind: 'local_kit'; app: HomeConnectorCatalogItem; local_kit: HomeLocalKitDetail };
export interface HomeKitPreparation {
  sourceId: string;
  releaseId: string;
  detail: Extract<HomeAppDetail, { kind: 'local_kit' }>;
  archive: Uint8Array;
}
export const MAX_LOCAL_KIT_BUNDLE = 64 * 1024 * 1024;
/** Only published Home bundle resources can cross the desktop download bridge. */
export function homeKitBundlePath(
  releaseId: string,
  bundle: NonNullable<HomeLocalKitDetail['bundle']>,
) {
  if (
    !/^[0-9a-f-]{36}$/i.test(releaseId) ||
    !/^[0-9a-f]{64}$/.test(bundle.sha256) ||
    !Number.isSafeInteger(bundle.size_bytes) ||
    bundle.size_bytes <= 0 ||
    bundle.size_bytes > MAX_LOCAL_KIT_BUNDLE
  )
    throw new Error(t('invalidKitBundle'));
  const url = resolveHomeResource(bundle.download_url);
  const expected = `/v1/local-kit-bundles/${releaseId}/${bundle.sha256}`;
  if (
    url.origin !== HOME_ORIGIN ||
    url.pathname !== HOME_PATH_PREFIX + expected ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  )
    throw new Error(t('invalidKitUrl'));
  return expected;
}
export interface HomeConnectorPreview {
  id: string;
  expires_at: string;
  requires_adoption: boolean;
  read_actions: string[];
  write_actions: string[];
  scopes: string[];
  permission_notes: string[];
}
export interface HomeConnectorEnableState {
  id: string;
  release_id: string;
  status:
    | 'awaiting_account'
    | 'needs_auth'
    | 'preparing'
    | 'ready'
    | 'paused'
    | 'failed'
    | 'unknown'
    | 'cancelled'
    | 'expired';
  installation_id: string | null;
  connection_id: string | null;
  authorization_url?: string | null;
}
export interface HomeConnectorTool {
  component_id: string;
  connection_id: string;
  export: string;
  action: string;
  description: string;
  read_only: boolean;
  enabled: boolean;
  available: boolean;
  account_authorized: boolean;
  revision: number;
  contract_digest: string;
}
export interface HomeConnectorBeingAccess {
  enabled: boolean;
  revision: number;
  being_profile_id: string;
}
export interface HomeConnectorToolChange {
  component_id: string;
  connection_id: string;
  export: string;
  contract_digest: string;
  request_id: string;
  expected_revision: number;
  being_profile_id?: string;
  enabled: boolean;
  confirm_write: boolean;
}
export interface HomeConnectorEnableAll {
  tools: (Omit<HomeConnectorToolChange, 'enabled'> & { enabled: true })[];
}
/** Renderer-visible requests and main-process routing use the same Home resources. */
export const CONNECTOR_NETWORK_ROUTES = {
  'app-detail': { method: 'GET', path: '/api/v1/me/app-catalog/:release_id' },
  'local-kit-bundle': { method: 'GET', path: '/api/v1/local-kit-bundles/:release_id/:sha256' },
  catalog: { method: 'GET', path: '/api/v1/me/app-catalog' },
  'legacy-catalog': { method: 'GET', path: '/api/v1/me/kit-catalog' },
  'local-kit-history': { method: 'GET', path: '/api/v1/me/local-kit-history' },
  'report-local-kit-history': {
    json: ['source_id', 'version'],
    method: 'POST',
    path: '/api/v1/me/local-kit-history',
  },
  installations: { method: 'GET', path: '/api/v1/me/kit-installations' },
  installation: { method: 'GET', path: '/api/v1/me/kit-installations/:installation_id' },
  detail: { method: 'GET', path: '/api/v1/me/kit-releases/:release_id/connector' },
  'remove-account': {
    method: 'POST',
    path: '/api/v1/me/kit-releases/:release_id/connector-accounts/:connection_id/remove',
  },
  preview: {
    json: ['connection_id', 'method', 'reauthorize'],
    method: 'POST',
    path: '/api/v1/me/kit-releases/:release_id/connector-preview',
  },
  confirm: {
    json: ['adopt', 'values'],
    method: 'POST',
    path: '/api/v1/me/kit-connector-enables/:intent_id/confirm',
  },
  state: { method: 'GET', path: '/api/v1/me/kit-connector-enables/:intent_id' },
  advance: { method: 'POST', path: '/api/v1/me/kit-connector-enables/:intent_id/advance' },
  cancel: { method: 'POST', path: '/api/v1/me/kit-connector-enables/:intent_id/cancel' },
  tools: { method: 'GET', path: '/api/v1/me/kit-installations/:installation_id/connector-tools' },
  'set-tool': {
    json: [
      'component_id',
      'connection_id',
      'export',
      'contract_digest',
      'request_id',
      'expected_revision',
      'being_profile_id',
      'enabled',
      'confirm_write',
    ],
    method: 'PUT',
    path: '/api/v1/me/kit-installations/:installation_id/connector-tools',
  },
  'being-access': {
    json: ['enabled', 'expected_revision'],
    method: 'PUT',
    path: '/api/v1/me/kit-installations/:installation_id/being-access',
  },
  'get-being-access': {
    method: 'GET',
    path: '/api/v1/me/kit-installations/:installation_id/being-access',
  },
  lifecycle: {
    json: ['action', 'expected_revision', 'request_id'],
    method: 'POST',
    path: '/api/v1/me/kit-installations/:installation_id/actions',
  },
} as const;
export type ConnectorOperation = keyof typeof CONNECTOR_NETWORK_ROUTES;

/** Encode only the identifiers declared by this resource. */
export function connectorNetworkPath(operation: ConnectorOperation, args: readonly unknown[]) {
  let index = 0;
  return CONNECTOR_NETWORK_ROUTES[operation].path.replace(/:(\w+)/g, (_, name: string) => {
    const value = args[index++];
    if (typeof value !== 'string' || !value.trim()) throw new Error(t('invalidField', { name }));
    return encodeURIComponent(value);
  });
}

export function connectorListQuery(
  operation: ConnectorOperation,
  query: { q?: string; after?: string },
) {
  const params = new URLSearchParams({ limit: operation === 'installations' ? '50' : '12' });
  if ((operation === 'catalog' || operation === 'legacy-catalog') && query.q?.trim()) {
    const bytes = new Uint8Array(100);
    const text = query.q.trim();
    const { read } = new TextEncoder().encodeInto(text, bytes);
    params.set('q', text.slice(0, read));
  }
  if (query.after) params.set('after', query.after);
  return params;
}

export interface HomeConnectorAPI {
  appDetail(releaseId: string): Promise<HomeAppDetail>;
  catalog(query?: { q?: string; after?: string }): Promise<HomeConnectorCatalogPage>;
  localKitHistory(after?: string): Promise<HomeLocalKitHistoryPage>;
  reportLocalKitHistory(input: {
    source_id: string;
    version: string;
  }): Promise<HomeLocalKitHistory>;
  installations(after?: string): Promise<HomeConnectorInstallationPage>;
  installation(installationId: string): Promise<HomeConnectorInstallation>;
  removeAccount(releaseId: string, connectionId: string): Promise<void>;
  detail(releaseId: string): Promise<HomeConnectorDetail>;
  preview(
    releaseId: string,
    input: { connection_id?: string; method?: string; reauthorize?: boolean },
  ): Promise<HomeConnectorPreview>;
  confirm(
    intentId: string,
    input: { adopt: boolean; values?: Record<string, string> },
  ): Promise<HomeConnectorEnableState>;
  state(intentId: string): Promise<HomeConnectorEnableState>;
  advance(intentId: string): Promise<HomeConnectorEnableState>;
  cancel(intentId: string): Promise<HomeConnectorEnableState>;
  openAuthorization(url: string): Promise<void>;
  tools(installationId: string): Promise<HomeConnectorTool[]>;
  setTool(installationId: string, input: HomeConnectorToolChange): Promise<HomeConnectorTool>;
  beingAccess(installationId: string): Promise<HomeConnectorBeingAccess>;
  setBeingAccess(
    installationId: string,
    enabled: boolean,
    expectedRevision: number,
  ): Promise<HomeConnectorBeingAccess>;
  lifecycle(
    installationId: string,
    action: 'enable' | 'disable' | 'uninstall',
    expectedRevision: number,
    requestId?: string,
  ): Promise<{ accepted: true } | { accepted: false; message: string }>;
}

export const MAX_HOME_PREVIEW = 8 * 1024 * 1024;
export const homePreviewTooLarge = () => t('previewLimit');
export interface HomeFileEntry {
  name: string;
  path: string;
  type: 'file' | 'directory';
  size: number;
}
export interface HomeFileList {
  entries: HomeFileEntry[];
}
export interface HomeFilePreview {
  name: string;
  path: string;
  bytes: Uint8Array;
  owner?: string;
}
export interface HomeFilesAPI {
  list(path: string): Promise<HomeFileList>;
  preview(path: string, includeOwner?: boolean): Promise<HomeFilePreview>;
  /** false means cancelled, null means the preview changed before save. */
  download(
    path: string,
    reveal?: boolean,
    sha256?: string,
    previewSha256?: string,
  ): Promise<boolean | null>;
}
