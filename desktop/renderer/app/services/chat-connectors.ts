import type { ChatConnectorIconEntry, ChatConnectorAction, ChatConnectorBatchResult, ChatConnectorCardState, ChatConnectorOperation, ChatConnectorReauthorization, ChatConnectorToolBinding } from '../../../shared/chat-connectors';
import { HOME_DEV, matchesHomeHeart, resolveHomeResource, type HomeAppDetail, type HomeConnectorBeingAccess, type HomeConnectorDetail, type HomeConnectorEnableAll, type HomeConnectorEnableState, type HomeConnectorInstallation, type HomeConnectorTool, type HomeConnectorToolChange, type HomeHeart } from '../../../shared/home';
import { homeConnectorResources } from '../../shared/services/home-connector-resources';
import type { AppModel } from '../models/app';

const iconCatalogs = new WeakMap<AppModel, { scope: string; entries: Promise<ChatConnectorIconEntry[]> }>();

export async function chatConnectorIcons(app: AppModel): Promise<ChatConnectorIconEntry[]> {
  const home = app.api.home;
  const catalog = home?.connectors;
  if (!catalog) return [];
  const state = await home.state();
  if (!state.authenticated) return [];
  const scope = JSON.stringify([state.accountId, state.sessionVersion, state.contextVersion]);
  const cached = iconCatalogs.get(app);
  if (cached?.scope === scope) return cached.entries;
  const entries = (async () => {
    const icons: ChatConnectorIconEntry[] = [];
    let after: string | undefined;
    do {
      const page = await catalog.catalog({ after });
      for (const item of page.items) {
        icons.push({ releaseId: item.release_id, name: item.name, iconURL: item.icon_url ?? undefined, description: item.description });
      }
      after = page.next_after ?? undefined;
    } while (after && iconCatalogs.get(app)?.scope === scope);
    return icons;
  })();
  iconCatalogs.set(app, { scope, entries });
  void entries.catch(() => { if (iconCatalogs.get(app)?.entries === entries) iconCatalogs.delete(app); });
  return entries;
}

export function matchesReauthorizationIntent(state: HomeConnectorEnableState, id: string, action: ChatConnectorReauthorization) {
  return state.id === id && state.release_id === action.releaseId &&
    (state.connection_id === action.connectionId || (state.connection_id === null && state.status !== 'ready'));
}

async function chatConnectorHome(app: AppModel, current: () => boolean) {
  const access = app.api.home?.connectorResources;
  const settings = app.snapshot?.settings;
  const home = app.homeState;
  if (!access || (!settings?.hasToken && home?.desktopAccess !== 'home')) return null;
  const resources = homeConnectorResources(access);
  const context = await resources.context();
  const homeChat = home?.desktopAccess === 'home';
  if (!context.account || !current() || (homeChat
    ? context.account !== home.accountId || context.session !== home.sessionVersion
    : context.endpoint !== settings?.endpoint)) return null;
  const get = <T>(path: string) => resources.request<T>(context, '/v1/me/' + path);
  const heart = await get<HomeHeart>('heart');
  const matchingBeing = homeChat
    ? heart.configured && !heart.conflicted && !!home.chatBeingId
    : matchesHomeHeart(settings ?? null, heart);
  if (!matchingBeing || !current()) return null;
  return { resources, context, get };
}

export async function enableChatConnectorTools(
  app: AppModel, actions: ChatConnectorToolBinding[], current: () => boolean,
): Promise<ChatConnectorBatchResult | null> {
  const first = actions[0];
  const now = Date.now();
  if (!first || actions.some(action => action.installation_id !== first.installation_id ||
      action.connection_id !== first.connection_id || action.being_profile_id !== first.being_profile_id ||
      Date.parse(action.expires_at) <= now)) return null;
  const home = await chatConnectorHome(app, current);
  if (!home || !current() || actions.some(action => Date.parse(action.expires_at) <= Date.now())) return null;
  const { resources, context } = home;
  const input: HomeConnectorEnableAll = { tools: actions.map(action => ({
    component_id: action.component_id, connection_id: action.connection_id, export: action.export,
    contract_digest: action.contract_digest, request_id: action.request_id, expected_revision: action.expected_revision,
    being_profile_id: action.being_profile_id, enabled: true, confirm_write: true,
  })) };
  const path = '/v1/me/kit-installations/' + first.installation_id + '/connector-tools/enable-all';
  const updated = await resources.request<HomeConnectorTool[]>(context, path, 'POST', input);
  const result: ChatConnectorBatchResult = {};
  for (const action of actions) {
    const tool = updated.find(item => item.component_id === action.component_id &&
      item.connection_id === action.connection_id && item.export === action.export);
    if (!tool?.enabled) return null;
    result[action.request_id] = tool.available ? 'ready' : 'unavailable';
  }
  return result;
}

