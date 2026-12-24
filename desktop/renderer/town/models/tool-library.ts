import { t } from '../../locales/town';
import {
  groveEntryKind,
  type InstalledPlugin,
  type PluginManifest,
} from '../../../shared/plugins/manifest';
import { errorText } from '../../shared/models/store';
import type { TownServices } from '../../../shared/town/types';
import type {
  ToolLibraryAPI,
  LocalToolKind,
  LocalToolInventory,
  LocalToolPermission,
  LocalApp,
  LocalKit,
  KitLibrary,
  KitInstallPlan,
} from '../../../shared/host/tools';
import { str, type Data } from './data';

export interface ToolEntry {
  key: string;
  kind: 'app' | 'kit' | 'plugin';
  name: string;
  description: string;
  local: boolean;
  kit?: LocalKit;
  plugin?: InstalledPlugin;
  official?: PluginManifest;
  app?: LocalApp;
  remote?: Data;
}
// Names can identify a catalog card, but only one matching receipt can link its switch.
export function permissionKit(kits: LocalKit[], sourceId?: string, releaseId?: string) {
  const matches = kits.filter(({ installSource }) => {
    if (!installSource) return false;
    if (sourceId && installSource.sourceId && sourceId !== installSource.sourceId) return false;
    if (releaseId && installSource.releaseId) return releaseId === installSource.releaseId;
    return Boolean(sourceId && sourceId === installSource.sourceId);
  });
  return matches.length === 1 ? matches[0] : undefined;
}

export function toolEntries(
  remote: Data[],
  kits: LocalKit[],
  plugins: InstalledPlugin[],
  apps: LocalApp[],
  official: PluginManifest[] = [],
): ToolEntry[] {
  const entries: ToolEntry[] = [
    ...plugins.map((plugin) => ({
      key: `plugin:${plugin.manifest.id}`,
      kind: 'plugin' as const,
      name: plugin.manifest.name,
      description: plugin.manifest.description,
      local: true,
      plugin,
    })),
    ...kits.map((kit) => ({
      key: `kit:${kit.name}`,
      kind: 'kit' as const,
      name: kit.name,
      description: kit.description,
      local: true,
      kit,
    })),
    ...apps.map((app) => ({
      key: `app:${app.id}`,
      kind: 'app' as const,
      name: app.name,
      description: app.exists ? t('localAppLinked') : t('linkedAppNoLongerExists'),
      local: app.exists,
      app,
    })),
  ];
  for (const release of official) {
    const installed = entries.find((entry) => entry.plugin?.manifest.id === release.id);
    if (installed) installed.official = release;
    else
      entries.push({
        key: `plugin:${release.id}`,
        kind: 'plugin',
        name: release.name,
        description: release.description,
        local: false,
        official: release,
      });
  }
  for (const item of remote) {
    const kind = groveEntryKind(item),
      id = str(item.id),
      name = str(item.name);
    // Only installed plugins can match a remote record. Two absent plugin IDs
    // must never merge unrelated Grove entries and overwrite their detail IDs.
    const found = entries.find(
      (entry) =>
        entry.kind === kind &&
        (kind === 'plugin'
          ? Boolean(
              (typeof item.plugin_id === 'string' &&
                item.plugin_id &&
                entry.official?.id === item.plugin_id) ||
              (entry.plugin &&
                ((id && entry.plugin.source.kind === 'grove' && entry.plugin.source.id === id) ||
                  (typeof item.plugin_id === 'string' &&
                    item.plugin_id &&
                    entry.plugin.manifest.id === item.plugin_id))),
            )
          : kind === 'kit'
            ? entry.name === name
            : entry.app?.id === id),
    );
    if (found) {
      found.remote = item;
      continue;
    }
    entries.push({
      key: `grove:${id}`,
      kind,
      name,
      description: str(item.description),
      local: false,
      remote: item,
    });
  }
  return entries;
}

