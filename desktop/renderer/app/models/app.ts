import type { ChatConnectorReauthorization } from '../../../shared/chat-connectors';
import type { ConnectorContext } from '../../../shared/connector-resources';
import type { HomeConnectorCatalogItem, HomeConnectorDetail, HomeAction, HomeState } from '../../../shared/home';
import { WorkModel } from '../../work/models/work';
import { BeingModel } from '../../chat/models/being-model';
import { beingModelRequest } from '../../subagent/services/being-model-network';
import { portalStatus } from '../../portal/status';
import type {
  DesktopAPI,
  Snapshot,
  PortalState,
  SaveSettings,
  ClientStartup,
  NotificationPreferences,
  NotificationSettings,
  UpdateState,
} from "../../../shared/types";
import type { ChatSceneActivity } from "../../../shared/chat-activity";
import { Store, errorText } from "../../shared/models/store";
import { ChatSceneStatuses } from '../../shared/models/chat-scene-statuses';
import { renderedColorScheme, selectColorScheme, type ColorScheme } from '../../shared/color-scheme';
import { activeDesktopTheme, type DesktopTheme, type ThemeChange, type ThemePreferences, type ThemeState, type ThemeVariant } from '../../../shared/desktop-theme';
import { PluginsModel } from '../../plugins/model';
import { hostPluginContext } from '../../plugins/context';
import { WorkspaceModel } from "./workspace";
import { TownModel } from "../../town/models/town";
import type { HistoryScope } from "../../chat/models/scenes";
import { CHAT_HISTORY_LIMIT_KEY, DEFAULT_CHAT_HISTORY_LIMIT, chatHistoryLimit, validChatHistoryLimit } from '../../../shared/chat-history';
import { LocalHistoryReader } from './local-history';
import { isWorkProjectId, workItemId, workLocation } from '../../../shared/work/location';
import type { PluginWorkLocation } from '../../../../plugins/sdk';

type SettingsRoute = "" | "connection" | "town" | "model" | "portal" | "diagnostics" | "plugins" | "apps" | "work-agents";

export type ChatReauthorizationTarget = {
  action: ChatConnectorReauthorization;
  context: ConnectorContext;
  detail: HomeConnectorDetail;
  key: string;
};
export type ChatReauthorizationIntent = Pick<ChatReauthorizationTarget, 'action' | 'context'> & { id: string };

export class AppModel extends Store {
  permissionSettingsOpen = false;
  permissionAnchor?: { left: number; top: number; bottom: number };
  openPermissionSettings = (anchor?: { left: number; top: number; bottom: number }) => { this.permissionAnchor = anchor; this.permissionSettingsOpen = true; this.changed(); };
  closePermissionSettings = () => { this.permissionSettingsOpen = false; this.changed(); };
  snapshot?: Snapshot;
  homeState?: HomeState;
  homeBusy?: HomeAction;
  refreshHome = () => { void this.api.home?.refresh().then(state => this.updateHome(state)).catch(this.toastError); };
  private get homeChatScope() {
    const state = this.homeState;
    if (state?.desktopAccess !== 'home' || !state.chatBeingId || !state.accountId) return '';
    return `home:${encodeURIComponent(state.accountId)}:${encodeURIComponent(state.chatBeingId)}`;
  }
  get homeOnly() { return this.homeState?.desktopAccess === 'locked' || this.homeState?.desktopAccess === 'home'; }
  // Home chat can be connected while the account has no direct Being credential.
  get hasToken() { return !this.homeOnly && this.snapshot?.settings.hasToken === true; }
  get beingConnected() { return this.hasToken || !!this.homeChatScope; }
  chatBeingName?: string;
  get beingDisplayName() {
    const homeName = this.homeState?.beingName?.trim();
    const profile = homeName === 'My Being' ? '' : homeName;
    if (this.homeOnly) return profile || this.homeState?.chatBeingId || 'Being';
    const id = this.snapshot?.settings.being.trim();
    const name = this.chatBeingName?.trim();
    return (name !== id && name) || this.town.displayName?.trim() || profile || id || 'Being';
  }
  private updateHome(state: HomeState) {
    if (this.homeState?.revision !== undefined && state.revision !== undefined && state.revision <= this.homeState.revision) return;
    if (this.homeState?.sessionVersion !== undefined && state.sessionVersion !== undefined &&
        state.sessionVersion < this.homeState.sessionVersion) return;
    const identityChanged = state.accountId !== this.homeState?.accountId || state.desktopAccess !== this.homeState?.desktopAccess ||
      state.sessionVersion !== this.homeState?.sessionVersion;
    this.homeState = state;
    if (identityChanged) {
      this.chatConnectorTarget = undefined;
      this.chatReauthorizationIntents.clear();
    }
    if (identityChanged && this.snapshot) {
      this.closePlace();
      this.beingInfoOpen = false;
      this.closeClientSettings();
      this.applySnapshot(this.snapshot, true);
      void this.api.snapshot().then(snapshot => {
        if (this.homeState?.accountId === state.accountId && this.homeState?.sessionVersion === state.sessionVersion &&
            this.homeState?.desktopAccess === state.desktopAccess) this.applySnapshot(snapshot);
      }).catch(this.toastError);
    } else this.changed();
  }
  async homeAction(action: HomeAction) {
    const home = this.api.home;
    if (!home || (this.homeBusy && action !== 'cancel-login')) return;
    if (action !== 'cancel-login') this.homeBusy = action;
    this.changed();
    try { this.updateHome(await home.action(action)); }
    catch (error) { this.toastError(error); }
    finally { if (action !== 'cancel-login') this.homeBusy = undefined; this.changed(); }
  }

  private beingModelScope = { key: '', state: new BeingModel() };
  get beingModel() {
    const { endpoint, being } = this.snapshot?.settings ?? {};
    const key = this.hasToken ? JSON.stringify([endpoint, being]) : '';
    if (key !== this.beingModelScope.key) this.beingModelScope = { key, state: new BeingModel() };
    return this.beingModelScope.state;
  }
  refreshBeingModel = () => {
    const settings = this.snapshot?.settings;
    if (settings && this.hasToken) {
      void this.beingModel.refresh((path, init) => beingModelRequest(settings.endpoint, path, init));
    }
  };

