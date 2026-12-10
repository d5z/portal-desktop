import { HOME_BASE_URL, HOME_DEV, HOME_ORIGIN } from './home';

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const id = new RegExp('^' + uuid + '$', 'i');
export const CHAT_HOME_PLACE = HOME_DEV ? 'being-home-dev' : 'being-home';
const connection = new RegExp('^' + CHAT_HOME_PLACE + '/(' + uuid + ')$', 'i');
const installHash = new RegExp('^#kit-connector/(' + uuid + ')$', 'i');
const homeInstallURL = new URL(HOME_BASE_URL);
const otherHomeInstallURL = new URL(HOME_DEV ? 'https://home.beings.town' : 'https://dev.beings.town/being-home');

type ConnectionAction = { kind: 'connect'; releaseId: string };
export type ChatConnectorToolBinding = {
  kind: 'connector_tool_enablement'; version: 1; status: 'confirmation_required';
  request_id: string; installation_id: string; being_profile_id: string; expires_at: string;
  component_id: string; connection_id: string; export: string;
  contract_digest: string; expected_revision: number;
};
type ToolReference = {
  kind: 'connector_tool_enablement_ref'; reference: string;
  request_id: string; installation_id: string; expires_at: string; bindingDigest: string;
};
export type ChatConnectorToolLookup = {
  kind: 'connector_tool_enablement_lookup';
  installation_id: string;
  request_id: string;
  expires_at: string;
  export: string;
  component_id?: string;
  connection_id?: string;
};
export type ChatConnectorReauthorization = {
  kind: 'reauthorize'; reference: string; releaseId: string; connectionId: string; expires_at: string;
};
export type ChatConnectorAction = ConnectionAction | ChatConnectorToolBinding | ToolReference | ChatConnectorToolLookup | ChatConnectorReauthorization;
export type ChatConnectorOperation = 'read' | 'connect' | 'enable' | 'reauthorize';
export function chatConnectorOperation(action: ChatConnectorAction) {
  return action.kind === 'connect' || action.kind === 'reauthorize' ? action.kind : 'enable';
}
export type ChatConnectorIconEntry = { releaseId: string; name: string; iconURL?: string; description?: string };

export type ChatConnectorCardState = {
  releaseId?: string;
  name: string;
  description: string;
  appName?: string;
  appDescription?: string;
  iconURL?: string;
  accountName?: string;
  toolBinding?: ChatConnectorToolBinding;
  writes?: boolean;
  status: 'available' | 'connecting' | 'ready' | 'unavailable' | 'expired' | 'changed';
};
export type ChatConnectorBatchResult = Record<string, 'ready' | 'unavailable'>;
export type ChatConnectorRecord = {
  releaseId?: string;
  key: string;
  kind: ReturnType<typeof chatConnectorOperation>;
  name: string;
  appName?: string;
  appDescription?: string;
  iconURL?: string;
  accountName?: string;
  status: ChatConnectorCardState['status'] | 'cancelled';
  expiresAt?: string;
};

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const isId = (value: unknown): value is string => typeof value === 'string' && id.test(value);

function referenceBytes(reference: string) {
  const binary = atob(reference.replaceAll('-', '+').replaceAll('_', '/'));
  if (btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '') !== reference) return;
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}
const hexBytes = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
const uuidFromHex = (hex: string) => hex.replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');

function reauthorizationReference(reference: unknown): ChatConnectorReauthorization | undefined {
  if (typeof reference !== 'string' || !/^[A-Za-z0-9_-]{50}$/.test(reference)) return;
  const bytes = referenceBytes(reference);
  if (!bytes || bytes[0] !== (HOME_DEV ? 1 : 0)) return;
  const expiresAt = new DataView(bytes.buffer).getUint32(33) * 1000;
  return { kind: 'reauthorize', reference, releaseId: uuidFromHex(hexBytes(bytes.subarray(1, 17))),
    connectionId: uuidFromHex(hexBytes(bytes.subarray(17, 33))), expires_at: new Date(expiresAt).toISOString() };
}

