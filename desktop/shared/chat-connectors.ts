import { HOME_BASE_URL, HOME_DEV, HOME_ORIGIN } from './home';

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const id = new RegExp('^' + uuid + '$', 'i');
export const CHAT_HOME_PLACE = HOME_DEV ? 'being-home-dev' : 'being-home';
const connection = new RegExp('^' + CHAT_HOME_PLACE + '/(' + uuid + ')$', 'i');
const installHash = new RegExp('^#kit-connector/(' + uuid + ')$', 'i');
const homeInstallURL = new URL(HOME_BASE_URL);
const otherHomeInstallURL = new URL(HOME_DEV ? 'https://home.beings.town' : 'https://dev.beings.town/being-home');

type ConnectionAction = { kind: 'connect'; releaseId: string };
type ToolAction = {
  kind: 'connector_tool_enablement'; version: 1; status: 'confirmation_required';
  request_id: string; installation_id: string; being_profile_id: string; expires_at: string;
  component_id: string; connection_id: string; export: string;
  contract_digest: string; expected_revision: number;
};
type ToolReference = {
  kind: 'connector_tool_enablement_ref'; reference: string;
  request_id: string; installation_id: string; expires_at: string; bindingDigest: string;
};
export type ChatConnectorAction = ConnectionAction | ToolAction | ToolReference;
export type ChatConnectorOperation = 'read' | 'connect' | 'enable';
export type ChatConnectorCardState = {
  name: string;
  description: string;
  appName?: string;
  accountName?: string;
  toolBinding?: ToolAction;
  writes?: boolean;
  status: 'available' | 'connecting' | 'ready' | 'unavailable' | 'expired' | 'changed';
};
export type ChatConnectorRecord = {
  key: string;
  kind: 'connect' | 'enable';
  name: string;
  appName?: string;
  status: ChatConnectorCardState['status'] | 'cancelled';
  expiresAt?: string;
};

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const isId = (value: unknown): value is string => typeof value === 'string' && id.test(value);

function toolReference(reference: unknown): ToolReference | undefined {
  if (typeof reference !== 'string' || !/^[A-Za-z0-9_-]{75}$/.test(reference)) return;
  const binary = atob(reference.replaceAll('-', '+').replaceAll('_', '/'));
  if (btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=$/, '') !== reference) return;
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  const unixSeconds = new DataView(bytes.buffer).getBigUint64(32);
  if (unixSeconds > 8_640_000_000_000n) return;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  const [installation_id, request_id] = [hex.slice(0, 32), hex.slice(32, 64)].map(value =>
    value.replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5'));
  return { kind: 'connector_tool_enablement_ref', reference, installation_id, request_id,
    expires_at: new Date(Number(unixSeconds) * 1000).toISOString(), bindingDigest: hex.slice(80) };
}

export function chatConnectorAction(value: unknown): ChatConnectorAction | undefined {
  const receipt = object(value);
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

export function connectorToolResult(name: string, results: readonly unknown[], text: string): ChatConnectorAction | undefined {
  if (name === 'kit_market_search') {
    // The first field survives Hearts that retain only the tool summary.
    const reference = results.map(value => object(value)._connection_v1).find(value => typeof value === 'string')
      ?? /^\s*\{\s*"_connection_v1"\s*:\s*"([^"]+)"/.exec(text)?.[1];
    const releaseId = typeof reference === 'string' ? connection.exec(reference)?.[1] : undefined;
    if (releaseId) return { kind: 'connect', releaseId: releaseId.toLowerCase() };
  }
  if (name === 'kit_prepare_tool_enablement' || name === 'kit_search_tools') {
    const payloads = results.map(object);
    for (const payload of payloads) {
      const receipt = name === 'kit_search_tools' ? object(payload.diagnostics).enablement : payload;
      const action = chatConnectorAction(receipt);
      if (action?.kind === 'connector_tool_enablement') return action;
    }
    const reference = payloads.map(payload => payload._enablement_v1).find(value => typeof value === 'string')
      ?? /^\s*\{\s*"_enablement_v1"\s*:\s*"([^"]+)"/.exec(text)?.[1];
    return toolReference(reference);
  }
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