export async function runChatConnectorAction(
  app: AppModel, action: ChatConnectorAction, operation: ChatConnectorOperation, current: () => boolean,
): Promise<ChatConnectorCardState | null> {
  const lookup = action.kind === 'connector_tool_enablement_lookup' ? action : undefined;
  if (lookup && (!HOME_DEV || operation !== 'read' || Date.parse(lookup.expires_at) <= Date.now())) return null;
  const home = await chatConnectorHome(app, current);
  if (!home) return null;
  const { resources, context, get } = home;

  if (action.kind === 'connect' || action.kind === 'reauthorize') {
    const detail = await get<HomeAppDetail>('app-catalog/' + action.releaseId);
    if (detail.kind !== 'cloud_connector' || detail.app.release_id !== action.releaseId || detail.app.availability !== 'listed') return null;
    const icon = detail.app.icon_url || detail.connector.icon_url;
    const catalogEntry = (await chatConnectorIcons(app).catch(() => [])).find(entry => entry.releaseId === action.releaseId);
    const iconURL = catalogEntry?.iconURL ?? (icon ? resolveHomeResource(icon).href : undefined);
    const description = detail.app.description?.trim() || catalogEntry?.description || '';
    const card = { releaseId: action.releaseId, name: detail.app.name, description, appDescription: description, iconURL };
    if (action.kind === 'reauthorize') {
      if (!detail.app.account_providers.includes('feishu')) return null;
      const account = detail.connector.accounts.find(item => item.id === action.connectionId);
      if (account?.auth_type !== 'oauth2' || account.grant_revoked ||
          !account.installation_ids.some(id => detail.app.installation_ids.includes(id))) return null;
      const reauthorizationCard = { ...card, accountName: account.display_name || undefined };
      const key = JSON.stringify([context.session, context.endpoint, context.account, action.reference]);
      const intent = app.chatReauthorizationIntents.get(key);
      if (intent) {
        const state = await get<HomeConnectorEnableState>('kit-connector-enables/' + encodeURIComponent(intent.id));
        if (!matchesReauthorizationIntent(state, intent.id, action)) return null;
        if (state.status === 'ready') return { ...reauthorizationCard, status: 'ready' };
        if (['awaiting_account', 'preparing', 'unknown'].includes(state.status)) return { ...reauthorizationCard, status: 'connecting' };
        app.chatReauthorizationIntents.delete(key);
      }
      if (Date.parse(action.expires_at) <= Date.now()) return { ...reauthorizationCard, status: 'expired' };
      if (operation === 'reauthorize' && current()) {
        app.openAppSettings({ ...detail.app, icon_url: iconURL ?? null },
          { action, context, detail: detail.connector, key });
        return { ...reauthorizationCard, status: 'connecting' };
      }
      return { ...reauthorizationCard, status: 'available' };
    }
    if (detail.app.installation_ids.length) {
      const installations = await Promise.all(detail.app.installation_ids.map(id => get<HomeConnectorInstallation>('kit-installations/' + encodeURIComponent(id))));
      return { ...card, status: installations.some(item => item.status === 'ready' && item.desired_state === 'enabled') ? 'ready' : 'connecting' };
    }
    if (!detail.connector.methods.length && !detail.connector.pairing && !detail.connector.accounts.some(account => account.usable)) return null;
    if (operation === 'connect' && current()) {
      app.openAppSettings({ ...detail.app, icon_url: iconURL ?? null });
      return { ...card, status: 'connecting' };
    }
    return { ...card, status: 'available' };
  }

  const root = 'kit-installations/' + action.installation_id;
  const [installation, beingAccess, tools] = await Promise.all([
    get<HomeConnectorInstallation>(root),
    get<HomeConnectorBeingAccess>(root + '/being-access'),
    get<HomeConnectorTool[]>(root + '/connector-tools'),
  ]);
  if (installation.status !== 'ready' || installation.desired_state !== 'enabled' || !beingAccess.enabled) return null;
  const authorized = tools.filter(item => item.account_authorized);
  let tool: HomeConnectorTool | undefined;
  if (action.kind === 'connector_tool_enablement_ref') {
    const matches = await Promise.all(authorized.map(async item => {
      const input = JSON.stringify([beingAccess.being_profile_id, action.installation_id, item.component_id,
        item.connection_id, item.export, item.revision, item.contract_digest]);
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
      const prefix = Array.from(new Uint8Array(digest, 0, 16), byte => byte.toString(16).padStart(2, '0')).join('');
      return prefix === action.bindingDigest ? item : undefined;
    }));
    const matching = matches.filter(item => item !== undefined);
    if (matching.length === 1) tool = matching[0];
  } else if (action.kind === 'connector_tool_enablement_lookup') {
    const matches = tools.filter(item =>
      item.action === 'feishu.' + action.export && item.export === action.export &&
      (!action.component_id || item.component_id === action.component_id && item.connection_id === action.connection_id));
    if (matches.length === 1 && matches[0].account_authorized && !matches[0].enabled) tool = matches[0];
  } else {
    if (beingAccess.being_profile_id !== action.being_profile_id) return null;
    tool = authorized.find(item => item.component_id === action.component_id && item.connection_id === action.connection_id &&
      item.export === action.export && item.contract_digest === action.contract_digest);
  }
  if (!tool) return null;
  const releaseId = encodeURIComponent(installation.root_release_id);
  const [connector, listing] = await Promise.all([
    get<HomeConnectorDetail>('kit-releases/' + releaseId + '/connector'),
    get<HomeAppDetail>('app-catalog/' + releaseId).catch(() => undefined),
  ]);
  const appInfo = listing?.kind === 'cloud_connector' && listing.app.release_id === installation.root_release_id ? listing.app : undefined;
  if (lookup && !appInfo?.account_providers.includes('feishu')) return null;
  const icon = appInfo?.icon_url || connector.icon_url;
  const catalogEntry = (await chatConnectorIcons(app).catch(() => [])).find(entry => entry.releaseId === installation.root_release_id);
  const iconURL = catalogEntry?.iconURL ?? (icon ? resolveHomeResource(icon).href : undefined);
  const account = connector.accounts.find(item => item.id === tool.connection_id);
  if (!account?.usable || account.grant_revoked || !account.installation_ids.includes(action.installation_id)) return null;

  const skill = connector.skills.find(item => item.export === tool.export);
  const toolBinding: ChatConnectorToolBinding = {
    kind: 'connector_tool_enablement', version: 1, status: 'confirmation_required',
    installation_id: action.installation_id, request_id: action.request_id, expires_at: action.expires_at,
    being_profile_id: beingAccess.being_profile_id, component_id: tool.component_id, connection_id: tool.connection_id,
    export: tool.export, contract_digest: tool.contract_digest, expected_revision: tool.revision,
  };
  const card = { releaseId: installation.root_release_id, name: skill?.name || tool.action || tool.export, description: tool.description || skill?.description || '',
    appName: appInfo?.name || connector.name, appDescription: appInfo?.description?.trim() || catalogEntry?.description,
    iconURL, accountName: account.display_name || undefined, writes: !tool.read_only, toolBinding };
  if (tool.enabled) return { ...card, status: tool.available ? 'ready' : 'unavailable' };
  if (Date.parse(action.expires_at) <= Date.now()) return { ...card, status: 'expired' };
  if (action.kind === 'connector_tool_enablement' && tool.revision !== action.expected_revision) return { ...card, status: 'changed' };
  if (operation !== 'enable' || !current()) return { ...card, status: 'available' };

  const input: HomeConnectorToolChange = {
    component_id: tool.component_id, connection_id: tool.connection_id, export: tool.export,
    contract_digest: tool.contract_digest, request_id: action.request_id, expected_revision: tool.revision,
    being_profile_id: beingAccess.being_profile_id, enabled: true, confirm_write: !tool.read_only,
  };
  const updated = await resources.request<HomeConnectorTool>(context, '/v1/me/' + root + '/connector-tools', 'PUT', input);
  if (!updated.enabled) return { ...card, status: 'changed' };
  return { ...card, status: updated.available ? 'ready' : 'unavailable' };
}