function toolReference(reference: unknown): ToolReference | undefined {
  if (typeof reference !== 'string' || !/^[A-Za-z0-9_-]{75}$/.test(reference)) return;
  const bytes = referenceBytes(reference);
  if (!bytes) return;
  const unixSeconds = new DataView(bytes.buffer).getBigUint64(32);
  if (unixSeconds > 8_640_000_000_000n) return;
  const hex = hexBytes(bytes);
  const [installation_id, request_id] = [hex.slice(0, 32), hex.slice(32, 64)].map(uuidFromHex);
  return { kind: 'connector_tool_enablement_ref', reference, installation_id, request_id,
    expires_at: new Date(Number(unixSeconds) * 1000).toISOString(), bindingDigest: hex.slice(80) };
}

// A clipped receipt can still carry the installation and request UUIDs.
// These only locate a read-only lookup; Home must verify the specific tool.
export function truncatedToolReference(text: string) {
  const prefix = /^\[being-home-dev\]\s+\{\s*"_connector_action_v1"\s*:\s*\{\s*"kind"\s*:\s*"enable_tool"\s*,\s*"reference"\s*:\s*"([A-Za-z0-9_-]{44,74})$/.exec(text.trim())?.[1];
  if (!prefix) return;
  const bytes = referenceBytes(prefix.slice(0, 44));
  if (!bytes) return;
  const installation_id = uuidFromHex(hexBytes(bytes.subarray(0, 16)));
  const request_id = uuidFromHex(hexBytes(bytes.subarray(16, 32)));
  return { installation_id, request_id };
}

export function chatConnectorAction(value: unknown): ChatConnectorAction | undefined {
  const receipt = object(value);
  if (receipt.kind === 'connector_tool_enablement_lookup') {
    const { installation_id, request_id, expires_at, component_id, connection_id, export: exportName } = receipt;
    if (!isId(installation_id) || !isId(request_id) || typeof expires_at !== 'string' ||
        !Number.isFinite(Date.parse(expires_at)) || typeof exportName !== 'string' || !/^[a-z][a-z0-9_]{0,100}$/.test(exportName)) return;
    if ((component_id !== undefined || connection_id !== undefined) && (!isId(component_id) || !isId(connection_id))) return;
    return { kind: receipt.kind, installation_id, request_id, expires_at, export: exportName,
      component_id: isId(component_id) ? component_id : undefined, connection_id: isId(connection_id) ? connection_id : undefined };
  }
  if (receipt.kind === 'reauthorize') return reauthorizationReference(receipt.reference);
  if (receipt.kind === 'connector_tool_enablement_ref') return toolReference(receipt.reference);
  if (receipt.kind === 'connect') {
    if (isId(receipt.releaseId)) return { kind: 'connect', releaseId: receipt.releaseId.toLowerCase() };
    return;
  }
  if (receipt.kind !== 'connector_tool_enablement' || receipt.version !== 1 || receipt.status !== 'confirmation_required' ||
      (receipt.place !== undefined && receipt.place !== CHAT_HOME_PLACE)) return;
  const binding = object(receipt.binding);
  const tool = object(receipt.tool ?? binding.tool ?? receipt.binding ?? receipt);
  const { request_id, expires_at } = receipt;
  const installation_id = receipt.installation_id ?? binding.installation_id ?? tool.installation_id;
  const being_profile_id = receipt.being_profile_id ?? binding.being_profile_id ?? tool.being_profile_id;
  const { component_id, connection_id, export: exportName, contract_digest } = tool;
  const expected_revision = tool.revision ?? tool.expected_revision ?? binding.expected_revision ?? receipt.expected_revision;
  if (!isId(request_id) || !isId(installation_id) || !isId(being_profile_id) ||
      !isId(component_id) || !isId(connection_id) || typeof expires_at !== 'string' || !Number.isFinite(Date.parse(expires_at)) ||
      typeof exportName !== 'string' || !exportName.trim() || exportName.length > 256 ||
      typeof contract_digest !== 'string' || !contract_digest.trim() || contract_digest.length > 256 ||
      typeof expected_revision !== 'number' || !Number.isSafeInteger(expected_revision) || expected_revision < 0) return;
  return {
    kind: receipt.kind, version: receipt.version, status: receipt.status,
    request_id: request_id.toLowerCase(), installation_id: installation_id.toLowerCase(),
    being_profile_id: being_profile_id.toLowerCase(), expires_at,
    component_id: component_id.toLowerCase(), connection_id: connection_id.toLowerCase(),
    export: exportName, contract_digest, expected_revision,
  };
}

export function connectorToolResult(names: readonly string[], results: readonly unknown[], text: readonly string[], failed = false): ChatConnectorAction[] {
  const payloads = results.map(object);
  const actions = payloads.flatMap(payload => {
    const field = payload._connector_action_v1;
    return (Array.isArray(field) ? field : [field]).map(object);
  });
  const unified = (kind: string) => actions.find(action => action.kind === kind)?.reference;
  const legacy = (field: string) => {
    const prefix = new RegExp(`^\\s*\\{\\s*"${field}"\\s*:\\s*"([^"]+)"`);
    return payloads.find(payload => typeof payload[field] === 'string')?.[field] ??
      text.map(source => prefix.exec(source)?.[1]).find(value => value !== undefined);
  };
  const reauthorization = reauthorizationReference(unified('reauthorize')) ?? reauthorizationReference(legacy('_reauthorization_v1'));
  const cards: ChatConnectorAction[] = reauthorization ? [reauthorization] : [];
  if (failed) return cards;
  if (names.includes('kit_market_search')) {
    const releaseId = [unified('connect'), legacy('_connection_v1')]
      .map(reference => typeof reference === 'string' ? connection.exec(reference)?.[1] : undefined)
      .find(value => value !== undefined);
    if (releaseId) cards.push({ kind: 'connect', releaseId: releaseId.toLowerCase() });
  }
  if (!names.some(name => ['kit_prepare_tool_enablement', 'kit_search_tools', 'kit_list_installed'].includes(name))) return cards;
  const toolActions = new Map<string, ToolReference>();
  for (const action of actions) {
    if (action.kind !== 'enable_tool') continue;
    const reference = toolReference(action.reference);
    if (reference) toolActions.set(reference.installation_id + '/' + reference.bindingDigest, reference);
  }
  return [...cards, ...toolActions.values()];
}

/** Only a reply made entirely of install links can substitute for a tool result. */
export function connectorInstallReply(text: string): ConnectionAction | undefined {
  const parts = text.trim().split(/\s*\r?\n\s*/);
  const releases = new Set<string>();
  for (const part of parts) {
    const target = /^(?:[-*+]\s+)?(?:\[[^\]\n]+\]\(([^\s()]+)\)|<(https:\/\/[^\s<>]+)>|(https:\/\/\S+))$/.exec(part);
    if (!target) return;
    const href = target[1] ?? target[2] ?? target[3];
    if (!href.startsWith('https://') || !URL.canParse(href)) return;
    const url = new URL(href);
    const release = installHash.exec(url.hash)?.[1];
    if (!release || url.username || url.password || url.search) return;
    const path = url.pathname.replace(/\/$/, '');
    if (url.origin === HOME_ORIGIN && path === homeInstallURL.pathname.replace(/\/$/, '')) {
      releases.add(release.toLowerCase());
    } else if (url.origin !== otherHomeInstallURL.origin || path !== otherHomeInstallURL.pathname.replace(/\/$/, '')) {
      return;
    }
  }
  if (releases.size === 1) return { kind: 'connect', releaseId: [...releases][0] };
}