  theme: "light" | "dark" = "light";
  themePreferences: ThemePreferences = { mode: 'light', themes: {} };
  themeSaving = false;
  private readonly themeDrafts = new Map<ThemeVariant, DesktopTheme>();
  private readonly pendingThemeEdits = new Map<ThemeVariant, DesktopTheme>();
  private themeWrites?: Promise<void>;
  startup: "loading" | "ready" | "error" = "loading";
  view = "chat";
  readonly work = new WorkModel();
  workLocation: PluginWorkLocation = { page: 'goals' };
  openWork = (taskId?: string, alongsideChat = false, resultId?: string) => {
    if ((taskId || resultId) && this.view === 'work' && this.work.deferTaskViewNavigation(() => this.openWork(taskId, alongsideChat, resultId))) return;
    if (alongsideChat) this.chatSplitOpen = true;
    else if (this.view !== 'work') this.chatSplitOpen = this.work.chatSplitPreference ?? true;
    if (taskId || resultId || (alongsideChat && this.view !== 'work')) {
      this.workLocation = workLocation(taskId, resultId, alongsideChat);
      if (!this.plugins.workProvider) this.restoreWorkLocation();
    }
    this.closeSubagentTasks();
    this.navigate("work");
  };
  focusWork = (location: PluginWorkLocation) => {
    if (this.view !== 'work' || !this.plugins.workProvider) return;
    const current = this.workLocation;
    if (location.page === current.page && location.id === current.id && location.taskId === current.taskId) return;
    this.workLocation = location;
    this.changed();
  };
  restoreWorkLocation = () => {
    this.work.configure(this.snapshot?.settings.endpoint || "");
    const { page, id, taskId } = this.workLocation;
    if (this.work.taskViewDraft && page === 'goals' && !id) {
      if (this.view === 'work') void this.work.refresh();
      return;
    }
    if (page === 'goals') this.work.openGoals(id);
    else if (page === 'imports') void this.work.openImports();
    else if (page === 'results' && taskId) {
      if (id && workItemId.test(taskId)) this.work.openDelivery(taskId, id);
      else this.work.select(taskId, id);
    }
    else if (page === 'results' && id && isWorkProjectId(id)) this.work.openProjectPanel('results', id);
    else if (id && (page === 'items' || page === 'sessions')) {
      this.work.projectId = ''; this.work.filter = 'all'; this.work.query = '';
      if (isWorkProjectId(id)) this.work.openProject(id);
      else this.work.select(id);
    } else {
      this.work.projectId = ''; this.work.filter = 'all'; this.work.query = '';
      this.work.openPanel(page);
    }
    if (this.view === 'work' && page !== 'imports') void this.work.refresh();
  };
  openUIExamples = () => {
    this.chatSplitOpen = true;
    this.navigate('ui-examples');
  };
  returnFromUIExamples = (text?: string) => {
    this.closePlace();
    this.post({ type: 'beings:ui-examples-return', text, revision: new URL(this.chatSource || 'https://invalid').searchParams.get('revision') });
  };
  chatSplitOpen = true;
  private dismissSidePanel?: () => void;
  get chatSplitVisible() { return this.chatSplitOpen && !this.dismissSidePanel; }
  occupySidePanel = (dismiss: () => void) => {
    this.dismissSidePanel = dismiss;
    this.changed();
    return () => {
      if (this.dismissSidePanel !== dismiss) return;
      this.dismissSidePanel = undefined;
      this.changed();
    };
  };
  toggleChatSplit = () => {
    this.chatSplitOpen = !this.chatSplitVisible;
    this.dismissSidePanel?.();
    this.changed();
  };
  beingInfoOpen = false;
  toggleBeingInfo = () => {
    this.beingInfoOpen = !this.beingInfoOpen;
    this.changed();
  };

  returnToMainChat = async () => {
    this.navigate("chat");
    const main = this.snapshot?.chatSessions?.[0];
    if (main && (main.scene_id !== this.snapshot?.chatScene?.scene_id || this.chatHistoryScope !== "all"))
      await this.run(() => this.changeChatSession("select", main.scene_id));
  };