/** Own the local catalog, install ticket and credentials across Town and Connectors. */
export class ToolLibrary {
  private installedRequest = 0;
  readonly access: Record<
    LocalToolKind,
    {
      inventory?: LocalToolInventory;
      saving?: string;
      loading?: boolean;
      error?: 'load' | 'save';
      request: number;
    }
  > = { kit: { request: 0 }, custom: { request: 0 } };

  async loadAccess(kind: LocalToolKind) {
    const state = this.access[kind];
    if (!this.api.localToolPermissions || state.saving) return;
    const request = ++state.request;
    state.loading = true;
    state.error = undefined;
    this.changed();
    try {
      const inventory = await this.api.localToolPermissions(kind);
      if (request === state.request) state.inventory = inventory;
    } catch {
      if (request === state.request) {
        state.inventory = undefined;
        state.error = 'load';
      }
    } finally {
      if (request === state.request) {
        state.loading = false;
        this.changed();
      }
    }
  }

  async toggleTool(item: LocalToolPermission, selection?: { names: string[]; enabled: boolean }) {
    const state = this.access[item.kind];
    if (
      !this.api.setLocalToolEnabled ||
      state.loading ||
      state.saving ||
      !state.inventory?.items.includes(item)
    )
      return;
    const request = ++state.request;
    state.saving = item.choice.id;
    state.error = undefined;
    this.changed();
    try {
      const { id, revision, enabled } = item.choice;
      const next = selection
        ? await this.api.setLocalToolEnabled(
            item.kind,
            id,
            revision,
            selection.enabled,
            selection.names,
          )
        : await this.api.setLocalToolEnabled(item.kind, id, revision, !enabled);
      if (request === state.request) state.inventory = next;
    } catch {
      if (request === state.request) state.error = 'save';
    } finally {
      if (request === state.request) {
        state.saving = undefined;
        this.changed();
      }
    }
  }
  private lifecycleRevision = 0;
  apps: LocalApp[] = [];
  appsError = '';
  private appsRequest = 0;
  library: KitLibrary | null = null;
  loading = false;
  error = '';
  plan?: KitInstallPlan & { sourceId: string };
  pendingDelete?: LocalKit;
  revision = 0;
  preparingSourceId?: string;
  installBusy = false;
  installError = '';
  installRetried = false;
  environment: Record<string, string> = {};

