import type { ChatConnectorAction, ChatConnectorCardState, ChatConnectorOperation } from '../../../shared/chat-connectors';
import { matchesHomeHeart, resolveHomeResource, type HomeAppDetail, type HomeConnectorBeingAccess, type HomeConnectorDetail, type HomeConnectorInstallation, type HomeConnectorTool, type HomeConnectorToolChange, type HomeHeart } from '../../../shared/home';
import { homeConnectorResources } from '../../shared/services/home-connector-resources';
import type { AppModel } from '../models/app';

export async function runChatConnectorAction(
  app: AppModel, action: ChatConnectorAction, operation: ChatConnectorOperation, current: () => boolean,
): Promise<ChatConnectorCardState | null> {
  const access = app.api.home?.connectorResources;
  const settings = app.snapshot?.settings;
  if (!access || !settings?.hasToken) return null;
  const resources = homeConnectorResources(access);
  const context = await resources.context();
  if (!context.account || context.endpoint !== settings.endpoint || !current()) return null;
  const get = <T>(path: string) => resources.request<T>(context, '/v1/me/' + path);
  const heart = await get<HomeHeart>('heart');
  if (!matchesHomeHeart(settings, heart) || !current()) return null;

  if (action.kind === 'connect') {
    const detail = await get<HomeAppDetail>('app-catalog/' + action.releaseId);
    if (detail.kind !== 'cloud_connector' || detail.app.release_id !== action.releaseId || detail.app.availability !== 'listed') return null;
    const card = { name: detail.app.name, description: detail.app.description };
    if (detail.app.installation_ids.length) {
      const installations = await Promise.all(detail.app.installation_ids.map(id => get<HomeConnectorInstallation>('kit-installations/' + encodeURIComponent(id))));
      return { ...card, status: installations.some(item => item.status === 'ready' && item.desired_state === 'enabled') ? 'ready' : 'connecting' };
    }
    if (!detail.connector.methods.length && !detail.connector.pairing && !detail.connector.accounts.some(account => account.usable)) return null;
    if (operation === 'connect' && current()) {
      app.openAppSettings({ ...detail.app, icon_url: detail.app.icon_url ? resolveHomeResource(detail.app.icon_url).href : null });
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
  } else {
    if (beingAccess.being_profile_id !== action.being_profile_id) return null;
    tool = authorized.find(item => item.component_id === action.component_id && item.connection_id === action.connection_id &&
      item.export === action.export && item.contract_digest === action.contract_digest);
  }
  if (!tool) return null;
  const connector = await get<HomeConnectorDetail>('kit-releases/' + encodeURIComponent(installation.root_release_id) + '/connector');
  const account = connector.accounts.find(item => item.id === tool.connection_id);
  if (!account?.usable || account.grant_revoked || !account.installation_ids.includes(action.installation_id)) return null;

  const skill = connector.skills.find(item => item.export === tool.export);
  const toolBinding: ChatConnectorCardState['toolBinding'] = action.kind === 'connector_tool_enablement_ref' ? {
    kind: 'connector_tool_enablement', version: 1, status: 'confirmation_required',
    installation_id: action.installation_id, request_id: action.request_id, expires_at: action.expires_at,
    being_profile_id: beingAccess.being_profile_id, component_id: tool.component_id, connection_id: tool.connection_id,
    export: tool.export, contract_digest: tool.contract_digest, expected_revision: tool.revision,
  } : undefined;
  const card = { name: skill?.name || tool.action || tool.export, description: tool.description || skill?.description || '',
    appName: connector.name, accountName: account.display_name || undefined, writes: !tool.read_only, toolBinding };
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
