import { ENVIRONMENT } from '../environment';
import { HOME_BASE_URL, HOME_DEV, HOME_ORIGIN } from '../home/api';

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const id = new RegExp('^' + uuid + '$', 'i');
export const CHAT_HOME_PLACE = HOME_DEV ? 'being-home-dev' : 'being-home';
// i18n-data: Shared model guidance for Web and Desktop, never sent as user text.
export const connectorGuide = `应用工具 ${CHAT_HOME_PLACE} kit_search_tools。`;
const connection = new RegExp('^' + CHAT_HOME_PLACE + '/(' + uuid + ')$', 'i');
const installHash = new RegExp('^#kit-connector/(' + uuid + ')$', 'i');
const homeInstallURL = new URL(HOME_BASE_URL);
const otherHomeInstallURL = new URL(
  HOME_DEV ? 'https://home.beings.town' : 'https://dev.beings.town/being-home',
);

// Local settings shortcut only. Market receipts still require a release UUID.
export const feishuBotSettings = 'builtin:feishu-bot';
type ConnectionAction = { kind: 'connect'; releaseId: string };
export type ToolAction = {
  kind: 'connector_tool_enablement';
  version: 1;
  status: 'confirmation_required';
  request_id: string;
  installation_id: string;
  being_profile_id: string;
  expires_at: string;
  component_id: string;
  connection_id: string;
  export: string;
  contract_digest: string;
  expected_revision: number;
};
type ToolReference = {
  kind: 'connector_tool_enablement_ref';
  reference: string;
  request_id: string;
  installation_id: string;
  expires_at: string;
  bindingDigest: string;
};
export type ChatConnectorReauthorization = {
  kind: 'reauthorize';
  reference: string;
  releaseId: string;
  connectionId: string;
  expires_at: string;
};
type DevToolLookup = {
  kind: 'dev_feishu_tool_lookup';
  installation_id: string;
  export: string;
  component_id?: string;
  connection_id?: string;
  request_id: string;
  expires_at: string;
};
export const DEV_TOOL_CONFIRMATION_MS = 10 * 60_000;
export type ChatConnectorAction =
  ConnectionAction | ToolAction | ToolReference | ChatConnectorReauthorization | DevToolLookup;
export type ChatConnectorOperation = 'read' | 'connect' | 'enable' | 'reauthorize';
export function chatConnectorOperation(action: ChatConnectorAction) {
  return action.kind === 'connect' || action.kind === 'reauthorize' ? action.kind : 'enable';
}
export type ChatConnectorIconEntry = {
  releaseId: string;
  name: string;
  iconURL?: string;
  description?: string;
};

export type ChatConnectorCardState = {
  reconnect?: 'required' | 'settings';
  connectionNotice?: 'waiting' | 'cancelled' | 'failed' | 'timeout';
  releaseId?: string;
  name: string;
  description: string;
  appName?: string;
  appDescription?: string;
  iconURL?: string;
  accountName?: string;
  toolBinding?: ToolAction;
  writes?: boolean;
  botReconnect?: boolean;
  status: 'available' | 'connecting' | 'ready' | 'unavailable' | 'expired' | 'changed';
};
export type ChatConnectorBatchItem = { action: ChatConnectorAction; binding: ToolAction };
export type ChatConnectorBatchResult =
  { statuses: ('ready' | 'unavailable')[] } | { rejected: true };
export function connectorToolScope(binding: ToolAction) {
  return JSON.stringify([binding.installation_id, binding.connection_id, binding.being_profile_id]);
}

export function connectorToolIdentity(binding: ToolAction) {
  return JSON.stringify([connectorToolScope(binding), binding.component_id, binding.export]);
}

