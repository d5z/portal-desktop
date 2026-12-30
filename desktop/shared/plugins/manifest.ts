import { TOWN_ENABLED } from '../environment';
import { localizedLabels } from '../i18n';
import { t } from '../locales/plugins';
import { gt, valid } from 'semver';
import { parsePluginIcon } from './icon';
import { parseAgentContract } from './agent';
import type {
  PluginAgentContract,
  PluginChangeEvent,
  PluginResourceKind,
  PluginWorkspaceContext,
} from '../../../plugins/sdk';
export type { GroveSDK, PluginBeingContext } from '../../../plugins/sdk';
export const PLUGIN_CAPABILITIES = localizedLabels({
  storage: () => t('storage'),
  'external.open': () => t('externalOpen'),
  network: () => t('network'),
  'agent.read': () => t('agentRead'),
  'agent.write': () => t('agentWrite'),
  'town.public.read': () => t('townPublicRead'),
  'town.private.read': () => t('townPrivateRead'),
  'being.read': () => t('beingRead'),
  'being.compose': () => t('beingCompose'),
  'being.chat': () => t('beingChat'),
  ui: () => t('ui'),
  'workspace.read': () => t(TOWN_ENABLED ? 'workspaceRead' : 'workspacePageRead'),
  'being.tasks.read': () => t('beingTasksRead'),
  'work.read': () => t('workRead'),
  'work.write': () => t('workWrite'),
  'work.execute': () => t('workExecute'),
  'work.view': () => t('workView'),
  'work.import': () => t('workImport'),
});
export type PluginCapability = keyof typeof PLUGIN_CAPABILITIES;
/** Shell only. The plugin receives the business response, never this authorization. */
export const pluginWorkAccessHeader = 'X-Grove-Work-Access';
export interface PluginWorkRequestGrant {
  url: string;
  access: string;
  method: 'GET' | 'POST' | 'PATCH';
  body?: string;
}
export interface PluginCommand {
  id: string;
  title: string;
  view: string;
}
export interface PluginSlot {
  id: string;
  title: string;
  view: string;
  location: 'right-sidebar' | 'resource-actions';
  resourceKinds?: PluginResourceKind[];
}
export const PLUGIN_RESOURCE_KINDS: PluginResourceKind[] = [
  'seeds',
  'scrolls',
  'embers',
  'kits',
  'announcements',
  'contacts',
  'mail',
  'bonfire',
  'firesides',
];
/** Trusted shell -> main only. Never exposed on window.grove. */
export interface PluginHostContext {
  endpoint: string;
  sceneId: string;
  townGeneration: number;
  context: PluginWorkspaceContext;
}

export type PluginEvent =
  | { token: string; type: 'being.delta'; data: { text: string } }
  | { token: string; type: 'subscription'; data: { id: number; event: PluginChangeEvent } };
/** Public desktop plugin API v1; additive features use sdkVersion/minSdkVersion. */
const sdkVersions = [
  '1.0.0',
  '1.1.0',
  '1.2.0',
  '1.3.0',
  '1.4.0',
  '1.5.0',
  '1.6.0',
  '1.7.0',
  '1.8.0',
  '1.9.0',
  '1.10.0',
  '1.11.0',
] as const;
export interface PluginManifest {
  schemaVersion: 1;
  apiVersion: 1;
  minSdkVersion?: (typeof sdkVersions)[number];
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  entry: string;
  icon?: string;
  capabilities: PluginCapability[];
  contributes: {
    agent?: PluginAgentContract;
    views: { id: string; title: string; icon?: string }[];
    commands?: PluginCommand[];
    settingsView?: string;
    slots?: PluginSlot[];
    workView?: string;
  };
}
export const officialPluginPathPrefix = '/api/plugins/';

export function pluginUpgradeAvailable(version: string, current: string) {
  return !!valid(version) && !!valid(current) && gt(version, current);
}

