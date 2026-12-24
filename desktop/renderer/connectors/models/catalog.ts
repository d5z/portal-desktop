import type {
  HomeConnectorAccount,
  HomeConnectorCatalogItem,
  HomeConnectorDetail,
  HomeConnectorInstallation,
  HomeConnectorPreview,
  HomeConnectorTool,
} from '../../../shared/home/api';
import type { LocalKit } from '../../../shared/host/tools';

export const pendingStatuses = ['awaiting_account', 'preparing', 'unknown'];
const hasLocalRuntime = (kit: HomeConnectorCatalogItem) => (kit.runtimes || []).includes('local');
export const hasRemoteRuntime = (kit: HomeConnectorCatalogItem) =>
  (kit.runtimes || []).some((runtime) => runtime === 'shared' || runtime === 'cloud');
export const isLocalKit = (kit: HomeConnectorCatalogItem) =>
  kit.local_install === undefined
    ? hasLocalRuntime(kit) && !hasRemoteRuntime(kit)
    : kit.local_install?.kind === 'town';
// A desktop catalog destination, never a release ID for the Kit API.
const botEntry = Symbol('feishu');
export interface FeishuEntry extends HomeConnectorCatalogItem {
  [botEntry]: true;
  legacy: HomeConnectorCatalogItem[];
  bound: boolean;
}
export const isFeishuEntry = (kit: HomeConnectorCatalogItem): kit is FeishuEntry => botEntry in kit;
export const isFeishuKit = (kit: HomeConnectorCatalogItem) =>
  !isLocalKit(kit) &&
  (kit.account_providers?.includes('feishu_app_bot') ||
    (kit.account_providers?.includes('feishu') &&
      kit.kit_id.split('/').at(-1)?.toLowerCase() === 'feishu'));

export function feishuEntry(
  kits: HomeConnectorCatalogItem[],
  installations: HomeConnectorInstallation[],
  name: string,
  description: string,
  bound: boolean,
): FeishuEntry {
  const matches = kits.filter(isFeishuKit);
  const legacy = matches.filter(
    (kit) =>
      kit.account_providers.includes('feishu') &&
      kit.installation_ids.some((id) =>
        installations.some((item) => item.id === id && item.desired_state !== 'removed'),
      ),
  );
  return {
    [botEntry]: true,
    release_id: 'builtin:feishu',
    kit_id: 'feishu',
    name,
    description,
    icon_url: matches.find((kit) => kit.icon_url)?.icon_url,
    version: '',
    category: '',
    runtimes: ['cloud'],
    account_providers: ['feishu_app_bot'],
    requires_accounts: false,
    availability: 'listed',
    unavailable_reason: null,
    installation_ids: legacy.flatMap((kit) => kit.installation_ids),
    legacy,
    bound,
  };
}

export const localSourceId = (kit: HomeConnectorCatalogItem) =>
  kit.local_install?.source_id ||
  (kit.local_install === undefined && hasLocalRuntime(kit) ? kit.kit_id : undefined);
export function localKitFor(kit: HomeConnectorCatalogItem, localKits: LocalKit[]) {
  if (isFeishuEntry(kit)) return;
  const sourceId = localSourceId(kit);
  return localKits.find(
    (item) =>
      item.installSource?.releaseId === kit.release_id ||
      (sourceId && item.installSource?.sourceId === sourceId) ||
      item.name === kit.kit_id ||
      item.name === kit.name,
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