  chatSource = "";
  localHistory = new LocalHistoryReader(() => this.chatSource, data => this.post(data));
  chatLoading = false;
  chatHistoryScope: HistoryScope = "all";
  chatHistoryScopeKnown = false;
  chatShowSbsMessages = false;
  chatSbsOrigin?: string;
  chatSbsPhase?: string;
  chatSbsSceneId?: string;
  chatSceneStatuses = new ChatSceneStatuses();
  chatSceneActivity: Record<string, ChatSceneActivity> = {};
  private readSceneReplies = new Set<string>();
  setChatSceneActivity(activity: Record<string, ChatSceneActivity>) {
    this.chatSceneStatuses.observe(activity);
    const endpoint = this.snapshot?.settings.endpoint;
    if (endpoint) void this.api.notifySceneActivity?.(endpoint, activity).catch(() => {});
    for (const id of this.readSceneReplies) if (activity[id] !== "done") this.readSceneReplies.delete(id);
    const current = this.snapshot?.chatScene?.scene_id;
    if (this.view === "chat" && current && activity[current] === "done") this.readSceneReplies.add(current);
    this.chatSceneActivity = Object.fromEntries(Object.entries(activity).filter(([id, status]) =>
      status !== "done" || !this.readSceneReplies.has(id)));
    this.changed();
  }
  restoreChatSceneActivity(activity: Record<string, ChatSceneActivity>) {
    this.chatSceneStatuses.recover(activity);
    this.changed();
  }
  connection = "";
  sbsEnabled = true;
  sbsKnown = false;
  toastMessage = "";
  toastCopied = false;
  toastTone?: 'error';
  settingsOpen = false;
  subagentSettingsOpen = false;
  subagentTaskIds: string[] = [];
  subagentSelectedTaskId?: string;
  openSubagentTasks(taskIds: string[], selectedId?: string) { this.subagentTaskIds = taskIds; this.subagentSelectedTaskId = selectedId; this.changed(); }
  closeSubagentTasks = () => { this.subagentTaskIds = []; this.changed(); };
  subagentFromConnection = false;
  modelSettingsTarget: "Heart" | "subagent" = "Heart";
  openSubagentSettings(fromConnection = false) {
    this.modelSettingsTarget = "subagent";
    this.subagentFromConnection = fromConnection;
    if (fromConnection) this.settingsOpen = true;
    else { this.beginSettingsRoute("model"); this.post({ type: "beings:chat-action", action: "close" }); }
    this.subagentSettingsOpen = true;
    this.changed();
  }
  closeSubagentSettings = () => {
    this.subagentSettingsOpen = false;
    if (!this.subagentFromConnection) this.dismissSettingsRoute();
    if (this.subagentFromConnection) this.settingsOpen = true;
    this.changed();
  };
  async enableSubagent() {
    if (!this.snapshot) throw new Error('请先连接 Being。');
    const config = await this.api.subagentConfig();
    if (!config.provider?.trim() || !config.model?.trim()) throw new Error('请先配置 subagent 模型。');
    const next = await this.api.save({ ...this.snapshot.settings, subagentEnabled: true });
    const persisted = await this.api.subagentConfig();
    if (persisted.enabled === false) throw new Error('subagent 未能启动，请重试。');
    this.applySnapshot(next, true);
  }
  clientSettingsOpen = false;
  leaveClientSettingsForShortcut?: (action: () => void) => void;
  settingsRoute: SettingsRoute = "";
  connectionSettingsSection: 'portal' | 'subagent' = 'portal';
  settingsForwardRoute: SettingsRoute = "";
  diagnosticsOpen = false;
  searchOpen = false;
  search = "";
  searchEntries: import("../../chat/history/conversation-search").SearchEntry[] = [];
  searchLoading = false;
  searchError = "";
  readingSize = 16;
  chatTopInset = 0;
  showReasoning = false;
  sceneCreationEnabled = false;
  get canCreateChatScene(): boolean {
    return this.sceneCreationEnabled && Boolean(this.hasToken && this.snapshot?.chatSessions?.length);
  }
  chatHistoryLimit = DEFAULT_CHAT_HISTORY_LIMIT;
  update?: UpdateState;
  updateChecking = false;
  private updateRevision = 0;
  async checkClientUpdates() {
    if (this.updateChecking || this.update?.phase === "checking" || this.update?.activity) return;
    this.updateChecking = true;
    ++this.updateRevision;
    this.changed();
    try {
      const state = await this.api.checkUpdates();
      if (!this.update?.activity) this.update = state;
      if (state.phase !== "available") this.toast(state.message);
    } catch (error) {
      // An IPC rejection may arrive after the main process broadcast checking.
      // Release that UI state so a second click can retry without reloading.
      if (this.update?.phase === "checking" && !this.update.activity) {
        this.update = { ...this.update, phase: "unavailable", latestVersion: undefined,
          message: "更新检查未完成，请再次点击检查更新。" };
      }
      this.toast(error);
    } finally {
      this.updateChecking = false;
      this.changed();
    }
  }
  async downloadClientUpdate() {
    if (this.update?.phase !== "available" || !this.update.latestVersion || this.update.activity) return;
    const activity: NonNullable<UpdateState["activity"]> = { phase: "metadata", version: this.update.latestVersion };
    this.update = { ...this.update, activity };
    this.changed();
    try {
      await this.api.downloadUpdate();
    } catch (error) {
      this.toast(error);
    } finally {
      // Main-process progress replaces this immediate pending state.
      if (this.update?.activity === activity) {
        this.update = { ...this.update, activity: undefined };
        this.changed();
      }
    }
  }
  portalAction: "start" | "stop" | "restart" | "force" | null = null;
  portalError = "";
  logsLoading = false;
  collectingLogs = false;
  async collectLogs() {
    if (this.collectingLogs) return;
    this.collectingLogs = true; this.changed();
    try {
      await this.api.collectLogs();
      this.toast('日志已打包，已在下载文件夹中显示。');
    } catch (error) { this.toast(error); }
    finally { this.collectingLogs = false; this.changed(); }
  }
  private logsRequest = "";
  clientStartup?: ClientStartup;
  notificationSettings?: NotificationSettings;
  notificationsBusy = false;
  notificationsError = "";
  startupBusy = false;
  clientError = "";
  form?: SaveSettings;
  connectionFormRevision = 0;
  private formBaseline?: SaveSettings;
  private formIdentity = "";
  private connectionIdentity() {
    const settings = this.snapshot?.settings;
    return JSON.stringify([settings?.endpoint, settings?.being, settings?.hasToken]);
  }
  get hasConnectionDraft() {
    return Boolean(this.form && this.formBaseline && this.formIdentity === this.connectionIdentity()
      && JSON.stringify(this.form) !== JSON.stringify(this.formBaseline));
  }
  discardConnectionDraft() {
    this.formBaseline = undefined;
    this.showSettings();
  }
  saving = false;
  formError = "";
  portalNameHelp = "";
  private nameEdited = false;
  private permissionModeEdited = false;
  private defaultsRevision = 0;
  private initializeRevision = 0;
  private toastTimer?: ReturnType<typeof setTimeout>;
  post: (data: unknown) => void = () => {};
  defineThemeWithBeing() {
    if (!this.chatSource || this.chatLoading) return;
    const source = this.chatSource;
    this.navigate('chat');
    requestAnimationFrame(() => {
      if (source === this.chatSource)
        this.post({ type: 'beings:define-theme', revision: new URL(source).searchParams.get('revision') });
    });
  }
  async draftWorkMessage(text: string, originSceneId?: string) {
    const source = this.chatSource;
    const currentSceneId = this.snapshot?.chatScene?.scene_id;
    const sceneId = originSceneId || currentSceneId || this.snapshot?.chatSessions?.[0]?.scene_id;
    if (!sceneId || !source || this.chatLoading) throw new Error('Being 对话正在连接，请稍后再试。');
    if (sceneId !== currentSceneId) await this.changeChatSession('select', sceneId);
    if (source !== this.chatSource || sceneId !== this.snapshot?.chatScene?.scene_id)
      throw new Error('Being 对话已切换，请重新加入草稿。');
    this.navigate('chat');
    this.workspace.compose({ text, sceneId, append: true });
  }
  readonly workspace = new WorkspaceModel(
    (view) => this.navigate(view),
    (error) => this.toast(error),
    (data) => this.post(data),
    () => Boolean(this.chatSource),
  );
  readonly town: TownModel;
  readonly plugins: PluginsModel;
  constructor(readonly api: DesktopAPI) {
    super();
    this.plugins = new PluginsModel(api?.plugins, this.navigate, {
      notice: text => this.toast(text), post: message => this.post(message),
      scene: () => this.snapshot?.chatScene?.scene_id || '', ready: () => Boolean(this.chatSource && !this.chatLoading),
      openWorkSource: (sceneId, seq) => this.changeChatSession('select', sceneId, seq),
      showChat: () => { if (this.view !== 'chat') { this.chatSplitOpen = true; this.changed(); } },
    });
    this.town = new TownModel(
      api,
      this.toast,
      this.navigate,
      this.workspace.scenes,
      () => {
        this.navigate("chat");
        this.workspace.toggle(true);
      },
      (data) => this.post(data),
      () => this.changed(),
      () => Boolean(this.chatSource && !this.chatLoading),
      () => { if (this.settingsRoute !== "town") this.beginSettingsRoute("town"); },
    );
    this.town.plugins = this.plugins;
  }
  start() {
    void this.plugins.refresh();
    let active = true;
    const updateRevision = this.updateRevision;
    const cleanupWorkspace = this.workspace.start();
    const stopHome = this.api.home?.subscribe(state => this.updateHome(state));
    if (!this.api) {
      this.startup = "error";
      this.toast("请通过 Portal Desktop 桌面客户端打开此页面。");
      return () => {
        active = false;
        clearTimeout(this.toastTimer);
        cleanupWorkspace();
      };
    }
    try {
      this.chatHistoryLimit = chatHistoryLimit(Number(localStorage.getItem(CHAT_HISTORY_LIMIT_KEY)));
      this.showReasoning = localStorage.getItem("beings:show-reasoning") === "true";
      this.sceneCreationEnabled = localStorage.getItem("beings:scene-creation") === "true";
      const size = Number(localStorage.getItem("beings:reading-size"));
      if (Number.isInteger(size) && size >= 13 && size <= 21)
        this.readingSize = size;
    } catch {
      /* Optional preference. */
    }
    const media = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-color-scheme: dark)') : undefined;
    const updateSystemTheme = () => {
      if (!media || this.themePreferences.mode !== 'system') return;
      this.theme = media.matches ? 'dark' : 'light';
      this.postAppearance();
      this.changed();
    };
    media?.addEventListener('change', updateSystemTheme);
    const syncPluginContext = () => this.plugins.updateContext(hostPluginContext(this));
    const cleanups = [
      () => media?.removeEventListener('change', updateSystemTheme),
      this.plugins.start(),
      this.subscribe(syncPluginContext),
      this.workspace.subscribe(syncPluginContext),
      this.town.subscribe(syncPluginContext),
      cleanupWorkspace,
      () => stopHome?.(),
      this.town.start(),
      this.api.onNotificationOpen(() => {
        if (this.startup === "ready") void this.openNotification();
      }),
      this.api.onChatSessionsChanged?.((endpoint, open) => {
        if (this.homeOnly || this.snapshot?.settings.endpoint !== endpoint) return;
        const request = this.sessionChange;
        void this.run(async () => {
          const next = await this.api.snapshot();
          if (!active || request !== this.sessionChange || this.snapshot?.settings.endpoint !== endpoint || next.settings.endpoint !== endpoint) return;
          const switched = next.chatScene?.scene_id !== this.snapshot.chatScene?.scene_id;
          this.applySnapshot(next);
          if (open || switched) this.openCurrentSession();
          this.postCurrentSession();
        });
      }) ?? (() => {}),
      this.api.onPortal((state) => {
        if (this.homeOnly) return;
        if (this.snapshot) {
          this.snapshot = { ...this.snapshot, portal: state };
          this.changed();
        }
        void this.run(async () => {
          const next = await this.api.snapshot();
          if (active) this.applySnapshot(next);
        });
      }),
      this.api.onUpdate((state) => {
        if (!active) return;
        ++this.updateRevision;
        this.update = state;
        this.changed();
      }),
    ];
    void this.api
      .updateState()
      .then((state) => {
        if (active && this.updateRevision === updateRevision) {
          this.update = state;
          this.changed();
        }
      })
      .catch((error) => {
        if (active) this.toast(error);
      });
    void this.initialize();
    return () => {
      active = false;
      ++this.initializeRevision;
      ++this.defaultsRevision;
      clearTimeout(this.toastTimer);
      this.logsRequest = "";
      this.logsLoading = false;
      cleanups.forEach((cleanup) => cleanup());
    };
  }
  async initialize() {
    const revision = ++this.initializeRevision;
    this.startup = "loading";
    this.changed();
    try {
      const [appearance, state, home] = await Promise.all([
        this.api.desktopTheme?.() ?? this.api.appearance().then(scheme => ({ mode: scheme, themes: {}, scheme })),
        this.api.snapshot(),
        this.api.home?.state(),
      ]);
      if (revision !== this.initializeRevision) return;
      this.theme = appearance.scheme;
      this.themePreferences = appearance;
      if (home) this.updateHome(home);
      this.applySnapshot(state);
      this.startup = "ready";
      await this.openNotification();
    } catch {
      if (revision === this.initializeRevision) this.startup = "error";
    }
    this.changed();
  }
  toast = (error: unknown, copied = false, tone?: 'error') => {
    this.toastCopied = copied;
    this.toastTone = tone;
    this.toastMessage = error === '' ? '' : errorText(error);
    this.changed();
    clearTimeout(this.toastTimer);
    if (!this.toastMessage) return;
    this.toastTimer = setTimeout(() => {
      this.toastMessage = "";
      this.changed();
    }, 6000);
  };
  toastError = (error: unknown) => this.toast(error, false, 'error');
  run = async (operation: () => Promise<unknown>) => {
    try {
      await operation();
    } catch (error) {
      this.toast(error);
    }
  };
  navigate = (view: string, id?: string) => {
    if (this.view === 'work' && view !== 'work' && view !== 'chat' && this.work.deferTaskViewNavigation(() => this.navigate(view, id))) return;
    // Chat links and settings entries use the same Portal surface.
    if (view === 'portal') { this.openPortalSettings(); return; }
    if (view === 'plugin-library') { view = 'kits'; this.town.groveKind = 'plugin'; this.town.pluginKind = 'town'; }
    const scene = this.snapshot?.chatScene?.scene_id;
    if (view === "chat" && scene && this.chatSceneActivity[scene] === "done") {
      this.readSceneReplies.add(scene);
      delete this.chatSceneActivity[scene];
    }
    // Revealing chat must not replace the independently open right-hand page.
    if (view === 'chat') { this.chatSplitOpen = true; this.changed(); return; }
    this.view = view;
    this.workspace.enter(view);
    this.town.show(view, id);
    this.changed();
  };
  applySnapshot(next: Snapshot, reload = false) {
    const hasToken = !this.homeOnly && next.settings.hasToken;
    if (this.homeOnly) next = { ...next, settings: { ...next.settings, endpoint: '', being: '', hasToken },
      portal: { phase: 'stopped', message: '', logs: [] }, background: undefined, chatScene: undefined, chatSessions: [] };
    const homeScope = this.homeChatScope;
    this.work.configure(next.settings.endpoint);
    const sameBeing = Boolean(this.chatSource &&
      this.snapshot?.settings.endpoint === next.settings.endpoint &&
      this.snapshot?.settings.being === next.settings.being);
    const sameChat = sameBeing && this.snapshot?.chatScene?.scene_id === next.chatScene?.scene_id;
    if (!sameChat || reload) this.subagentTaskIds = [];
    if (reload || !hasToken || (this.snapshot && next.settings.endpoint !== this.snapshot.settings.endpoint)) {
      this.logsRequest = "";
      this.logsLoading = false;
    }
    reload ||= Boolean(this.snapshot && !sameBeing);
    if (!sameChat || reload) this.chatSbsSceneId = undefined;
    if (!sameBeing || !hasToken) this.chatBeingName = undefined;
    // SBS belongs to the Being, not the selected room. The existing bridge
    // only publishes changes, so a scene switch must retain its last status.
    if (!sameBeing || reload) { this.chatSbsOrigin = undefined; this.chatSbsPhase = undefined; }
    this.snapshot = next;
    if (this.form && this.formBaseline && this.formIdentity === this.connectionIdentity()) {
      // External permission changes must not be undone by an unrelated draft save.
      const permissionMode = next.settings.permissionMode ?? 'supervised';
      if (!this.permissionModeEdited) this.form = { ...this.form, permissionMode };
      this.formBaseline = { ...this.formBaseline, permissionMode };
    }
    this.workspace.snapshot(next);
    if ((hasToken || homeScope) && (!this.chatSource || reload)) {
      this.localHistory.clear();
      this.chatSceneStatuses = new ChatSceneStatuses();
      this.chatSceneActivity = {};
      this.readSceneReplies.clear();
      this.sbsKnown = false;
      this.chatLoading = true;
      if (!sameChat) this.chatHistoryScope = "all";
      this.chatHistoryScopeKnown = false;
      this.connection = "connecting";
      this.chatSource = `beings://chat/?name=${encodeURIComponent(next.settings.being)}&history_scope=${encodeURIComponent(next.settings.endpoint)}&history_limit=${this.chatHistoryLimit}&scene_scope=${this.chatHistoryScope}&scene_strict=1&theme=${this.colorScheme}&revision=${crypto.randomUUID()}`;
      if (homeScope && !hasToken) {
        this.chatSource = `beings://chat/?name=${encodeURIComponent(this.beingDisplayName)}&history_scope=${encodeURIComponent(homeScope)}&history_limit=${this.chatHistoryLimit}&home_session=${this.homeState?.sessionVersion}&theme=${this.colorScheme}&revision=${crypto.randomUUID()}`;
      } else {
        if (this.homeState?.desktopAccess === 'linked' && this.homeState.accountId)
          this.chatSource += `&chat_cache_scope=${encodeURIComponent(`loom:${encodeURIComponent(this.homeState.accountId)}:${encodeURIComponent(next.settings.endpoint)}`)}`;
        if (next.chatScene) this.chatSource += `&main_scene_id=${encodeURIComponent(next.chatSessions?.[0]?.scene_id || next.chatScene.scene_id)}&scene_id=${encodeURIComponent(next.chatScene.scene_id)}&scene_label=${encodeURIComponent(next.chatScene.scene_meta.scene_label)}`;
      }
    }
    if (!hasToken && !homeScope) {
      this.localHistory.clear();
      this.chatSbsOrigin = undefined; this.chatSbsPhase = undefined;
      this.chatSceneStatuses = new ChatSceneStatuses();
      this.chatSceneActivity = {};
      this.readSceneReplies.clear();
      this.sbsKnown = false;
      this.chatSource = "";
      this.chatLoading = false;
      this.chatHistoryScopeKnown = false;
      this.connection = "";
      this.searchEntries = [];
    }
    this.changed();
  }
  frameLoaded() {
    this.chatLoading = false;
    this.search = "";
    this.searchEntries = [];
    this.workspace.frameLoaded();
    this.postCurrentSession();
    this.postAppearance();
    this.post({ type: "beings:sbs-request" });
    if (this.chatSource) this.post({ type: "beings:scene-sbs-request", revision: new URL(this.chatSource).searchParams.get("revision") });
    if (this.chatSource) this.post({ type: "beings:history-scope-request", revision: new URL(this.chatSource).searchParams.get("revision") });
    this.town.updateLive();
    this.post({ type: "beings:search-request", query: this.searchOpen ? this.search : "" });
    this.changed();
  }
  toggleSbs() {
    if (!this.hasToken || !this.sbsKnown || this.chatLoading)
      return;
    this.sbsKnown = false;
    this.post({ type: "beings:sbs-toggle" });
    this.changed();
  }
  private historyTarget?: { endpoint: string; sceneId: string; seq: number };
  private sessionChange = 0;
  finishHistoryTarget(sceneId: string, seq: number, ok: boolean) {
    if (this.historyTarget?.sceneId !== sceneId || this.historyTarget.seq !== seq) return;
    this.historyTarget = undefined;
    if (!ok) this.toast('未能定位这条对话，请刷新对话动态后重试。');
  }
  async changeChatSession(operation: Parameters<DesktopAPI['changeChatSession']>[0], value: string, historySeq?: number) {
    if (operation === 'create' && !this.sceneCreationEnabled) throw new Error('请先在设置中启用对话创建。');
    const endpoint = this.snapshot?.settings.endpoint;
    if (!endpoint) throw new Error("请先连接 Being。");
    const request = ++this.sessionChange;
    const next = await this.api.changeChatSession(operation, value, endpoint);
    if (this.snapshot?.settings.endpoint !== endpoint || request !== this.sessionChange) return;
    const keepCurrent = operation === "delete" && next.chatScene?.scene_id === this.snapshot.chatScene?.scene_id;
    this.applySnapshot(next);
    if (!keepCurrent) this.openCurrentSession(historySeq);
    this.postCurrentSession();
  }
  private openCurrentSession(historySeq?: number) {
    const { chatScene, chatSessions, settings } = this.snapshot!;
    this.historyTarget = chatScene && historySeq !== undefined && Number.isSafeInteger(historySeq) && historySeq > 0
      ? { endpoint: settings.endpoint, sceneId: chatScene.scene_id, seq: historySeq } : undefined;
    this.chatHistoryScope = !this.historyTarget && chatScene && chatScene.scene_id === chatSessions?.[0]?.scene_id ? "all" : "current";
    this.navigate("chat");
  }
  private postCurrentSession() {
    if (this.chatSource && this.snapshot?.chatScene) this.post({
      type: "beings:session-select", scene: this.snapshot.chatScene, scope: this.chatHistoryScope,
      scenes: this.snapshot.chatSessions,
      historySeq: this.historyTarget?.endpoint === this.snapshot.settings.endpoint && this.historyTarget.sceneId === this.snapshot.chatScene.scene_id ? this.historyTarget.seq : undefined,
      revision: new URL(this.chatSource).searchParams.get("revision"),
    });
  }
  changeChatHistoryScope(scope: HistoryScope) {
    if (!this.chatSource || this.chatLoading || !this.chatHistoryScopeKnown || (scope === "current" && !this.snapshot?.chatScene)) return;
    this.chatHistoryScope = scope;
    this.navigate("chat");
    this.post({ type: "beings:history-scope", scope, revision: new URL(this.chatSource).searchParams.get("revision") });
  }
  changeChatSbsVisibility(show: boolean) {
    const sceneId = this.snapshot?.chatScene?.scene_id;
    if (!this.chatSource || this.chatLoading || !sceneId || this.chatSbsSceneId !== sceneId) return;
    this.chatShowSbsMessages = show;
    this.changed();
    this.post({ type: "beings:scene-sbs", sceneId, show, revision: new URL(this.chatSource).searchParams.get("revision") });
  }
  setChatHistoryScope(scope: HistoryScope) {
    this.chatHistoryScope = scope;
    this.chatHistoryScopeKnown = true;
    this.changed();
  }
  setSbsEnabled(enabled?: boolean) {
    if (typeof enabled === "boolean") this.sbsEnabled = enabled;
    this.sbsKnown = typeof enabled === "boolean";
    this.changed();
  }
  get colorScheme() { return renderedColorScheme(this.theme); }
  get desktopPalette() {
    const variant = this.colorScheme;
    return this.themeDrafts.get(variant) ?? activeDesktopTheme(this.themePreferences, variant);
  }
  editDesktopTheme(variant: ThemeVariant, palette: DesktopTheme) {
    if (!this.api.desktopTheme || this.themeSaving) return;
    this.themeDrafts.set(variant, palette);
    this.pendingThemeEdits.set(variant, palette);
    this.postThemeAppearance();
    this.changed();
    void this.flushThemeEdits();
  }
  private flushThemeEdits() {
    return this.themeWrites ??= Promise.resolve().then(async () => {
      // A color picker can emit many changes while a write is in flight.
      for (const [variant, palette] of this.pendingThemeEdits) {
        this.pendingThemeEdits.delete(variant);
        try {
          const state = await this.api.desktopTheme!({ variant, theme: palette });
          const saved = state.themes[variant];
          if (!saved || saved.foreground !== palette.foreground) {
            // An older main process can acknowledge the write while dropping the foreground field.
            if (this.themeDrafts.get(variant) === palette) this.toastError('主题已预览，但前景色未保存。请重启客户端后重新设置。');
            continue;
          }
          this.themePreferences = state;
          this.theme = state.scheme;
          if (this.themeDrafts.get(variant) === palette) this.themeDrafts.delete(variant);
          this.postThemeAppearance();
          this.changed();
        } catch {
          this.toastError('主题已应用，但未能保存。请重新调整任意一项后重试。');
        }
      }
    }).finally(() => { this.themeWrites = undefined; });
  }
  private postThemeAppearance() {
    this.post({ type: "beings:appearance", theme: this.colorScheme, palette: this.desktopPalette, toastHost: true });
  }
  postAppearance() {
    this.post({ type: 'beings:chat-top-inset', value: this.chatTopInset });
    this.postThemeAppearance();
    this.post({ type: "beings:reading", size: this.readingSize });
    this.post({ type: "beings:reasoning-display", show: this.showReasoning });
    if (this.chatSource) this.post({ type: 'beings:history-limit', limit: this.chatHistoryLimit, revision: new URL(this.chatSource).searchParams.get('revision') });
  }
  setChatHistoryLimit(limit: number) {
    if (!validChatHistoryLimit(limit)) return;
    try { localStorage.setItem(CHAT_HISTORY_LIMIT_KEY, String(limit)); }
    catch { this.toast('无法保存历史消息设置，请重试。'); return; }
    this.chatHistoryLimit = limit;
    this.postAppearance();
    this.changed();
    this.toast('历史消息条数已保存，将用于后续加载。');
  }
  toggleTheme() { return this.setTheme(this.colorScheme === 'light' ? 'dark' : 'light'); }
  async setTheme(theme: ColorScheme) {
    if (this.api.desktopTheme) return this.changeDesktopTheme({ mode: theme });
    await this.run(async () => {
      this.theme = await this.api.appearance(theme);
      this.themePreferences = { ...this.themePreferences, mode: this.theme };
      selectColorScheme(this.theme);
      this.postAppearance();
      this.changed();
    });
  }
  async changeDesktopTheme(change: ThemeChange): Promise<boolean> {
    if (!this.api.desktopTheme || this.themeSaving) return false;
    this.themeSaving = true;
    this.changed();
    try {
      await this.flushThemeEdits();
      const state: ThemeState = await this.api.desktopTheme(change);
      this.themePreferences = state;
      this.theme = state.scheme;
      if ('variant' in change) this.themeDrafts.delete(change.variant);
      else if (change.preset !== undefined) {
        if (change.mode === 'system') this.themeDrafts.clear();
        else this.themeDrafts.delete(change.mode);
      }
      selectColorScheme(state.scheme, state.mode);
      this.postAppearance();
      return true;
    } catch (error) {
      this.toastError(error);
      return false;
    } finally {
      this.themeSaving = false;
      this.changed();
    }
  }
  setShowReasoning(show: boolean) {
    try { localStorage.setItem("beings:show-reasoning", String(show)); }
    catch { this.toast("无法保存思考链路设置，请重试。"); return; }
    this.showReasoning = show;
    this.post({ type: "beings:reasoning-display", show });
    this.changed();
  }
  setSceneCreationEnabled(enabled: boolean) {
    try { localStorage.setItem("beings:scene-creation", String(enabled)); }
    catch { this.toast("无法保存对话创建设置，请重试。"); return; }
    this.sceneCreationEnabled = enabled;
    this.changed();
  }
  setReadingSize(size: number) {
    this.readingSize = size;
    this.postAppearance();
    this.changed();
    try {
      localStorage.setItem("beings:reading-size", String(size));
    } catch {
      /* Optional preference. */
    }
  }
  openSearch() {
    if (!this.chatSource) return;
    this.searchOpen = true;
    this.post({ type: "beings:search-request", query: this.searchOpen ? this.search : "" });
    this.changed();
  }
  chatAction(action: string) {
    this.clientSettingsOpen = false;
    this.settingsRoute = "";
    this.settingsForwardRoute = "";
    this.navigate("chat");
    this.post({ type: "beings:chat-action", action });
  }
  private beginSettingsRoute(route: SettingsRoute) {
    this.settingsRoute = route;
    this.settingsForwardRoute = "";
    this.clientSettingsOpen = false;
    this.changed();
  }
  openConnectionSettings(section: 'portal' | 'subagent') {
    if (section === 'portal') {
      this.openPortalSettings(true);
      return;
    }
    this.connectionSettingsSection = section;
    this.beginSettingsRoute("connection");
    this.showSettings();
  }
  openTownSettings() {
    this.beginSettingsRoute("town");
    void this.town.auth();
  }
  openModelSettings() {
    this.beginSettingsRoute("model");
    this.subagentFromConnection = false;
    this.modelSettingsTarget = "Heart";
    this.subagentSettingsOpen = true;
    this.changed();
  }
  openPluginSettings() { this.beginSettingsRoute("plugins"); }
  chatConnectorTarget?: { kit: HomeConnectorCatalogItem; reauthorization?: ChatReauthorizationTarget };
  readonly chatReauthorizationIntents = new Map<string, ChatReauthorizationIntent>();
  openAppSettings(kit?: HomeConnectorCatalogItem, reauthorization?: ChatReauthorizationTarget) {
    this.chatConnectorTarget = kit && { kit, reauthorization };
    this.beginSettingsRoute("apps");
  }
  openWorkAgentSettings() { this.beginSettingsRoute("work-agents"); }
  floatingComposerOpen = false;
  async setFloatingComposer(enabled: boolean) {
    if (!this.api.floatingComposer || this.floatingComposerOpen === enabled) return;
    const source = this.chatSource;
    this.floatingComposerOpen = enabled;
    this.changed();
    try {
      const name = await this.api.floatingComposer(enabled);
      if (!enabled || !this.floatingComposerOpen) return;
      if (name && source && this.chatSource === source) {
        this.post({ type: 'beings:floating-composer-open', name, revision: new URL(source).searchParams.get('revision') });
      } else {
        this.floatingComposerOpen = false;
        this.changed();
      }
    } catch (error) {
      this.floatingComposerOpen = false;
      this.toast(error);
    }
  }
  openPortalSettings(configure = false) {
    if (configure) {
      this.connectionSettingsSection = 'portal';
      this.beginSettingsRoute("portal");
      this.showSettings();
      return;
    }
    if (this.settingsRoute === "portal" && this.settingsOpen) {
      this.settingsOpen = false;
      ++this.defaultsRevision;
    }
    this.beginSettingsRoute("portal");
  }
  openDiagnostics() {
    this.beginSettingsRoute("diagnostics");
    this.diagnosticsOpen = true;
    this.changed();
  }
  dismissSettingsRoute = () => {
    this.settingsRoute = "";
    this.settingsForwardRoute = "";
    this.changed();
  };
  returnToClientSettings = () => {
    const route = this.settingsRoute;
    if (!route) return;
    this.settingsRoute = "";
    this.settingsForwardRoute = route;
    if (this.settingsOpen || route === "connection") {
      this.settingsOpen = false;
      ++this.defaultsRevision;
    }
    this.diagnosticsOpen = false;
    this.subagentSettingsOpen = false;
    if (route === "model")
      this.post({ type: "beings:chat-action", action: "close" });
    void this.openClientSettings(true);
  };
  forwardSettingsRoute = () => {
    const route = this.settingsForwardRoute;
    if (!route) return;
    if (route === "connection") this.openConnectionSettings(this.connectionSettingsSection);
    else if (route === "town") this.openTownSettings();
    else if (route === "model") this.openModelSettings();
    else if (route === "portal") this.openPortalSettings();
    else if (route === "diagnostics") this.openDiagnostics();
    else if (route === "plugins") this.openPluginSettings();
    else if (route === "apps") this.openAppSettings();
    else if (route === "work-agents") this.openWorkAgentSettings();
  };
  closeClientSettings = () => {
    this.closeSettings();
    this.subagentSettingsOpen = false;
    this.subagentFromConnection = false;
    this.diagnosticsOpen = false;
    this.clientSettingsOpen = false;
    this.settingsRoute = "";
    this.settingsForwardRoute = "";
    this.changed();
  };
  closePlace = () => {
    if (this.view === 'work' && this.work.deferTaskViewNavigation(this.closePlace)) return;
    this.settingsRoute = "";
    this.settingsForwardRoute = "";
    this.view = 'chat';
    this.workspace.enter('chat');
    this.town.show('chat');
    this.navigate('chat');
  };
  returnFromPlace = () => {
    if (this.settingsRoute === "portal") this.returnToClientSettings();
    else this.town.returnToSource();
  };
  forwardFromPlace = () => {
    this.town.forwardToDestination();
  };
  async sharePortalLogs() {
    if (this.logsLoading) return;
    const endpoint = this.snapshot?.settings.endpoint, source = this.chatSource;
    if (!endpoint || !source || !this.hasToken) {
      this.toast("请先连接 Being，再一起看 Portal 日志。");
      return;
    }
    this.logsLoading = true;
    const request = this.logsRequest = crypto.randomUUID();
    this.changed();
    const fromSettings = this.settingsRoute === "portal";
    try {
      const logs = await this.api.portalLogReference();
      if (this.logsRequest !== request || fromSettings && this.settingsRoute !== "portal") return;
      if (logs.endpoint !== endpoint || this.snapshot?.settings.endpoint !== endpoint || this.chatSource !== source) {
        throw new Error("连接已切换，请重新选择 Portal 日志。");
      }
      this.workspace.enter("portal");
      this.workspace.scenes.select({ id: `portal-logs:${request}`, title: "Portal 日志",
        author: "本机 Portal", excerpt: logs.text, private: true });
      this.workspace.scenes.pin();
      if (fromSettings) this.closeClientSettings();
      this.navigate("chat");
      this.workspace.toggle(true);
    } catch (error) {
      if (this.logsRequest === request) this.toast(error);
    } finally {
      if (this.logsRequest === request) {
        this.logsRequest = "";
        this.logsLoading = false;
        this.changed();
      }
    }
  }
  async changePortal(operation: "start" | "stop" | "restart" | "force") {
    if (this.portalAction || !this.snapshot) return;
    this.portalAction = operation;
    this.portalError = "";
    this.changed();
    try {
      const portal: PortalState = await (operation === "start"
        ? this.api.startPortal()
        : operation === "restart" ? this.api.restartPortal()
          : operation === "force" ? this.api.forceStartPortal() : this.api.stopPortal());
      this.snapshot = { ...this.snapshot, portal };
      this.changed();
      this.applySnapshot(await this.api.snapshot());
    } catch (error) {
      this.portalError = errorText(error);
    } finally {
      this.portalAction = null;
      this.changed();
    }
  }
  async openClientSettings(preserveHistory = false) {
    this.settingsRoute = "";
    if (!preserveHistory) this.settingsForwardRoute = "";
    this.clientSettingsOpen = true;
    this.clientError = "";
    this.startupBusy = true;
    this.changed();
    void this.loadNotifications();
    try {
      this.clientStartup = await this.api.clientStartup();
    } catch (error) {
      this.clientError = errorText(error);
    } finally {
      this.startupBusy = false;
      this.changed();
    }
  }
  async changeClientStartup(enabled: boolean) {
    if (this.startupBusy) return;
    this.startupBusy = true;
    this.clientError = "";
    this.changed();
    try {
      this.clientStartup = await this.api.clientStartup(enabled);
    } catch (error) {
      this.clientError = errorText(error);
      try {
        this.clientStartup = await this.api.clientStartup();
      } catch {
        if (this.clientStartup)
          this.clientStartup = { ...this.clientStartup, supported: false };
      }
    } finally {
      this.startupBusy = false;
      this.changed();
    }
  }
  private async openNotification() {
    const revision = this.initializeRevision;
    await this.run(async () => {
      const target = await this.api.takeNotificationTarget();
      if (!target || revision !== this.initializeRevision) return;
      this.closeClientSettings();
      this.closeSettings();
      this.diagnosticsOpen = false;
      this.searchOpen = false;
      if (target.channel === "scenes") {
        if (target.endpoint !== this.snapshot?.settings.endpoint) return;
        await this.changeChatSession("select", target.sceneId);
        this.navigate("chat");
        return;
      }
      if (target.channel === "mail") this.town.tabs.mail = "inbox";
      if (target.channel === "firesides") {
        if (target.firesideId) this.town.selectedRing = target.firesideId;
        this.town.ringSearch = "";
      }
      // Open the normal group page, with its room list and selected group.
      // directId is reserved for content links and bypasses that page.
      this.navigate(target.channel);
    });
  }
  async loadNotifications() {
    if (this.notificationsBusy) return;
    this.notificationsBusy = true;
    this.notificationsError = "";
    this.changed();
    try { this.notificationSettings = await this.api.notifications(); }
    catch (error) { this.notificationsError = errorText(error); }
    finally { this.notificationsBusy = false; this.changed(); }
  }
  async changeNotifications(patch: Partial<NotificationPreferences>) {
    if (this.notificationsBusy) return;
    const previous = this.notificationSettings;
    if (previous) this.notificationSettings = {
      ...previous, preferences: { ...previous.preferences, ...patch },
    };
    this.notificationsBusy = true;
    this.notificationsError = "";
    this.changed();
    try { this.notificationSettings = await this.api.notifications(patch); }
    catch (error) {
      this.notificationSettings = previous;
      this.notificationsError = errorText(error);
    }
    finally { this.notificationsBusy = false; this.changed(); }
  }
  async testNotification() {
    if (this.notificationsBusy) return;
    this.notificationsBusy = true;
    this.notificationsError = "";
    this.changed();
    try {
      await this.api.testNotification();
      this.toast("已请求系统显示测试通知；若未看到，请检查系统通知权限与勿扰模式。");
      this.notificationSettings = await this.api.notifications();
    } catch (error) { this.notificationsError = errorText(error); }
    finally { this.notificationsBusy = false; this.changed(); }
  }
  private showSettings() {
    if (!this.snapshot) return;
    this.clientSettingsOpen = false;
    this.settingsOpen = true;
    if (this.hasConnectionDraft) {
      this.changed();
      void this.fillDefaults();
      return;
    }
    const s = this.snapshot.settings;
    this.form = {
      workspace: s.workspace,
      portalBinary: s.portalBinary,
      portalName: s.portalName,
      autoStart: s.autoStart,
      backgroundEnabled: Boolean(s.backgroundEnabled),
      allowExec: s.allowExec,
      permissionMode: s.permissionMode ?? 'supervised',
      kitsEnabled: s.kitsEnabled,
      portalConfigPath: s.portalConfigPath,
      portalEnvironmentPath: s.portalEnvironmentPath,
    };
    ++this.connectionFormRevision;
    this.formIdentity = this.connectionIdentity();
    this.formBaseline = { ...this.form };
    this.nameEdited = false;
    this.permissionModeEdited = false;
    this.formError = "";
    this.portalNameHelp = "已有本机 Portal 时默认沿用名称，也可以自行修改。";
    this.changed();
    void this.fillDefaults();
  }
  closeSettings() {
    this.formBaseline = undefined;
    this.permissionModeEdited = false;
    this.settingsOpen = false;
    this.settingsRoute = "";
    this.settingsForwardRoute = "";
    ++this.defaultsRevision;
    if (this.form) { this.form.subagentSetup = undefined; }
    this.changed();
  }
  editForm<K extends keyof SaveSettings>(key: K, value: SaveSettings[K]) {
    if (!this.form) return;
    this.form = { ...this.form, [key]: value };
    if (key === "portalName") this.nameEdited = true;
    if (key === "permissionMode") this.permissionModeEdited = true;
    this.changed();
  }
  async fillDefaults() {
    const revision = ++this.defaultsRevision;
    if (!this.hasToken) return;
    try {
      const defaults = await this.api.connectionDefaults({});
      if (
        revision !== this.defaultsRevision ||
        !this.settingsOpen ||
        !this.form
      )
        return;
      if (!this.nameEdited) {
        this.form = { ...this.form, portalName: defaults.portalName };
        if (this.formBaseline) this.formBaseline = { ...this.formBaseline, portalName: defaults.portalName };
      }
      this.portalNameHelp = defaults.source
        ? `检测到原 Portal 名称：${defaults.portalName}。${this.nameEdited ? "保留你填写的名称。" : "已默认沿用，可修改。"}`
        : "未发现同一 Being 的本机 Portal，可设置新名称。";
      this.changed();
    } catch {
      /* Keep the current Portal name if discovery fails. */
    }
  }
  async saveSettings() {
    if (this.saving || !this.form) return;
    this.saving = true;
    this.formError = "";
    this.changed();
    try {
      if (!this.nameEdited) await this.fillDefaults();
      const expectedSubagent = this.form.subagentEnabled;
      const next = await this.api.save({ ...this.form });
      this.applySnapshot(next, true);
      if (expectedSubagent !== undefined) {
        const persisted = await this.api.subagentConfig();
        if ((persisted.enabled !== false) !== expectedSubagent)
          throw new Error('subagent 开关未写入配置，请完全退出并重新打开客户端后重试。');
      }
      this.formBaseline = undefined;
      if (this.form) { this.form.subagentSetup = undefined; }
      if (this.settingsRoute === "connection" || this.settingsRoute === "portal") {
        this.showSettings();
        this.toast(`设置已保存，Portal ${portalStatus(next).label}。`);
      } else {
        this.closeSettings();
        this.navigate("chat");
      }
    } catch (error) {
      this.formError = errorText(error);
    } finally {
      this.saving = false;
      this.changed();
    }
  }
}