export interface InstalledPlugin {
  manifest: PluginManifest;
  enabled: boolean;
  source: { kind: 'local' | 'grove' | 'bundled'; id?: string };
  sha256: string;
  installedAt: string;
  placements?: Record<string, PluginPlacement>;
  iconOverrides?: Record<string, string>;
  visibleSidebarSlots?: string[];
}
export type PluginPlacement = 'page' | 'navigation' | 'window';
type PluginDraft = { text: string; sceneId: string };
type PluginUIAction = { method: string; value: unknown };
export type PluginHostAction =
  | { action: 'compose'; value: PluginDraft }
  | { action: 'ui'; value: PluginUIAction }
  | { action: 'commands' }
  | { action: 'dock'; value: { id: string; view: string } };
export type PluginHostRequest = PluginHostAction & { requestId: string };
export interface PluginWindowInfo {
  id: string;
  view: string;
  command?: string;
  title: string;
  theme: 'light' | 'dark';
  platform: string;
}
export interface PluginWindowAPI {
  readonly locale?: import('../i18n').Locale;
  onLocaleChanged?(
    callback: (locale: import('../i18n').Locale, state: import('../i18n').HostLocale) => void,
  ): () => void;
  info(): Promise<PluginWindowInfo>;
  open(): Promise<PluginSession>;
  close(token: string): Promise<void>;
  call(token: string, method: string, value?: unknown): Promise<unknown>;
  action(action: 'compose', value: PluginDraft): Promise<{ inserted: boolean }>;
  action(action: 'ui', value: PluginUIAction): Promise<void>;
  action(action: 'commands' | 'dock'): Promise<void>;
  onEvent(callback: (event: PluginEvent) => void): () => void;
  onTheme(callback: (theme: 'light' | 'dark') => void): () => void;
}
declare global {
  interface Window {
    beingsPluginWindow?: PluginWindowAPI;
  }
}
export interface PluginLibrary {
  plugins: InstalledPlugin[];
  problems: string[];
  official?: PluginManifest[];
}
export interface PluginSession {
  token: string;
  url: string;
}
export interface DesktopPluginAPI {
  setIcon?(id: string, view: string, icon: string | null): Promise<void>;
  setSidebarSlotVisible?(id: string, slot: string, visible: boolean): Promise<void>;
  setPlacement?(id: string, view: string, placement: PluginPlacement): Promise<void>;
  openWindow?(id: string, view: string, command?: string): Promise<void>;
  onHostRequest?(callback: (request: PluginHostRequest) => void): () => void;
  replyHostRequest?(id: string, value?: unknown, error?: string): Promise<void>;
  list(): Promise<PluginLibrary>;
  importLocal(): Promise<string | undefined>;
  installGrove?(id: string): Promise<boolean>;
  setEnabled(id: string, enabled: boolean): Promise<void>;
  remove(id: string): Promise<boolean>;
  open(id: string, view: string, command?: string, slot?: string): Promise<PluginSession>;
  updateContext?(context: PluginHostContext): Promise<void>;
  close(token: string): Promise<void>;
  call(token: string, method: string, value?: unknown): Promise<unknown>;
  onEvent?(callback: (event: PluginEvent) => void): () => void;
}

export function groveEntryKind(entry: Record<string, unknown>): 'plugin' | 'kit' | 'app' {
  const tagged =
    Array.isArray(entry.tags) &&
    entry.tags.some((tag) => {
      const name =
        typeof tag === 'string'
          ? tag
          : tag && typeof tag === 'object'
            ? (tag as Record<string, unknown>).name
            : '';
      return typeof name === 'string' && name.toLowerCase() === 'plugin';
    });
  return entry.kind === 'plugin' || (entry.kind === 'app' && tagged)
    ? 'plugin'
    : entry.kind === 'app'
      ? 'app'
      : 'kit';
}

