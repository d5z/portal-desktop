import { t } from '../../locales/plugins';
import { localeRuntime } from '../../../shared/i18n';
import { clientErrorMessage, startupPluginNotice, type ClientError } from './issue';
import { LocalRemote } from './remote';
import { installInteractions, type SidebarTab } from './interactions';
import type { ChatSceneActivity } from '../../../shared/chat/activity';
import settingsPluginsURL from '@deepseek-ai/dsh-client-ui-settings-plugins/client?url';
import settingsURL from '@deepseek-ai/dsh-client-ui-settings/client?url';
import TimerService from '@deepseek-ai/cordis-plugin-timer';
import { observeDshAppearance } from './appearance';
import * as React from 'react';
import * as ReactDOM from 'react-dom';
import * as ReactDOMClient from 'react-dom/client';
import * as JSXRuntime from 'react/jsx-runtime';
import * as Cordis from '@deepseek-ai/cordis';
import * as SlotCore from '@deepseek-ai/dsh-client-ui-slots';
import type { SchemaNode } from '@deepseek-ai/dsh-client-ui-settings/client';
import type { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client';
import * as DshStore from '@deepseek-ai/dsh-client-store';
import rendererURL from '@deepseek-ai/dsh-client-ui-renderer/client?url';
import {
  DSH_SLOTS,
  type DshClientModule,
  type DshPluginState,
  type DshConfigView,
} from '../../../shared/plugins/dsh';
import { Store } from '../../shared/models/store';
import { installPresentationServices } from './services';

type Slot = {
  name: string;
  id?: string;
  key?: string;
  order?: number;
  label?: string;
  component: SlotCore.StoredEntry['component'];
  owner: string;
};
class MissingClientModule extends Error {
  constructor(readonly id: string) {
    super(t('unknownClientModule', { id }));
  }
}
type ClientPlugin = Cordis.Plugin.Function | Cordis.Plugin.Object;
type Module = {
  id: string;
  factory(require: (id: string) => unknown): ClientPlugin & { default?: ClientPlugin };
};
declare global {
  interface Window {
    __DSH_BOOT_READY__?: { promise: Promise<void>; resolve(): void };
    __ModuleLoader__?: { load(module: Module): void };
  }
}
declare module '@deepseek-ai/cordis' {
  interface Events {
    'connection/reset'(): void;
  }
}
export type Configuration = Omit<DshConfigView, 'schema'> & { schema: SchemaNode };
type RootProps = {
  renderSlot(name: string, owner: object, options?: SlotCore.RenderOpts): React.ReactNode;
};
export const DshSlotContext = React.createContext<RootProps | null>(null);
export const DshSurfaceContext = React.createContext<React.ReactNode>(null);
function TownSlotRoot(props: RootProps) {
  return (
    <DshSlotContext.Provider value={props}>
      {React.useContext(DshSurfaceContext)}
    </DshSlotContext.Provider>
  );
}
export function DshSlot({
  name,
  owner = {},
  options,
}: {
  name: string;
  owner?: object;
  options?: SlotCore.RenderOpts;
}) {
  const props = React.useContext(DshSlotContext);
  return props?.renderSlot(name, owner, options) ?? null;
}

// Electron subtracts no-drag rectangles even when pointer events pass through.
// Track only injected body mounts, including replacements created during replay.
const injectedMounts = new WeakSet<HTMLElement>();
const injectedIds = new Set<string>();
let mountObserver: MutationObserver | undefined;

function syncMountRegions() {
  mountObserver ??= new MutationObserver(syncMountRegions);
  mountObserver.disconnect();
  mountObserver.observe(document.body, { childList: true });
  for (const mount of document.body.children) {
    if (!(mount instanceof HTMLElement)) continue;
    if (!injectedMounts.has(mount) && !injectedIds.has(mount.id)) continue;
    const passive = getComputedStyle(mount).pointerEvents === 'none';
    const region = passive ? 'initial' : 'no-drag';
    if (mount.style.getPropertyValue('-webkit-app-region') !== region)
      mount.style.setProperty('-webkit-app-region', region);
    mount.toggleAttribute('data-dsh-pass-through', passive);
    mountObserver.observe(mount, { attributes: true, attributeFilter: ['class', 'style'] });
  }
}

/** Town owns the surface; the published standalone renderer owns DSH slot semantics. */
export class DshClientRuntime extends Store {
  state: DshPluginState = { plugins: [], clients: [], routes: [], injections: [] };
  errors: Record<string, ClientError> = {};
  panel?: Slot;
  configurationViews: Configuration[] = [];
  configuration?: Configuration;
  get locale() {
    return this.presentation?.locale ?? localeRuntime;
  }
  configForm(ns: string) {
    return this.ctx.get('configForms')!.get<Record<string, unknown>>(ns);
  }
  async refreshForms() {
    try {
      const result = await this.ctx.get('remote.settings')?.describe();
      this.configurationViews = result?.ok
        ? result.value.namespaces.map((view) => ({
            ...view,
            schema: this.ctx.get('settingsSchema')!.rehydrate(view.schema),
          }))
        : [];
      this.changed();
    } catch (error) {
      console.error(error);
    }
  }
  managerOpen = false;
  private libraryHost: HTMLDivElement | null = null;
  settingsHost: HTMLDivElement | null = null;
  get managerHost() {
    return this.settingsHost || this.libraryHost;
  }
  settingsNavigate?: () => void;
  closeSettings?: () => Promise<boolean>;
  settingsBusy = false;
  requestSettingsLeave?: (action: () => void) => void;
  managerNavigate?: () => void;
  managerPage: 'installed' | 'install' | 'commands' | 'help' = 'installed';
  managedPlugin?: string;
  setManagerHost = (host: HTMLDivElement | null) => {
    this.libraryHost = host;
    this.changed();
  };
  setSettingsHost = (host: HTMLDivElement | null) => {
    this.settingsHost = host;
    if (host) {
      this.changed();
      return;
    }
    // StrictMode reattaches the ref in the same commit. Only close on a real exit.
    queueMicrotask(() => {
      if (!this.settingsHost) this.closeManager();
    });
  };
  get settingsSlots() {
    const slots = this.slots.filter((slot) =>
      [
        'settings.section',
        'settings.plugins.tab',
        'settings.plugin.item',
        'plugins.bundle.config',
      ].includes(slot.name),
    );
    // Bundle configuration replaces the legacy namespace seat for the same package.
    return slots.filter(
      (slot) =>
        slot.name !== 'settings.plugin.item' ||
        !slots.some(
          (other) =>
            other.owner === slot.owner &&
            other.name === 'plugins.bundle.config' &&
            other.key === slot.key,
        ),
    );
  }
  openPlugin(id: string) {
    this.managedPlugin = id;
    this.managerPage = 'installed';
    this.configuration = undefined;
    this.panel = this.settingsSlots.find((slot) => slot.owner === id);
    if (!this.panel)
      this.configuration = this.configurationViews.find(
        (view) =>
          view.owner === id && view.autoGenerate && Object.keys(view.schema?.dict || {}).length,
      );
    this.managerOpen = true;
    (this.settingsNavigate || this.managerNavigate)?.();
    this.changed();
  }
  phase: 'loading' | 'ready' | 'error' = 'loading';
  lifecycleVersion = 0;
  private reloadOwners = new Set<string>();
  private cleanupFailures = new Set<string>();
  private injectionReloadRequired = false;
  get restartRequired() {
    return this.phase === 'error' || this.injectionReloadRequired || this.reloadOwners.size > 0;
  }
  needsReload(owner: string) {
    return this.reloadOwners.has(owner);
  }
  navigationHost: HTMLDivElement | null = null;
  setNavigationHost = (host: HTMLDivElement | null) => {
    if (host === this.navigationHost) return;
    this.navigationHost = host;
    this.changed();
  };
  get hasTools(): boolean {
    // Only explicit navigation contributions create entries; themes, startup
    // injections and settings sections alone leave the rail unchanged.
    return [
      'sidebar',
      'sidebar.panellist',
      'sidebar.footer',
      'sidebar.footer.action',
      'settings.launcher',
      'settings.trigger',
    ].some((name) =>
      this.registry?.entries(name).some((entry) => {
        const owner = this.ownerByModule.get(entry.registrant ?? '') || entry.registrant;
        return this.state.plugins.some((plugin) => plugin.id === owner && plugin.enabled);
      }),
    );
  }
  revealNavigation() {
    const entry = this.navigationHost?.querySelector<HTMLElement>(
      'button:not(:disabled), a[href], [tabindex="0"]',
    );
    entry?.scrollIntoView({ block: 'nearest' });
    entry?.focus({ preventScroll: true });
  }
  mainPanel: string | null = null;
  selectPanel(key: string | null) {
    this.ctx.get('layout')?.selectPanel(key);
  }
  toggleRightbarFullscreen() {
    this.ctx.get('layout')?.openRightbar(this.rightbar.track, !this.rightbar.fullscreen);
  }
  openRightbar() {
    this.activeSidebarTab = undefined;
    this.ctx.get('layout')!.openRightbar(true, false);
  }
  closeRightbar() {
    this.ctx.get('layout')?.closeRightbar();
  }
  rightbar = { open: false, track: true, fullscreen: false };
  openSidebarTab(kind: string) {
    this.ctx.get('sidebarRight')!.openTab(kind);
  }
  sidebarTabs: SidebarTab[] = [];
  activeSidebarTab?: string;
  private activity: Record<string, ChatSceneActivity> = {};
  private activityQueue: Promise<unknown> = Promise.resolve();
  shortcutConflicts: string[] = [];
  openSession?: (id: string) => Promise<void>;
  updateActivity(activity: Record<string, ChatSceneActivity>) {
    this.activity = activity;
    const remote = this.ctx.get('remote');
    if (!remote) return;
    this.activityQueue = this.activityQueue
      .then(async () => {
        const result = await remote.call('townActivity', 'update', [activity]);
        if (!result.ok) throw new Error(result.error.message);
      })
      .catch((error) => console.warn(error));
  }
  commandUi?: ReturnType<typeof installInteractions>;
  async executeCommand(text: string) {
    const result = await this.ctx.get('remote.commands')!.execute('', text, []);
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  }
  private navigation = new AbortController();
  private modules = new Map<string, Module>();
  private exports = new Map<string, unknown>();
  private ctx = new Cordis.Context();
  // The standalone renderer only declares built-in seats. Plugins register additional names at runtime.
  private registry?: Pick<SlotRegistry, 'renderSlot'> & Pick<SlotCore.SlotCore, 'entries'>;
  private starting?: Promise<void>;
  private ownerByModule = new Map<string, string>();
  private appliedPackages = new Map<string, string>();
  private injected = new Set<string>();
  private moduleKeys = new Map<string, string>();
  private fibers = new Map<
    string,
    {
      fiber: ReturnType<Cordis.Context['plugin']>;
      owner: string;
      key: string;
      dependencies: Set<string>;
    }
  >();
  private applying: Promise<void> = Promise.resolve();
  private appearanceActive = false;
  private presentation?: ReturnType<typeof installPresentationServices>;
  private packageKey(plugin: DshPluginState['plugins'][number]) {
    return JSON.stringify([plugin.version, plugin.source, plugin.installedAt]);
  }
  private clientKey(client: DshClientModule) {
    const owner = this.state.plugins.find((plugin) => plugin.id === client.owner)!;
    return JSON.stringify([client.owner, this.packageKey(owner), client.url]);
  }
  clientsReady(owner: string) {
    return (
      this.phase === 'ready' &&
      this.state.clients
        .filter((client) => client.owner === owner)
        .every((client) => {
          const live = this.fibers.get(client.id);
          return live?.key === this.clientKey(client) && live.fiber.state === 2;
        })
    );
  }
  private injectionKeys(rows: DshPluginState['injections']) {
    const counts = new Map<string, number>();
    return rows.map((row) => {
      const signature = JSON.stringify(row),
        occurrence = counts.get(signature) || 0;
      counts.set(signature, occurrence + 1);
      return signature + ':' + occurrence;
    });
  }
  /** Reconcile the host's desired clients against live fibers. Never gate an
   * unrelated plugin on a peer's pending document reload. */
  applyChanges() {
    const apply = async () => {
      await this.start();
      await this.refresh();
      if (this.phase === 'error') throw new Error(t('runtimeInitFailed'));
      await this.reconcile();
      await this.disableFailedPlugins();
    };
    const result = this.applying.then(apply);
    this.applying = result.catch(() => {});
    return result;
  }
  startupNotice?: string;
  private async disableFailedPlugins() {
    const api = window.beings?.dshPlugins;
    if (!api) return;
    // Removing a failed provider can expose another missing dependency.
    for (;;) {
      const failures = this.state.plugins
        .filter(
          (p) =>
            p.enabled && (p.status === 'blocked' || (p.status === 'active' && this.errors[p.id])),
        )
        .map(({ id, installedAt, error }) => {
          const failure = error || this.errors[id] || t('pluginFailedToStart');
          return {
            id,
            installedAt,
            error: clientErrorMessage(failure),
            missingClient: typeof failure === 'object' ? failure : undefined,
          };
        });
      if (!failures.length) return;
      await api.reportFailures(failures);
      await this.refresh();
      await this.reconcile();
    }
  }
  private async reconcile() {
    const desired = new Map(this.state.clients.map((client) => [client.id, client]));
    const nextInjections = new Set(this.injectionKeys(this.state.injections));
    this.injectionReloadRequired = [...this.injected].some((key) => !nextInjections.has(key));
    this.reloadOwners = new Set(this.cleanupFailures);
    if (this.injectionReloadRequired)
      for (const [id, key] of this.appliedPackages) {
        const next = this.state.plugins.find((plugin) => plugin.id === id && plugin.enabled);
        if (!next || this.packageKey(next) !== key) this.reloadOwners.add(id);
      }
    const removed = new Set(
      [...this.fibers]
        .filter(([id, live]) => {
          const next = desired.get(id);
          return (
            !next ||
            live.key !== this.clientKey(next) ||
            live.fiber.uid === null ||
            this.needsReload(live.owner)
          );
        })
        .map(([id]) => id),
    );
    // Factories can capture exports as well as declaring injected services.
    // Recreate consumers of a replaced/removed module, retaining other fibers.
    for (let changed = true; changed;) {
      changed = false;
      for (const [id, live] of this.fibers)
        if (!removed.has(id) && [...live.dependencies].some((dep) => removed.has(dep))) {
          removed.add(id);
          changed = true;
        }
    }
    const disposals: Promise<void>[] = [];
    for (const [id, live] of [...this.fibers].reverse())
      if (removed.has(id)) {
        this.fibers.delete(id);
        this.exports.delete(id);
        delete this.errors[live.owner];
        disposals.push(this.disposeClient(live));
      }
    await Promise.all(disposals);
    // Activation retries dependencies. Disabled packages carry their last failure in the host snapshot.
    for (const [owner, error] of Object.entries(this.errors)) {
      if (
        typeof error === 'object' ||
        (!this.cleanupFailures.has(owner) &&
          !this.state.plugins.some((p) => p.id === owner && p.enabled))
      )
        delete this.errors[owner];
    }
    if (!this.injectionReloadRequired)
      for (const id of this.appliedPackages.keys()) {
        if (!this.state.plugins.some((plugin) => plugin.id === id && plugin.enabled))
          this.appliedPackages.delete(id);
      }
    await this.activate(this.state);
    // Reset subscribers only after removed consumers have unsubscribed and
    // the replacement host and client services are ready.
    this.ctx.emit('connection/reset');
    await this.refreshForms();
    if (
      this.mainPanel &&
      !this.slots.some((slot) => slot.name === 'main' && slot.key === this.mainPanel)
    )
      this.selectPanel(null);
    if (
      this.rightbar.open &&
      !(this.activeSidebarTab
        ? this.sidebarTabs.some((tab) => tab.id === this.activeSidebarTab)
        : this.slots.some((slot) => slot.name === 'rightbar'))
    )
      this.closeRightbar();
    if (
      this.panel &&
      !this.slots.some(
        (slot) =>
          slot.owner === this.panel!.owner &&
          slot.name === this.panel!.name &&
          slot.id === this.panel!.id &&
          slot.key === this.panel!.key,
      )
    )
      this.panel = undefined;
    if (
      this.configuration &&
      !this.configurationViews.some((view) => view.ns === this.configuration?.ns)
    )
      this.configuration = undefined;
    this.lifecycleVersion++;
    this.changed();
  }
  private async disposeClient({
    fiber,
    owner,
  }: {
    fiber: ReturnType<Cordis.Context['plugin']>;
    owner: string;
  }) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        fiber.dispose(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(t('cleanupTimeout'))), 2000);
        }),
      ]);
    } catch (error) {
      this.cleanupFailures.add(owner);
      this.reloadOwners.add(owner);
      this.errors[owner] = String(error);
    } finally {
      clearTimeout(timer);
    }
  }
  get slots(): Slot[] {
    if (!this.registry) return [];
    return DSH_SLOTS.flatMap((name) =>
      this.registry!.entries(name).map((entry) => {
        const owner = this.ownerByModule.get(entry.registrant ?? '') || entry.registrant || 'Town';
        let label: string | undefined;
        try {
          label = SlotCore.resolveSlotLabel(entry.options.label);
        } catch (error) {
          this.errors[owner] ??= t('entryLabelFailed', { error: String(error) });
        }
        return { ...entry.options, label, name, component: entry.component, owner };
      }),
    ).filter(
      (slot) =>
        this.state.plugins.some(
          (plugin) => plugin.id === slot.owner && plugin.enabled && plugin.status === 'active',
        ) && !this.needsReload(slot.owner),
    );
  }
  renderRoot() {
    return this.registry?.renderSlot('root', {}) ?? null;
  }
  openSettingsSection(id: string) {
    const slot = this.slots.find((slot) => slot.name === 'settings.section' && slot.id === id);
    if (!slot) throw new Error(t('missingSettingsPage', { id }));
    this.configuration = undefined;
    this.managerPage = 'installed';
    this.managedPlugin = slot.owner;
    this.panel = slot;
    this.managerOpen = true;
    (this.settingsNavigate || this.managerNavigate)?.();
    this.changed();
  }
  openManager(page: DshClientRuntime['managerPage'] = 'installed') {
    this.managerOpen = true;
    this.managerPage = page;
    this.managedPlugin = undefined;
    this.panel = undefined;
    this.configuration = undefined;
    if (!this.managerHost) (this.settingsNavigate || this.managerNavigate)?.();
    void this.refreshForms();
    this.changed();
  }
  closeManager() {
    this.managerOpen = false;
    this.managedPlugin = undefined;
    this.managerPage = 'installed';
    this.panel = undefined;
    this.configuration = undefined;
    this.changed();
  }
  start() {
    return (this.starting ??= this.boot());
  }
  async refresh() {
    if (window.beings?.dshPlugins) this.state = await window.beings.dshPlugins.state();
    this.updateActivity(this.activity);
    this.changed();
  }
  private require = (id: string): unknown => {
    const libraries: Record<string, unknown> = {
      react: React,
      'react-dom': ReactDOM,
      'react-dom/client': ReactDOMClient,
      'react/jsx-runtime': JSXRuntime,
      '@deepseek-ai/cordis': Cordis,
      '@deepseek-ai/dsh-client-ui-slots': SlotCore,
      '@deepseek-ai/dsh-client-store': DshStore,
    };
    if (id in libraries) return libraries[id];
    if (this.exports.has(id)) return this.exports.get(id);
    throw new MissingClientModule(id);
  };
  private async boot() {
    const ready = (window.__DSH_BOOT_READY__ ??= (() => {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    })());
    try {
      await this.refresh();
      window.__ModuleLoader__ = {
        load: (module: Module) => {
          if (
            !module ||
            typeof module.id !== 'string' ||
            typeof module.factory !== 'function' ||
            this.modules.has(module.id)
          )
            throw new Error(t('invalidClientModule'));
          this.modules.set(module.id, module);
        },
      };
      await this.script(rendererURL);
      const renderer = this.modules
        .get('@deepseek-ai/dsh-client-ui-renderer')!
        .factory(this.require);
      const rendererFiber = this.ctx.plugin(renderer);
      await rendererFiber.await();
      const registry = this.ctx.get('slots')!;
      new TimerService(this.ctx);
      const absentSession = DshStore.createSnapshotStore({
        key: undefined,
        hooks: {},
        keyedHooks: {},
        props: {},
      });
      registry.installScope('session', {
        current: absentSession,
        bindingSource: (target: unknown) => {
          if (target !== undefined) throw new Error(t('sessionUnavailable'));
          return absentSession;
        },
        renderArea: (_, props) => props.empty?.() ?? null,
      });
      const presentation = (this.presentation = installPresentationServices(this.ctx));
      registry.installLocale(presentation.locale);
      this.exports.set('@deepseek-ai/dsh-client-ui-renderer', renderer);
      this.exports.set('@deepseek-ai/dsh-client-ui-theme', presentation.theme);
      this.exports.set('@deepseek-ai/dsh-client-locale', presentation.locale);
      this.exports.set('@deepseek-ai/dsh-client-ui-slots', SlotCore);
      this.exports.set('@deepseek-ai/dsh-client-store', DshStore);
      // Settings use Town's authenticated local transport and the published form runtime.
      new LocalRemote(this.ctx);
      await this.script(settingsURL);
      const settings = this.modules
        .get('@deepseek-ai/dsh-client-ui-settings')!
        .factory(this.require);
      await this.ctx.plugin(settings).await();
      this.exports.set('@deepseek-ai/dsh-client-ui-settings', settings);
      const rootChildren = Object.fromEntries(
        DSH_SLOTS.map((name) => [
          name,
          {
            kind: [
              'main',
              'sidebar.right.pane.tab',
              'plugins.bundle.config',
              'settings.plugin.item',
            ].includes(name)
              ? 'keyed'
              : [
                    'sidebar',
                    'rightbar',
                    'settings.trigger',
                    'settings.header',
                    'settings.close',
                    'settings.launcher',
                  ].includes(name)
                ? 'single'
                : 'list',
            scope: 'root',
          },
        ]),
      );
      registry.register({ name: 'root', children: rootChildren }, TownSlotRoot);
      this.ctx.on('slots/changed', () => {
        this.changed();
      });
      registry.onEntryError((name, entry, error) => {
        this.errors[this.ownerByModule.get(entry.registrant ?? '') || entry.registrant || name] =
          String(error);
        this.changed();
      });
      const layoutStore = DshStore.createSnapshotStore({ activePanelId: null as string | null });
      registry.provideRoot({ hooks: { panelInfo: layoutStore } });
      // Publish only after root and its context are renderable.
      this.registry = registry;
      const layout = {
        panelInfo: layoutStore,
        selectPanel: (key: string | null) => {
          if (
            key &&
            key !== 'conversation' &&
            !this.registry!.entries('main').some((s) => s.options.key === key)
          )
            throw new Error(t('unknownMainPanel', { key }));
          this.navigation.abort();
          this.mainPanel = key === 'conversation' ? null : key;
          layoutStore.set({ activePanelId: this.mainPanel });
          this.changed();
        },
        beginNavigation: () => {
          this.navigation.abort();
          this.navigation = new AbortController();
          return this.navigation.signal;
        },
        // Town keeps a compact navigation rail visible at all times.
        toggleSidebar: () => this.revealNavigation(),
        openRightbar: (track: boolean, fullscreen: boolean) => {
          this.rightbar = { open: true, track, fullscreen };
          document.body.classList.toggle('dsh-rightbar-track', track && !fullscreen);
          this.changed();
        },
        closeRightbar: () => {
          this.rightbar = { ...this.rightbar, open: false };
          document.body.classList.remove('dsh-rightbar-track');
          this.changed();
        },
      };
      this.ctx.provide('layout', layout);
      this.exports.set('@deepseek-ai/dsh-client-ui-layout', layout);
      this.commandUi = installInteractions(this.ctx, this);
      this.ctx.provide('uiWorkspace', {
        openSession: (id: string) => {
          if (!this.openSession) throw new Error(t('townSessionDisconnected'));
          return this.openSession(id);
        },
      });
      this.ctx.provide('uiSettings', { openSection: (id: string) => this.openSettingsSection(id) });
      const connection = {
        isLoopback: true,
        fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init),
      };
      this.ctx.provide('connection', connection);
      this.exports.set('@deepseek-ai/dsh-client-connection', connection);
      this.exports.set('@deepseek-ai/dsh-client-runtime', renderer);
      await this.script(settingsPluginsURL);
      this.exports.set(
        '@deepseek-ai/dsh-client-ui-settings-plugins',
        this.modules.get('@deepseek-ai/dsh-client-ui-settings-plugins')!.factory(this.require),
      );
      await this.activate(this.state, ready);
      this.startupNotice = startupPluginNotice(this.state.plugins, this.errors);
      await this.disableFailedPlugins();
      this.phase = 'ready';
      this.changed();
    } catch (error) {
      this.phase = 'error';
      this.state.error = String(error);
      this.changed();
    } finally {
      ready.resolve();
    }
  }
  private async activate(state: DshPluginState, ready?: { resolve: () => void }) {
    if ((state.clients.length || state.injections.length) && !this.appearanceActive) {
      this.appearanceActive = true;
      document.body.dataset.townDsh = '';
      observeDshAppearance();
      // A persisted plugin theme may not be registered until its module loads.
      // Publish the current fallback without validating/changing that preference.
      this.presentation?.refreshAppearance();
    }
    for (const plugin of state.plugins)
      if (plugin.enabled && !this.needsReload(plugin.id))
        this.appliedPackages.set(plugin.id, this.packageKey(plugin));
    if (
      state.clients.some((c) => c.inject.includes('@deepseek-ai/dsh-client-ui-primitives')) &&
      !this.exports.has('@deepseek-ai/dsh-client-ui-primitives')
    )
      this.exports.set(
        '@deepseek-ai/dsh-client-ui-primitives',
        await import('@deepseek-ai/dsh-client-ui-primitives'),
      );
    const injectionKeys = this.injectionKeys(state.injections);
    if (!this.injectionReloadRequired)
      for (const [index, row] of state.injections.entries()) {
        const key = injectionKeys[index];
        if (this.injected.has(key)) continue;
        try {
          await this.inject(row);
          this.injected.add(key);
        } catch (error) {
          this.errors[row.owner ?? 'index-inject'] = String(error);
        }
      }
    ready?.resolve();
    const clients = state.clients.filter((client) => !this.needsReload(client.owner));
    await Promise.all(
      clients.map(async (client) => {
        try {
          const key = this.clientKey(client);
          if (this.moduleKeys.get(client.id) !== key) {
            this.modules.delete(client.id);
            this.exports.delete(client.id);
          }
          if (!this.modules.has(client.id)) {
            await this.script(client.url);
            this.moduleKeys.set(client.id, key);
          }
        } catch (error) {
          this.errors[client.owner] = String(error);
        }
      }),
    );
    const pending = clients
      .filter((client) => !this.fibers.has(client.id))
      .sort((a, b) => Number(!!b.immediately) - Number(!!a.immediately));
    while (pending.length) {
      const index = pending.findIndex((client) =>
        client.inject.every((id) => this.exports.has(id)),
      );
      if (index < 0) {
        for (const client of pending)
          this.errors[client.owner] = {
            kind: 'module',
            ids: client.inject.filter((id) => !this.exports.has(id)),
          };
        break;
      }
      const [client] = pending.splice(index, 1);
      try {
        const module = this.modules.get(client.id);
        if (!module) throw new Error(t('unregisteredModule', { id: client.id }));
        const dependencies = new Set(client.inject);
        const exports = module.factory((id) => {
          dependencies.add(id);
          return this.require(id);
        });
        const plugin: ClientPlugin = exports.default ?? exports;
        const { inject } = plugin;
        this.ownerByModule.set(client.id, client.owner);
        const configured =
          typeof plugin === 'function'
            ? { name: client.id, apply: plugin, inject }
            : { ...plugin, name: client.id };
        const fiber = this.ctx.plugin(configured);
        this.fibers.set(client.id, {
          fiber,
          owner: client.owner,
          key: this.clientKey(client),
          dependencies,
        });
        this.exports.set(client.id, exports);
      } catch (error) {
        if (error instanceof MissingClientModule)
          this.errors[client.owner] = { kind: 'module', ids: [error.id] };
        else this.errors[client.owner] = error instanceof Error ? error.message : String(error);
      }
    }
    const fibers = [...this.fibers.values()].filter(({ fiber }) => fiber.uid !== null);
    const deadline = Date.now() + 15000;
    for (let pass = 0; pass <= fibers.length; pass++) {
      const before = fibers.map((f) => f.fiber.state).join(',');
      await Promise.allSettled(
        fibers.map(async ({ fiber, owner }) => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              fiber.await(),
              new Promise<never>((_, reject) => {
                timer = setTimeout(
                  () => reject(new Error(t('startupTimeout'))),
                  Math.max(0, deadline - Date.now()),
                );
              }),
            ]);
          } catch (error) {
            this.errors[owner] = String(error);
            // Cleanup may itself wait for a third-party promise; never await it
            // on Town's startup path. Cordis prevents new effects after disposal.
            void this.disposeClient({ fiber, owner });
          } finally {
            clearTimeout(timer);
          }
        }),
      );
      if (Date.now() >= deadline) break;
      if (before === fibers.map((f) => f.fiber.state).join(',')) break;
    }
    for (const { fiber, owner } of fibers) {
      if (fiber.state !== 2 && !this.errors[owner]) {
        const missing =
          fiber.state === 0 ? Object.keys(fiber.inject).filter((key) => !fiber.ctx.get(key)) : [];
        if (missing.length) this.errors[owner] = { kind: 'service', ids: missing };
        else this.errors[owner] = t('clientPluginFailedToStart');
      }
    }
    this.changed();
  }
  private script(src: string, type?: string) {
    return new Promise<void>((resolve, reject) => {
      const element = document.createElement('script');
      element.src = src;
      if (type) element.type = type;
      const timer = setTimeout(() => {
        element.remove();
        reject(new Error(t('scriptTimeout', { src })));
      }, 15000);
      element.onload = () => {
        clearTimeout(timer);
        resolve();
      };
      element.onerror = () => {
        clearTimeout(timer);
        element.remove();
        reject(new Error(t('scriptFailed', { src })));
      };
      document.head.append(element);
    });
  }
  private async inject(row: DshPluginState['injections'][number]) {
    if (row.kind === 'script-src' && row.src) {
      await this.script(row.src, row.type);
      return;
    }
    if (row.kind === 'html' && row.html) {
      const template = document.createElement('template');
      template.innerHTML = row.html;
      for (const script of template.content.querySelectorAll('script'))
        if (
          !script.type ||
          ['module', 'text/javascript', 'application/javascript'].includes(script.type)
        )
          script.remove();
      const nodes = [...template.content.childNodes];
      const macBody = row.placement !== 'head' && window.beings?.platform === 'darwin';
      if (row.placement !== 'head') {
        // Electron's native drag hit testing ignores DOM z-index. Injected UI
        // must exclude the underlying Town titlebar from its interactive area.
        const selectors: string[] = [];
        for (const element of template.content.children) {
          if (
            !(element instanceof HTMLElement) ||
            ['LINK', 'STYLE', 'META'].includes(element.tagName)
          )
            continue;
          if (macBody) {
            injectedMounts.add(element);
            if (element.id) injectedIds.add(element.id);
            continue;
          }
          element.style.setProperty('-webkit-app-region', 'no-drag');
          if (element.id) selectors.push(`body > #${CSS.escape(element.id)}`);
        }
        if (selectors.length) {
          const style = document.createElement('style');
          style.textContent = `:where(${selectors.join(',')}) { -webkit-app-region: no-drag; }`;
          nodes.push(style);
          document.head.append(style);
        }
      }
      const styles = [
        ...template.content.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'),
      ].map(
        (link) =>
          new Promise<void>((resolve, reject) => {
            const timer = setTimeout(
              () => reject(new Error(t('stylesheetTimeout', { href: link.href }))),
              15000,
            );
            link.onload = () => {
              clearTimeout(timer);
              resolve();
            };
            link.onerror = () => {
              clearTimeout(timer);
              reject(new Error(t('stylesheetFailed', { href: link.href })));
            };
          }),
      );
      (row.placement === 'head' ? document.head : document.body).append(template.content);
      try {
        if (macBody) syncMountRegions();
        await Promise.all(styles);
        if (mountObserver && styles.length) syncMountRegions();
      } catch (error) {
        for (const node of nodes) node.remove();
        throw error;
      }
      return;
    }
    throw new Error(t('unsupportedInjection', { kind: row.kind }));
  }
}
export const dshRuntime = new DshClientRuntime();