  constructor(
    private api: ToolLibraryAPI & Pick<TownServices, 'home'>,
    private changed: () => void,
    private toast: (error: unknown) => void,
    private on: { installed(name: string): Promise<void>; deleted(name: string): void },
  ) {}
  cancelRefresh() {
    ++this.installedRequest;
    this.loading = false;
  }
  accessRevision = 0;
  resetAccess() {
    ++this.accessRevision;
    for (const kind of ['kit', 'custom'] as const) {
      const current = this.access[kind];
      this.access[kind] = { request: ++current.request };
    }
    this.changed();
  }
  reset() {
    this.resetAccess();
    ++this.lifecycleRevision;
    ++this.appsRequest;
    this.cancelRefresh();
    this.apps = [];
    this.appsError = this.error = this.installError = '';
    this.library = null;
    this.pendingDelete = undefined;
    // The main process serializes discard with install. A failed install keeps its ticket for retries.
    if (this.plan) void this.api.discardKit(this.plan.ticket).catch(() => {});
    this.plan = undefined;
    this.environment = {};
    this.preparingSourceId = undefined;
    this.installBusy = this.installRetried = false;
  }
  async refreshApps() {
    const request = ++this.appsRequest;
    try {
      const apps = (await this.api.localApps?.()) || [];
      if (request !== this.appsRequest) return;
      this.apps = apps;
      this.appsError = '';
    } catch (error) {
      if (request !== this.appsRequest) return;
      this.appsError = errorText(error);
    }
    this.changed();
  }
  findKit(name: string) {
    // Installation targets use manifest.name, including imports and older Grove installs.
    return this.library?.kits.find((kit) => kit.name === name);
  }
  async refreshKits() {
    const generation = ++this.installedRequest;
    this.loading = true;
    this.error = '';
    this.changed();
    try {
      const library = await this.api.localKits();
      if (generation !== this.installedRequest) return;
      this.library = library;
      return library;
    } catch (error) {
      if (generation === this.installedRequest) this.error = errorText(error);
    } finally {
      if (generation === this.installedRequest) {
        this.loading = false;
        this.changed();
      }
    }
  }
  get installPending() {
    return this.preparingSourceId !== undefined || this.installBusy || Boolean(this.plan);
  }
  async prepare(id: string, releaseId?: string) {
    if (this.installPending) return;
    this.preparingSourceId = id;
    this.changed();
    const revision = this.lifecycleRevision;
    try {
      const plan = await this.api.prepareKit(id, releaseId);
      if (revision !== this.lifecycleRevision) {
        await this.api.discardKit(plan.ticket);
        return;
      }
      this.plan = { ...plan, sourceId: id };
      this.environment = {};
      this.installError = '';
      this.installRetried = false;
    } catch (error) {
      if (revision === this.lifecycleRevision) this.toast(error);
    } finally {
      if (revision === this.lifecycleRevision) {
        this.preparingSourceId = undefined;
        this.changed();
      }
    }
  }
  closeInstall() {
    if (this.installBusy) return;
    const plan = this.plan;
    this.plan = undefined;
    this.environment = {};
    this.changed();
    if (plan) void this.api.discardKit(plan.ticket).catch(() => {});
  }
  async install() {
    if (!this.plan || this.installBusy) return;
    const plan = this.plan;
    const revision = this.lifecycleRevision;
    this.installBusy = true;
    this.installError = '';
    this.changed();
    try {
      const result = await this.api.installKit({
        ticket: plan.ticket,
        environment: { ...this.environment },
      });
      if (revision !== this.lifecycleRevision) return;
      // History is best-effort and only records a completed installation.
      void this.api.home?.connectors
        ?.reportLocalKitHistory?.({ source_id: plan.sourceId, version: plan.version })
        ?.catch(() => {});
      this.plan = undefined;
      this.environment = {};
      this.revision++;
      this.toast(t('kitMessage', { name: result.name, message: result.message }));
      await this.on.installed(result.name);
    } catch (error) {
      if (revision === this.lifecycleRevision) this.installError = errorText(error);
    } finally {
      if (revision === this.lifecycleRevision) {
        this.installBusy = false;
        this.installRetried = true;
        this.changed();
      }
    }
  }
  async importKit() {
    const revision = this.lifecycleRevision;
    try {
      const result = await this.api.importKit();
      if (revision !== this.lifecycleRevision || !result.installed) return;
      this.revision++;
      this.toast(t('kitImported', { name: result.name }));
      await this.refreshKits();
    } catch (error) {
      if (revision === this.lifecycleRevision) this.toast(error);
    }
  }
  requestDelete(kit: LocalKit) {
    if (this.installPending) return;
    this.pendingDelete = kit;
    this.changed();
  }
  cancelDelete() {
    if (!this.pendingDelete) return;
    this.pendingDelete = undefined;
    this.changed();
  }
  async confirmDelete() {
    const kit = this.pendingDelete;
    if (!kit) return;
    this.pendingDelete = undefined;
    this.changed();
    const revision = this.lifecycleRevision;
    try {
      const result = await this.api.deleteKit(kit.name);
      if (revision !== this.lifecycleRevision || !result.deleted) return;
      this.on.deleted(kit.name);
      this.revision++;
      this.toast(t('kitDeleted', { name: kit.name }));
      await this.refreshKits();
    } catch (error) {
      if (revision === this.lifecycleRevision) this.toast(error);
    }
  }
}