/** Native plugins and legacy tagged Apps share the same fixed Release asset. */
export function pluginReleaseUrl(entry: Record<string, unknown>): string | undefined {
  if (
    typeof entry.repo_url !== 'string' ||
    typeof entry.release_tag !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(entry.release_tag)
  )
    return;
  try {
    const url = new URL(entry.repo_url);
    if (
      url.protocol !== 'https:' ||
      url.hostname !== 'github.com' ||
      url.username ||
      url.password ||
      url.port ||
      url.search ||
      url.hash ||
      !/^\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_.-]+\/?$/.test(url.pathname)
    )
      return;
    return `${url.origin}${url.pathname.replace(/\/$/, '').replace(/\.git$/, '')}/releases/download/${encodeURIComponent(entry.release_tag)}/desktop-plugin.tar.gz`;
  } catch {
    return;
  }
}

export function pluginId(value: unknown): asserts value is string {
  if (
    typeof value !== 'string' ||
    !/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/.test(value) ||
    value.length > 100 ||
    /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(value)
  )
    throw new Error(t('invalidPluginId'));
}
export function parsePluginManifest(raw: unknown): PluginManifest {
  if (!raw || typeof raw !== 'object') throw new Error(t('missingManifest'));
  const m = raw as PluginManifest;
  pluginId(m.id);
  if (m.schemaVersion !== 1 || m.apiVersion !== 1) throw new Error(t('apiVersion'));
  const sdk = m.minSdkVersion === undefined ? -1 : sdkVersions.indexOf(m.minSdkVersion);
  if (m.minSdkVersion !== undefined && sdk < 0) throw new Error(t('sdkVersion'));
  for (const key of ['name', 'description', 'author'] as const) {
    if (typeof m[key] !== 'string' || !m[key].trim() || m[key].length > 1000)
      throw new Error(t('invalidProperty', { key }));
  }
  if (
    typeof m.version !== 'string' ||
    !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(m.version) ||
    m.version.length > 80
  )
    throw new Error(t('invalidVersion'));
  if (typeof m.entry !== 'string' || !/^[a-zA-Z0-9_-]+\.html$/.test(m.entry))
    throw new Error(t('invalidEntry'));
  if (
    !Array.isArray(m.capabilities) ||
    new Set(m.capabilities).size !== m.capabilities.length ||
    m.capabilities.some(
      (c) => !Object.hasOwn(PLUGIN_CAPABILITIES, c) || (!TOWN_ENABLED && c.startsWith('town.')),
    )
  )
    throw new Error(t('unsupportedCapability'));
  if (m.capabilities.some((c) => c.startsWith('agent.')) && sdk < sdkVersions.indexOf('1.4.0'))
    throw new Error(t('agentSdk'));
  if (
    m.capabilities.some((c) => c === 'network' || c === 'external.open') &&
    sdk < sdkVersions.indexOf('1.5.0')
  )
    throw new Error(t('networkSdk'));
  if (m.capabilities.includes('work.read') && sdk < sdkVersions.indexOf('1.7.0'))
    throw new Error(t('workSdk'));
  if (
    m.capabilities.some((c) => c === 'work.write' || c === 'work.execute') &&
    sdk < sdkVersions.indexOf('1.8.0')
  )
    throw new Error(t('workExecuteSdk'));
  if (
    m.capabilities.some((c) => c === 'work.view' || c === 'work.import') &&
    sdk < sdkVersions.indexOf('1.9.0')
  )
    throw new Error(t('workImportSdk'));
  const agent =
    m.contributes?.agent === undefined ? undefined : parseAgentContract(m.contributes.agent);
  if (m.capabilities.some((c) => c.startsWith('agent.')) && !agent)
    throw new Error(t('contractRequired'));
  if (agent && (!m.capabilities.includes('agent.read') || sdk < sdkVersions.indexOf('1.4.0')))
    throw new Error(t('contractRequirements'));
  if (
    !Array.isArray(m.contributes?.views) ||
    !m.contributes.views.length ||
    m.contributes.views.length > 8
  )
    throw new Error(t('viewLimit'));
  if (m.icon !== undefined) parsePluginIcon(m.icon);
  const ids = new Set<string>();
  for (const view of m.contributes.views) {
    if (!view) throw new Error(t('invalidView'));
    pluginId(view.id);
    if (
      ids.has(view.id) ||
      typeof view.title !== 'string' ||
      !view.title.trim() ||
      view.title.length > 60
    )
      throw new Error(t('duplicateView'));
    if (view.icon !== undefined) parsePluginIcon(view.icon);
    ids.add(view.id);
  }
  const commands = m.contributes.commands;
  if (commands !== undefined) {
    if (!Array.isArray(commands) || commands.length > 30) throw new Error(t('commandLimit'));
    const commandIds = new Set<string>();
    for (const command of commands) {
      if (!command) throw new Error(t('invalidCommand'));
      pluginId(command.id);
      if (
        commandIds.has(command.id) ||
        !ids.has(command.view) ||
        typeof command.title !== 'string' ||
        !command.title.trim() ||
        command.title.length > 80
      )
        throw new Error(t('duplicateCommand'));
      commandIds.add(command.id);
    }
  }
  if (m.contributes.settingsView !== undefined && !ids.has(m.contributes.settingsView))
    throw new Error(t('missingSettingsView'));
  if (
    m.contributes.workView !== undefined &&
    (!ids.has(m.contributes.workView) ||
      !m.capabilities.includes('work.view') ||
      !m.capabilities.includes('work.read'))
  )
    throw new Error(t('workViewRequired'));
  const slots = m.contributes.slots;
  if (slots !== undefined) {
    if (!Array.isArray(slots) || slots.length > 12 || !m.capabilities.includes('ui'))
      throw new Error(t('slotLimit'));
    const slotIds = new Set<string>();
    for (const slot of slots) {
      if (!slot) throw new Error(t('invalidSlot'));
      pluginId(slot.id);
      if (
        slotIds.has(slot.id) ||
        !ids.has(slot.view) ||
        !['right-sidebar', 'resource-actions'].includes(slot.location) ||
        typeof slot.title !== 'string' ||
        !slot.title.trim() ||
        slot.title.length > 60
      )
        throw new Error(t('duplicateSlot'));
      if (
        slot.resourceKinds !== undefined &&
        (!Array.isArray(slot.resourceKinds) ||
          !slot.resourceKinds.length ||
          slot.resourceKinds.length > PLUGIN_RESOURCE_KINDS.length ||
          new Set(slot.resourceKinds).size !== slot.resourceKinds.length ||
          slot.resourceKinds.some((kind) => !PLUGIN_RESOURCE_KINDS.includes(kind)))
      )
        throw new Error(t('invalidResourceKind'));
      slotIds.add(slot.id);
    }
  }
  return {
    schemaVersion: 1,
    apiVersion: 1,
    ...(m.minSdkVersion ? { minSdkVersion: m.minSdkVersion } : {}),
    id: m.id,
    name: m.name,
    version: m.version,
    description: m.description,
    author: m.author,
    entry: m.entry,
    ...(m.icon !== undefined ? { icon: m.icon } : {}),
    capabilities: [...m.capabilities],
    contributes: {
      ...(agent ? { agent } : {}),
      views: m.contributes.views.map((v) => ({
        id: v.id,
        title: v.title,
        ...(v.icon !== undefined ? { icon: v.icon } : {}),
      })),
      ...(commands
        ? { commands: commands.map((c) => ({ id: c.id, title: c.title, view: c.view })) }
        : {}),
      ...(m.contributes.settingsView ? { settingsView: m.contributes.settingsView } : {}),
      ...(m.contributes.workView ? { workView: m.contributes.workView } : {}),
      ...(slots
        ? {
            slots: slots.map((s) => ({
              id: s.id,
              title: s.title,
              view: s.view,
              location: s.location,
              ...(s.resourceKinds ? { resourceKinds: [...s.resourceKinds] } : {}),
            })),
          }
        : {}),
    },
  };
}