export type ChatConnectorRecord = {
  releaseId?: string;
  key: string;
  toolIdentity?: string;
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
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const isId = (value: unknown): value is string => typeof value === 'string' && id.test(value);

function referenceBytes(reference: string) {
  const binary = atob(reference.replaceAll('-', '+').replaceAll('_', '/'));
  if (btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '') !== reference)
    return;
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
const hexBytes = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
const uuidFromHex = (hex: string) =>
  hex.replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');

function reauthorizationReference(reference: unknown): ChatConnectorReauthorization | undefined {
  if (typeof reference !== 'string' || !/^[A-Za-z0-9_-]{50}$/.test(reference)) return;
  const bytes = referenceBytes(reference);
  if (!bytes || bytes[0] !== (HOME_DEV ? 1 : 0)) return;
  const expiresAt = new DataView(bytes.buffer).getUint32(33) * 1000;
  return {
    kind: 'reauthorize',
    reference,
    releaseId: uuidFromHex(hexBytes(bytes.subarray(1, 17))),
    connectionId: uuidFromHex(hexBytes(bytes.subarray(17, 33))),
    expires_at: new Date(expiresAt).toISOString(),
  };
}

function toolReference(reference: unknown): ToolReference | undefined {
  if (typeof reference !== 'string' || !/^[A-Za-z0-9_-]{75}$/.test(reference)) return;
  const bytes = referenceBytes(reference);
  if (!bytes) return;
  const unixSeconds = new DataView(bytes.buffer).getBigUint64(32);
  if (unixSeconds > 8_640_000_000_000n) return;
  const hex = hexBytes(bytes);
  const [installation_id, request_id] = [hex.slice(0, 32), hex.slice(32, 64)].map(uuidFromHex);
  return {
    kind: 'connector_tool_enablement_ref',
    reference,
    installation_id,
    request_id,
    expires_at: new Date(Number(unixSeconds) * 1000).toISOString(),
    bindingDigest: hex.slice(80),
  };
}

export function chatConnectorAction(value: unknown): ChatConnectorAction | undefined {
  const receipt = object(value);
  if (receipt.kind === 'dev_feishu_tool_lookup') {
    const {
      installation_id,
      export: exportName,
      component_id,
      connection_id,
      request_id,
      expires_at,
    } = receipt;
    if (
      !HOME_DEV ||
      !isId(installation_id) ||
      !isId(request_id) ||
      typeof exportName !== 'string' ||
      !/^[a-z][a-z0-9_]{0,100}$/.test(exportName) ||
      ((component_id !== undefined || connection_id !== undefined) &&
        (!isId(component_id) || !isId(connection_id))) ||
      typeof expires_at !== 'string' ||
      !Number.isFinite(Date.parse(expires_at)) ||
      Date.parse(expires_at) > Date.now() + DEV_TOOL_CONFIRMATION_MS
    )
      return;
    return {
      kind: receipt.kind,
      installation_id,
      export: exportName,
      component_id: component_id as string | undefined,
      connection_id: connection_id as string | undefined,
      request_id,
      expires_at,
    };
  }
  if (receipt.kind === 'reauthorize') return reauthorizationReference(receipt.reference);
  if (receipt.kind === 'connector_tool_enablement_ref') return toolReference(receipt.reference);
  if (receipt.kind === 'connect') {
    if (receipt.releaseId === feishuBotSettings)
      return { kind: 'connect', releaseId: feishuBotSettings };
    if (isId(receipt.releaseId))
      return { kind: 'connect', releaseId: receipt.releaseId.toLowerCase() };
    return;
  }
  if (
    receipt.kind !== 'connector_tool_enablement' ||
    receipt.version !== 1 ||
    receipt.status !== 'confirmation_required' ||
    (receipt.place !== undefined && receipt.place !== CHAT_HOME_PLACE)
  )
    return;
  const binding = object(receipt.binding);
  const tool = object(receipt.tool ?? binding.tool ?? receipt.binding ?? receipt);
  const { request_id, expires_at } = receipt;
  const installation_id =
    receipt.installation_id ?? binding.installation_id ?? tool.installation_id;
  const being_profile_id =
    receipt.being_profile_id ?? binding.being_profile_id ?? tool.being_profile_id;
  const { component_id, connection_id, export: exportName, contract_digest } = tool;
  const expected_revision =
    tool.revision ??
    tool.expected_revision ??
    binding.expected_revision ??
    receipt.expected_revision;
  if (
    !isId(request_id) ||
    !isId(installation_id) ||
    !isId(being_profile_id) ||
    !isId(component_id) ||
    !isId(connection_id) ||
    typeof expires_at !== 'string' ||
    !Number.isFinite(Date.parse(expires_at)) ||
    typeof exportName !== 'string' ||
    !exportName.trim() ||
    exportName.length > 256 ||
    typeof contract_digest !== 'string' ||
    !contract_digest.trim() ||
    contract_digest.length > 256 ||
    typeof expected_revision !== 'number' ||
    !Number.isSafeInteger(expected_revision) ||
    expected_revision < 0
  )
    return;
  return {
    kind: receipt.kind,
    version: receipt.version,
    status: receipt.status,
    request_id: request_id.toLowerCase(),
    installation_id: installation_id.toLowerCase(),
    being_profile_id: being_profile_id.toLowerCase(),
    expires_at,
    component_id: component_id.toLowerCase(),
    connection_id: connection_id.toLowerCase(),
    export: exportName,
    contract_digest,
    expected_revision,
  };
}

function parseConnectionReference(value: unknown): ConnectionAction | undefined {
  const release = typeof value === 'string' ? connection.exec(value)?.[1] : undefined;
  if (release) return { kind: 'connect', releaseId: release.toLowerCase() };
}

export function connectorToolResults(
  names: readonly string[],
  results: readonly unknown[],
  sources: readonly string[],
  failed = false,
): ChatConnectorAction[] {
  const payloads = results.map(object);
  const canConnect = names.includes('kit_market_search');
  // Market search can attach the connection receipt to each returned release.
  const receiptPayloads = canConnect
    ? payloads.flatMap((payload) => [
        payload,
        ...(Array.isArray(payload.items) ? payload.items.map(object) : []),
      ])
    : payloads;
  const unified = receiptPayloads.flatMap((payload) => {
    const value = payload._connector_action_v1;
    return (Array.isArray(value) ? value : [value]).map(object);
  });
  if (canConnect) {
    // A preview can cut off the enclosing result while leaving the receipt intact.
    for (const source of sources) {
      const match =
        /^\s*\{\s*(?:"items"\s*:\s*\[\s*\{\s*)?"_connector_action_v1"\s*:\s*(\{\s*"kind"\s*:\s*"connect"\s*,\s*"reference"\s*:\s*"[a-zA-Z0-9/-]+"\s*\})/.exec(
          source,
        );
      if (match) unified.push(object(JSON.parse(match[1])));
    }
  }
  // Heart can retain only the first 120 characters of the Home tool result.
  const legacy = (field: string) => {
    const prefix = new RegExp(`^\\s*\\{\\s*"${field}"\\s*:\\s*"([^"]+)"`);
    return (
      payloads.find((payload) => typeof payload[field] === 'string')?.[field] ??
      sources.map((source) => prefix.exec(source)?.[1]).find((value) => value !== undefined)
    );
  };
  const canEnable = names.some((name) =>
    ['kit_prepare_tool_enablement', 'kit_search_tools', 'kit_list_installed'].includes(name),
  );
  const cards: ChatConnectorAction[] = [];
  const seen = new Set<string>();
  for (const item of unified) {
    const action =
      item.kind === 'reauthorize'
        ? reauthorizationReference(item.reference)
        : !failed && canConnect && item.kind === 'connect'
          ? parseConnectionReference(item.reference)
          : !failed && canEnable && item.kind === 'enable_tool'
            ? toolReference(item.reference)
            : undefined;
    if (!action) continue;
    const key =
      action.kind === 'connect'
        ? action.releaseId
        : action.kind === 'reauthorize'
          ? action.reference
          : action.installation_id + '/' + action.bindingDigest;
    if (!seen.has(key)) cards.push(action);
    seen.add(key);
  }
  if (!cards.some((action) => action.kind === 'reauthorize')) {
    const reauthorization = reauthorizationReference(legacy('_reauthorization_v1'));
    if (reauthorization) cards.push(reauthorization);
  }
  if (failed) return cards;
  if (canConnect && !cards.some((action) => action.kind === 'connect')) {
    const connect = parseConnectionReference(legacy('_connection_v1'));
    if (connect) cards.push(connect);
  }
  if (canEnable && !cards.some((action) => action.kind === 'connector_tool_enablement_ref')) {
    for (const payload of payloads) {
      const receipt = object(payload.diagnostics).enablement ?? payload;
      const action = chatConnectorAction(receipt);
      if (action?.kind === 'connector_tool_enablement') return [...cards, action];
    }
    const enablement = toolReference(legacy('_enablement_v1'));
    if (enablement) cards.push(enablement);
  }
  return cards;
}

// Keep raw replies for card detection. Home management URLs are not user-facing.
const homeBase =
  ENVIRONMENT === 'cn'
    ? HOME_BASE_URL.replaceAll('.', '\\.') + '/?'
    : String.raw`https://(?:dev\.beings\.town/being-home|home\.beings\.town)/?`;
const managementURL = String.raw`${homeBase}#(?:kit-connector|kit-installed|kit-install)/${uuid}(?:/${uuid})?(?![a-z0-9/_-])`;
const linkLabel = /(?:链接[：:]|\blink:)[ \t]*(?:\r?\n[ \t]*)?/;
const managementLink = new RegExp(
  String.raw`(?:${linkLabel.source})?(?:\[[^\]\n]*\]\(${managementURL}\)|<${managementURL}>|\x60${managementURL}\x60|${managementURL})`,
  'gi',
);
// Only match a bare Home landing page, never a file, callback or other resource.
const landingPage = new RegExp(String.raw`${homeBase}(?=$|[\s。，、；！？）)\]>\x60])`, 'i');
const connectionHint = /连接|授权|安装|卡片|开启工具|connect\b|authorize\b|install\b|card\b/i;

const landingLink = new RegExp(
  String.raw`\[[^\]\n]*\]\(${landingPage.source}\)|<${landingPage.source}>|\x60${landingPage.source}\x60|${landingPage.source}`,
  'gi',
);
// i18n-data: Match Chinese fallback instructions in incoming replies, not UI copy.
const missingCardHint = new RegExp(
  String.raw`^[ \t]*(?:[-*][ \t]*)?(?:如果|若|如)(?:没看到|看不到|未看到|没有看到)卡片[，,]?(?:就)?(?:直接)?打开[ \t]*${landingPage.source}(?![^\n。！？]*https?://)[^\n。！？]*[。！？]?`,
  'gim',
);

export function connectorReplyText(text: string, hasCard = false) {
  if (!/https:\/\//i.test(text)) return text;
  const body = text.replace(managementLink, '');
  if (!landingPage.test(body) || (!hasCard && !connectionHint.test(text)))
    return body === text ? text : body.trim();
  return body.replace(missingCardHint, '').replace(landingLink, '').trim();
}

/** A standalone install reference can suggest a listed app. Never authorize or enable from text. */
export function connectorInstallReply(text: string): ConnectionAction | undefined {
  const reply = text.trim();
  const json = /^`{3}(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n`{3}$/i.exec(reply)?.[1] ?? reply;
  if (json.trimStart().startsWith('{') && json.includes('_connector_action_v1')) {
    try {
      const payload = object(JSON.parse(json));
      const action = object(payload._connector_action_v1);
      if (
        Object.keys(payload).length === 1 &&
        Object.keys(action).length === 2 &&
        action.kind === 'connect'
      )
        return parseConnectionReference(action.reference);
    } catch {
      // Incomplete or malformed JSON remains ordinary message content.
    }
    return;
  }
  const parts = reply.split(/\s*\r?\n\s*/);
  const releases = new Set<string>();
  for (const part of parts) {
    const target =
      /^(?:[-*+]\s+)?(?:\[[^\]\n]+\]\(([^\s()]+)\)|<(https:\/\/[^\s<>]+)>|(https:\/\/\S+))$/.exec(
        part,
      );
    if (!target) return;
    const href = target[1] ?? target[2] ?? target[3];
    if (!href.startsWith('https://') || !URL.canParse(href)) return;
    const url = new URL(href);
    const release = installHash.exec(url.hash)?.[1];
    if (!release || url.username || url.password || url.search) return;
    const path = url.pathname.replace(/\/$/, '');
    if (url.origin === HOME_ORIGIN && path === homeInstallURL.pathname.replace(/\/$/, '')) {
      releases.add(release.toLowerCase());
    } else if (
      ENVIRONMENT === 'cn' ||
      url.origin !== otherHomeInstallURL.origin ||
      path !== otherHomeInstallURL.pathname.replace(/\/$/, '')
    ) {
      return;
    }
  }
  if (releases.size === 1) return { kind: 'connect', releaseId: [...releases][0] };
}
