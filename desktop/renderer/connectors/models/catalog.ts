import type {
  HomeConnectorAccount,
  HomeConnectorCatalogItem,
  HomeConnectorDetail,
  HomeConnectorInstallation,
  HomeConnectorPreview,
  HomeConnectorTool,
} from '../../../shared/home/api';
import { permissionKit } from '../../town/models/tool-library';
import type { LocalKit } from '../../../shared/host/tools';

export const pendingStatuses = ['awaiting_account', 'preparing', 'unknown'];
const hasLocalRuntime = (kit: HomeConnectorCatalogItem) => (kit.runtimes || []).includes('local');
export const hasRemoteRuntime = (kit: HomeConnectorCatalogItem) =>
  (kit.runtimes || []).some((runtime) => runtime === 'shared' || runtime === 'cloud');
export const isLocalKit = (kit: HomeConnectorCatalogItem) =>
  kit.local_install === undefined
    ? hasLocalRuntime(kit) && !hasRemoteRuntime(kit)
    : kit.local_install?.kind === 'town';
export const localSourceId = (kit: HomeConnectorCatalogItem) =>
  kit.local_install?.source_id ||
  (kit.local_install === undefined && hasLocalRuntime(kit) ? kit.kit_id : undefined);
export function linkedLocalKit(kit: HomeConnectorCatalogItem, localKits: LocalKit[]) {
  const sourceId = localSourceId(kit);
  if (sourceId) return permissionKit(localKits, sourceId, kit.release_id);
}

// Legacy matches may describe installation status, but cannot authorize a switch.
export function localKitFor(kit: HomeConnectorCatalogItem, localKits: LocalKit[]) {
  const sourceId = localSourceId(kit);
  if (!sourceId) return;
  return (
    linkedLocalKit(kit, localKits) ??
    localKits.find(
      (item) =>
        item.installSource?.releaseId === kit.release_id ||
        item.installSource?.sourceId === sourceId ||
        item.name === kit.kit_id ||
        item.name === kit.name,
    )
  );
}
export const localKitDetail = (kit: HomeConnectorCatalogItem): HomeConnectorDetail => ({
  name: kit.name,
  icon_url: kit.icon_url,
  skills: [],
  accounts: [],
  methods: [],
});
export const toolKey = (
  tool: Pick<HomeConnectorTool, 'component_id' | 'connection_id' | 'export'>,
) => `${tool.component_id}:${tool.connection_id}:${tool.export}`;
// Older catalog details omit pairing even when the permission preview identifies Weixin Bot.
export const isWeixinPreview = (preview: HomeConnectorPreview) =>
  preview.read_actions.includes('weixin_bot.get_updates') &&
  preview.write_actions.includes('weixin_bot.send_message');
export type ToggleTool = (
  installationId: string,
  tool: HomeConnectorTool,
  enabled: boolean,
) => void;

// Home writes Being access per installation. A shared binding cannot safely
// represent an individual account switch.
export function independentAccess(
  account: HomeConnectorAccount,
  accounts: HomeConnectorAccount[],
  installations: HomeConnectorInstallation[],
) {
  const active = account.installation_ids;
  return (
    !!account.id &&
    active.length === 1 &&
    !!active[0] &&
    accounts.filter((item) => item.id === account.id).length === 1 &&
    installations.filter((item) => item.id === active[0] && item.desired_state !== 'removed')
      .length === 1 &&
    !accounts.some((item) => item.id !== account.id && item.installation_ids.includes(active[0]))
  );
}

export function usableAccount(
  account: HomeConnectorAccount,
  installation: HomeConnectorInstallation,
) {
  return (
    account.usable === true &&
    account.grant_revoked === false &&
    account.requires_adoption === false &&
    account.status !== 'reauth_required' &&
    installation.desired_state === 'enabled' &&
    (installation.status === 'ready' || installation.status === 'degraded')
  );
}

// Use the same installation for the account badge, tool list and tool mutations.
export function accountInstallation(
  account: HomeConnectorAccount | undefined,
  installations: HomeConnectorInstallation[],
) {
  if (!account) return;
  const current = installations.filter(
    (item) => account.installation_ids.includes(item.id) && item.desired_state !== 'removed',
  );
  return (
    current.find((item) => item.desired_state === 'enabled' && item.status === 'ready') ||
    current.find((item) => item.desired_state === 'enabled') ||
    current[0]
  );
}
