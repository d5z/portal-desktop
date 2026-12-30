import { t } from '../locales/kits';
import { Store, errorText } from './store';
import type { HomeAPI } from '../../../shared/home/api';
import type {
  ToolLibraryAPI,
  LocalApp,
  LocalKit,
  KitLibrary,
  KitInstallPlan,
} from '../../../shared/host/tools';

/** Own the local catalog, install ticket and credentials across Town and Connectors. */
export class ToolLibrary extends Store {
  private installedRequest = 0;
  private lifecycleRevision = 0;
  apps: LocalApp[] = [];
  appsError = '';
  private appsRequest = 0;
  library: KitLibrary | null = null;
  loading = false;
  error = '';
  plan?: KitInstallPlan & { sourceId: string };
  pendingDelete?: LocalKit;
  catalogRevision = 0;
  preparingSourceId?: string;
  installBusy = false;
  installError = '';
  installRetried = false;
  environment: Record<string, string> = {};

  constructor(
    private api: ToolLibraryAPI & { home?: HomeAPI },
    private toast: (error: unknown) => void,
    private on?: { installed(name: string): Promise<void>; deleted(name: string): void },
  ) {
    super();
  }
  cancelRefresh() {
    ++this.installedRequest;
    this.loading = false;
  }
  reset() {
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
    this.changed();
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
      this.catalogRevision++;
      this.toast(t('kitMessage', { name: result.name, message: result.message }));
      await this.on?.installed(result.name);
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
      this.catalogRevision++;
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
      this.on?.deleted(kit.name);
      this.catalogRevision++;
      this.toast(t('kitDeleted', { name: kit.name }));
      await this.refreshKits();
    } catch (error) {
      if (revision === this.lifecycleRevision) this.toast(error);
    }
  }
}
