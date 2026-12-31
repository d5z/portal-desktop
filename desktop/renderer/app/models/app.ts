import { HEART_MODELS_ENABLED, TOWN_ENABLED } from '../../../shared/environment';
import { canOpenView } from '../../shared/lib/navigation';
import { defaultPermissionMode, type PermissionMode } from '../../../shared/security';
import { beingNameForCopy, resolveBeingDisplayName } from '../../shared/lib/being-name';
import { systemSettings } from './system-settings';
import { ConnectionDraft } from './connection-draft';
import { PortalActions } from './portal-actions';
import { portalStatus } from '../../portal/status';
import { permissionChoices } from '../../shared/lib/permissions';
import { DesktopThemes } from './desktop-themes';
import { ChatSessions } from './chat-sessions';
import { t } from '../../locales/app';
import { t as sharedText } from '../../../shared/locales/common';
import { ClientUpdates } from './client-updates';
import type { ChatConnectorReauthorization } from '../../../shared/chat/connectors';
import type { ConnectorContext } from '../../../shared/home/connectors';
import type {
  HomeConnectorCatalogItem,
  HomeConnectorDetail,
  HomeAction,
  HomeState,
} from '../../../shared/home/api';
import type { FeedbackEntry } from '../../home/services/feedback';
import { WorkModel } from '../../work/models/work';
import { BeingModel } from '../../chat/models/being-model';
import { beingModelRequest } from '../../shared/services/being-model';
import type { ChatHost } from '../../shared/services/chat-host';
import type { DesktopAPI, Snapshot, SaveSettings } from '../../../shared/types';
import type { ClientStartup, NotificationSettings } from '../../../shared/host/system';
import type { ChatSceneActivity } from '../../../shared/chat/activity';
import { readChatLayout, type ChatLayout } from '../../shared/lib/chat-layout';
import { t as commonText } from '../../shared/locales/common';
import { Store, errorText } from '../../shared/models/store';
import { ChatSceneStatuses } from '../../shared/models/chat-scene-statuses';
import { renderedColorScheme } from '../../shared/color-scheme';
import type { ThemePreferences } from '../../../shared/theme';
import { PluginsModel } from '../../plugins/model';
import { hostPluginContext } from '../../plugins/context';
import { WorkspaceModel } from './workspace';
import { TownModel } from '../../town/models/town';
import { ToolLibrary } from '../../shared/models/kit-library';
import type { HistoryScope } from '../../chat/models/scenes';
import {
  CHAT_HISTORY_LIMIT_KEY,
  DEFAULT_CHAT_HISTORY_LIMIT,
  chatCacheScope,
  historyEnvironment,
  chatHistoryLimit,
  validChatHistoryLimit,
} from '../../../shared/chat/history';
import { LocalHistoryReader } from './local-history';
import { isWorkProjectId, workItemId, workLocation } from '../../../shared/work/location';
import type { PluginWorkLocation } from '../../../../plugins/sdk';

type SettingsRoute =
  | ''
  | 'connection'
  | 'town'
  | 'model'
  | 'portal'
  | 'diagnostics'
  | 'plugins'
  | 'apps'
  | 'work-agents';

type ToastAction = { label: string; run(): void };
type PermissionChange = { mode: PermissionMode; requestId?: string; approvalExpired?: boolean };

export type ChatReauthorizationTarget = {
  action: ChatConnectorReauthorization;
  context: ConnectorContext;
  detail: HomeConnectorDetail;
  key: string;
};
export type ChatReauthorizationIntent = Pick<ChatReauthorizationTarget, 'action' | 'context'> & {
  id: string;
};

export class AppModel extends Store {
  permissionSettingsOpen = false;
  permissionAnchor?: { left: number; top: number; bottom: number };
  openPermissionSettings = (anchor?: { left: number; top: number; bottom: number }) => {
    this.permissionAnchor = anchor;
    this.permissionSettingsOpen = true;
    this.changed();
  };
  closePermissionSettings = () => {
    this.permissionSettingsOpen = false;
    this.changed();
  };
  private permissionChange?: PermissionChange;
  permissionFailure?: PermissionChange & {
    reason: string;
    unverified: boolean;
    action: ToastAction;
  };
  get permissionBusy() {
    return !!this.permissionChange;
  }
  get permissionMessage() {
    return this.permissionFailure
      ? this.permissionFailureText(this.permissionFailure.unverified)
      : '';
  }
  private permissionFailureText(unverified: boolean) {
    if (unverified) return t('permissionUnverified');
    return t('permissionUnchanged', {
      mode: permissionChoices.find((choice) => choice.value === this.permissionMode)!.title,
      status: portalStatus(this.snapshot).label,
    });
  }
  private clearPermissionFailure() {
    if (this.permissionToastMode) {
      clearTimeout(this.toastTimer);
      this.toastMessage = '';
      this.permissionToastMode = undefined;
    }
    this.permissionFailure = undefined;
  }
  private resetPermissionContext() {
    this.permissionChange = undefined;
    this.clearPermissionFailure();
    this.permissionSettingsOpen = false;
  }
  syncPermissionApproval(id?: string) {
    const change = this.permissionChange ?? this.permissionFailure;
    if (!change?.requestId || change.requestId === id) return;
    // The approval can end before the write replies. Still verify the mode, never replay the ID.
    change.approvalExpired = true;
    if (this.permissionFailure && !this.permissionFailure.unverified) {
      this.permissionFailure = undefined;
      this.changed();
    }
  }
  private rememberPermissionFailure(change: PermissionChange, reason: string, unverified: boolean) {
    // An expired approval can still be verified, but never retried.
    if (change.approvalExpired && !unverified) {
      this.permissionFailure = undefined;
      return;
    }
    const action: ToastAction = {
      label: unverified ? commonText('refresh') : commonText('retry'),
      run: () => {
        const failure = this.permissionFailure;
        if (failure?.action === action)
          void this.changePermissionMode(failure.mode, failure.requestId);
      },
    };
    this.permissionFailure = { ...change, reason, unverified, action };
  }
  async changePermissionMode(mode: PermissionMode, requestId?: string) {
    if (this.permissionBusy || !this.hasToken) return false;
    const refresh = this.permissionFailure?.unverified ? this.permissionFailure : undefined;
    if (!refresh && this.permissionMode === mode) return true;
    const change: PermissionChange = refresh ?? { mode, requestId };
    this.permissionChange = change;
    this.clearPermissionFailure();
    this.changed();
    try {
      let reason = refresh?.reason;
      if (!refresh && this.api.setToolApprovalMode) {
        let committed: PermissionMode | null | undefined;
        try {
          committed = await this.api.setToolApprovalMode(
            requestId,
            mode,
            this.snapshot?.deliveryScope,
          );
        } catch (error) {
          reason = errorText(error);
        }
        if (this.permissionChange !== change || !this.snapshot || committed === null) return false;
        if (committed) {
          // Only merge the committed mode. Chat and Portal events can arrive during confirmation.
          this.snapshot = {
            ...this.snapshot,
            settings: { ...this.snapshot.settings, permissionMode: committed },
          };
          this.connectionDraft.syncPermissions();
          return true;
        }
      }
      // A rejected IPC may follow a completed write. Verify before offering another write.
      const beforeRead = this.snapshot;
      const next = await this.api.snapshot().catch(() => undefined);
      if (this.permissionChange !== change || !this.snapshot) return false;
      if (next) {
        if (!this.samePermissionScope(next)) return false;
        if (!next.settings.hasToken) {
          this.applySnapshot(next);
          return false;
        }
        // A verification read must not restore an older conversation or overwrite a newer Portal event.
        this.snapshot = {
          ...this.snapshot,
          settings: { ...this.snapshot.settings, permissionMode: next.settings.permissionMode },
          portal: this.snapshot === beforeRead ? next.portal : this.snapshot.portal,
        };
        this.connectionDraft.syncPermissions();
        if (this.permissionMode === mode) return true;
      }
      this.rememberPermissionFailure(change, reason ?? t('couldntApplyPermissions'), !next);
      this.toast(this.permissionFailureText(!next), false, 'error', change.mode);
      return false;
    } finally {
      if (this.permissionChange === change) {
        this.permissionChange = undefined;
        this.changed();
      }
    }
  }
  private samePermissionScope(next: Snapshot) {
    return (
      this.snapshot?.deliveryScope === next.deliveryScope &&
      this.snapshot?.settings.endpoint === next.settings.endpoint &&
      this.snapshot?.settings.being === next.settings.being
    );
  }
  snapshot?: Snapshot;
  homeState?: HomeState;
  // Keep only display metadata across settings mounts, never the authorization URL.
  connectorAttempt?: {
    id: string;
    releaseId: string;
    name: string;
    connectionId?: string | null;
    result?: 'cancelled' | 'failed';
  };
  homeBusy?: HomeAction;
  rereading = false;
  feedback?: FeedbackEntry;
  openFeedback(entry: FeedbackEntry = { kind: 'client' }) {
    if (this.feedback) return;
    this.feedback = entry;
    this.changed();
  }
  closeFeedback = () => {
    this.feedback = undefined;
    this.changed();
  };
  refreshHome = () => {
    return this.api.home
      ?.refresh()
      .then((state) => this.updateHome(state))
      .catch(this.toastError);
  };
  private get homeChatScope() {
    const state = this.homeState;
    if (state?.desktopAccess !== 'home' || !state.chatBeingId || !state.accountId) return '';
    return `home:${historyEnvironment}${encodeURIComponent(state.accountId)}:${encodeURIComponent(state.chatBeingId)}`;
  }
  get homeOnly() {
    return this.homeState?.desktopAccess === 'locked' || this.homeState?.desktopAccess === 'home';
  }
  get permissionMode() {
    return this.snapshot
      ? (this.snapshot.settings.permissionMode ?? defaultPermissionMode)
      : 'supervised';
  }
  // Home chat can be connected while the account has no direct Being credential.
  get hasToken() {
    return !this.homeOnly && this.snapshot?.settings.hasToken === true;
  }
  get beingConnected() {
    return this.hasToken || !!this.homeChatScope;
  }
  chatBeingName?: string;
  private homeHeartName?: string;
  setHeartName(name: string) {
    if (this.homeChatScope) this.homeHeartName = name;
    else if (this.hasToken) this.chatBeingName = name;
    else return;
    this.changed();
  }
  get beingConnectionLabel() {
    if (!this.beingConnected) return commonText('disconnected');
    const labels: Record<string, string> = {
      online: commonText('connected'),
      connecting: t('connecting'),
      reconnecting: t('reconnecting'),
      offline: t('offline'),
      degraded: t('unstableConnection'),
    };
    return labels[this.connection] || t('checkingConnection');
  }
  private get currentBeingId() {
    return this.homeOnly ? this.homeState?.chatBeingId : this.snapshot?.settings.being;
  }
  get beingNameForCopy() {
    return beingNameForCopy(this.beingDisplayName, this.currentBeingId);
  }
  get beingDisplayName() {
    return resolveBeingDisplayName({
      homeOnly: this.homeOnly,
      id: this.currentBeingId,
      chatName: this.homeOnly ? this.homeHeartName : this.chatBeingName,
      townName: this.town?.displayName,
      profileName: this.homeState?.beingName,
    });
  }
  private updateHome(state: HomeState) {
    if (
      this.homeState?.revision !== undefined &&
      state.revision !== undefined &&
      state.revision <= this.homeState.revision
    )
      return;
    if (
      this.homeState?.sessionVersion !== undefined &&
      state.sessionVersion !== undefined &&
      state.sessionVersion < this.homeState.sessionVersion
    )
      return;
    const identityChanged =
      state.chatBeingId !== this.homeState?.chatBeingId ||
      state.accountId !== this.homeState?.accountId ||
      state.desktopAccess !== this.homeState?.desktopAccess ||
      state.sessionVersion !== this.homeState?.sessionVersion;
    const contextChanged =
      identityChanged || state.contextVersion !== this.homeState?.contextVersion;
    if (contextChanged) this.feedback = undefined;
    if (contextChanged || !state.authenticated) this.connectorAttempt = undefined;
    const previous = this.homeState;
    this.homeState = state;
    // The same state is delivered by subscription and by the IPC result. Notify once per failure.
    const notice = (!state.syncFailure && state.accessError) || state.error;
    const previousNotice = (!previous?.syncFailure && previous?.accessError) || previous?.error;
    if (notice && (notice !== previousNotice || state.contextVersion !== previous?.contextVersion))
      this.toastError(notice);
    else if (!notice && previousNotice && this.toastMessage === previousNotice) this.toast('');
    if (identityChanged) {
      this.resetPermissionContext();
      this.homeHeartName = undefined;
      this.chatBeingName = undefined;
      this.rereading = false;
      if (this.town) this.town.pairing.dispose();
      else this.kits.reset();
      this.chatConnectorTarget = undefined;
      this.chatReauthorizationIntents.clear();
    }
    if (identityChanged && this.snapshot) {
      this.closePlace();
      this.beingInfoOpen = false;
      this.closeClientSettings();
      this.applySnapshot(this.snapshot, true);
      void this.api
        .snapshot()
        .then((snapshot) => {
          if (
            this.homeState?.accountId === state.accountId &&
            this.homeState?.sessionVersion === state.sessionVersion &&
            this.homeState?.desktopAccess === state.desktopAccess
          )
            this.applySnapshot(snapshot);
        })
        .catch(this.toastError);
    } else this.changed();
  }
  async homeAction(action: HomeAction) {
    const home = this.api.home;
    if (!home || (this.homeBusy && action !== 'cancel-login')) return;
    if (action !== 'cancel-login') this.homeBusy = action;
    this.changed();
    try {
      this.updateHome(await home.action(action));
    } catch (error) {
      this.toastError(error);
    } finally {
      if (action !== 'cancel-login') this.homeBusy = undefined;
      this.changed();
    }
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
    if (HEART_MODELS_ENABLED && settings && this.hasToken) {
      void this.beingModel.refresh((path, init) =>
        beingModelRequest(settings.endpoint, path, init),
      );
    }
  };

  theme: 'light' | 'dark' = globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light';
  themePreferences: ThemePreferences = { mode: 'system', themes: {} };
  themeSaving = false;
  private readonly themes = new DesktopThemes(this);
  readonly editDesktopTheme = this.themes.editDesktopTheme;
  readonly changeDesktopTheme = this.themes.changeDesktopTheme;
  readonly setTheme = this.themes.setTheme;
  startup: 'loading' | 'ready' | 'error' = 'loading';
  view = 'chat';
  readonly work = new WorkModel((sceneId, text, guide) =>
    this.sendWorkChoice(sceneId, text, guide),
  );
  workLocation: PluginWorkLocation = { page: 'goals' };
  openWork = (
    taskId?: string,
    alongsideChat = false,
    resultId?: string,
    dispatchFailure?: WorkModel['dispatchFailure'],
  ) => {
    if (
      (taskId || resultId) &&
      this.view === 'work' &&
      this.work.views.deferNavigation(() =>
        this.openWork(taskId, alongsideChat, resultId, dispatchFailure),
      )
    )
      return;
    if (alongsideChat) this.chatSplitOpen = true;
    else if (this.view !== 'work') this.chatSplitOpen = this.work.chatSplitPreference ?? true;
    if (taskId || resultId || (alongsideChat && this.view !== 'work')) {
      this.workLocation = workLocation(taskId, resultId, alongsideChat);
      if (!this.plugins.workProvider) this.restoreWorkLocation();
      this.work.dispatchFailure = dispatchFailure;
      if (dispatchFailure) this.work.blockerItemId = '';
    }
    this.closeSubagentTasks();
    this.navigate('work');
  };
  focusWork = (location: PluginWorkLocation) => {
    if (this.view !== 'work' || !this.plugins.workProvider) return;
    const current = this.workLocation;
    if (
      location.page === current.page &&
      location.id === current.id &&
      location.taskId === current.taskId
    )
      return;
    this.workLocation = location;
    this.changed();
  };
  restoreWorkLocation = () => {
    this.work.configure(this.snapshot?.settings.endpoint || '');
    const { page, id, taskId } = this.workLocation;
    if (this.work.views.draft && page === 'goals' && !id) {
      if (this.view === 'work') void this.work.refresh();
      return;
    }
    if (page === 'goals') this.work.openGoals(id);
    else if (page === 'imports') void this.work.openImports();
    else if (page === 'results' && taskId) {
      if (id && workItemId.test(taskId)) this.work.openDelivery(taskId, id);
      else this.work.select(taskId, id);
    } else if (page === 'results' && id && isWorkProjectId(id))
      this.work.openProjectPanel('results', id);
    else if (id && (page === 'items' || page === 'sessions')) {
      this.work.projectId = '';
      this.work.filter = 'all';
      this.work.query = '';
      if (isWorkProjectId(id)) this.work.openProject(id);
      else this.work.select(id);
    } else {
      this.work.projectId = '';
      this.work.filter = 'all';
      this.work.query = '';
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
    this.post({
      type: 'beings:ui-examples-return',
      text,
      revision: new URL(this.chatSource || 'https://invalid').searchParams.get('revision'),
    });
  };
  chatSplitOpen = true;
  private dismissSidePanel?: () => void;
  get chatSplitVisible() {
    return this.chatSplitOpen && !this.dismissSidePanel;
  }
  get chatVisible() {
    return this.view === 'chat' || this.chatSplitVisible;
  }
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

  chatSource = '';
  chatHost?: ChatHost;
  localHistory = new LocalHistoryReader(
    () => this.chatSource,
    (data) => this.post(data),
  );
  chatLoading = false;
  chatHistoryScope: HistoryScope = 'all';
  chatHistoryScopeKnown = false;
  chatShowSbsMessages = false;
  chatSbsOrigin?: string;
  chatSbsPhase?: string;
  chatSbsSceneId?: string;
  chatSceneStatuses = new ChatSceneStatuses();
  chatSceneActivity: Record<string, ChatSceneActivity> = {};
  private readSceneReplies = new Set<string>();
  setChatSceneActivity(
    activity: Record<string, ChatSceneActivity>,
    outbox?: unknown,
    failedTasks?: unknown,
    sends?: Record<string, string>,
  ) {
    this.chatSceneStatuses.observe(activity, outbox, failedTasks);
    const endpoint = this.snapshot?.settings.endpoint;
    if (endpoint)
      void this.api
        .notifySceneActivity?.(endpoint, activity, ...(sends ? [sends] : []))
        .catch(() => {});
    for (const id of this.readSceneReplies)
      if (activity[id] !== 'done') this.readSceneReplies.delete(id);
    const current = this.snapshot?.chatScene?.scene_id;
    if (this.view === 'chat' && current && activity[current] === 'done')
      this.readSceneReplies.add(current);
    this.chatSceneActivity = Object.fromEntries(
      Object.entries(activity).filter(
        ([id, status]) => status !== 'done' || !this.readSceneReplies.has(id),
      ),
    );
    this.changed();
  }
  restoreChatSceneActivity(activity: Record<string, ChatSceneActivity>) {
    this.chatSceneStatuses.recover(activity);
    this.changed();
  }
  connection = '';
  sbsEnabled = true;
  sbsKnown = false;
  toastMessage = '';
  toastCopied = false;
  toastTone?: 'error';
  // A visible permission result can outlive its approval and retry action.
  private permissionToastMode?: PermissionMode;
  get hasPermissionToast() {
    return !!this.permissionToastMode;
  }
  get toastAction() {
    return this.hasPermissionToast ? this.permissionFailure?.action : undefined;
  }
  settingsOpen = false;
  subagentSettingsOpen = false;
  subagentTaskIds: string[] = [];
  subagentSelectedTaskId?: string;
  openSubagentTasks(taskIds: string[], selectedId?: string) {
    this.subagentTaskIds = taskIds;
    this.subagentSelectedTaskId = selectedId;
    this.changed();
  }
  closeSubagentTasks = () => {
    this.subagentTaskIds = [];
    this.changed();
  };
  subagentFromConnection = false;
  modelSettingsTarget: 'Heart' | 'subagent' = 'Heart';
  openSubagentSettings(fromConnection = false) {
    this.modelSettingsTarget = 'subagent';
    this.subagentFromConnection = fromConnection;
    if (fromConnection) this.settingsOpen = true;
    else {
      this.beginSettingsRoute('model');
      this.post({ type: 'beings:chat-action', action: 'close' });
    }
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
    if (!this.snapshot) throw new Error(t('connectABeingFirst'));
    const config = await this.api.subagentConfig();
    if (!config.provider?.trim() || !config.model?.trim())
      throw new Error(t('configureTheSubagentModelFirst'));
    const next = await this.api.save({ ...this.snapshot.settings, subagentEnabled: true });
    const persisted = await this.api.subagentConfig();
    if (persisted.enabled === false) throw new Error(t('couldntStartSubagentTryAgain'));
    this.applySnapshot(next, true);
  }
  clientSettingsOpen = false;
  leaveClientSettingsForShortcut?: (action: () => void) => void;
  settingsRoute: SettingsRoute = '';
  connectionSettingsSection: 'portal' | 'subagent' = 'portal';
  settingsForwardRoute: SettingsRoute = '';
  diagnosticsOpen = false;
  searchOpen = false;
  search = '';
  searchEntries: import('../../chat/history/conversation-search').SearchEntry[] = [];
  searchLoading = false;
  searchError = '';
  readingSize = 16;
  chatLayout = readChatLayout('beings:chat-layout');
  chatTopInset = 0;
  showReasoning = false;
  sceneCreationEnabled = false;
  hasChatSession(sceneId: string) {
    return !!this.snapshot?.chatSessions?.some((session) => session.scene_id === sceneId);
  }
  // IPC snapshots contain strings in the language that was active when they were sent.
  chatSceneTitle(id: string | undefined) {
    if (!id || !this.snapshot) return;
    const { chatScene, chatSessions } = this.snapshot;
    if (id === (chatSessions?.[0] ?? chatScene)?.scene_id) return sharedText('mainChat');
    const scene =
      id === chatScene?.scene_id ? chatScene : chatSessions?.find((row) => row.scene_id === id);
    return scene?.scene_meta.scene_label;
  }
  get canCreateChatScene(): boolean {
    return (
      this.sceneCreationEnabled && Boolean(this.hasToken && this.snapshot?.chatSessions?.length)
    );
  }
  chatHistoryLimit = DEFAULT_CHAT_HISTORY_LIMIT;
  readonly updates: ClientUpdates;
  portalAction: 'start' | 'stop' | 'restart' | 'force' | null = null;
  portalError = '';
  logsLoading = false;
  collectingLogs = false;
  private readonly portal = new PortalActions(this);
  readonly collectLogs = this.portal.collectLogs;
  readonly changePortal = this.portal.changePortal;
  readonly sharePortalLogs = this.portal.sharePortalLogs;
  clientStartup?: ClientStartup;
  notificationSettings?: NotificationSettings;
  notificationsBusy = false;
  notificationsError = '';
  startupBusy = false;
  clientError = '';
  private readonly systemSettings = systemSettings(this);
  readonly changeClientStartup = this.systemSettings.startup;
  readonly loadNotifications = this.systemSettings.loadNotifications;
  readonly changeNotifications = this.systemSettings.changeNotifications;
  readonly testNotification = this.systemSettings.testNotification;
  form?: SaveSettings;
  connectionFormRevision = 0;
  private readonly connectionDraft = new ConnectionDraft(this);
  readonly editForm = this.connectionDraft.editForm;
  readonly fillDefaults = this.connectionDraft.fillDefaults;
  readonly discardConnectionDraft = this.connectionDraft.discardConnectionDraft;
  readonly saveSettings = this.connectionDraft.saveSettings;
  get hasConnectionDraft() {
    return this.connectionDraft.dirty;
  }
  saving = false;
  formError = '';
  get portalNameHelp() {
    return this.connectionDraft.portalNameHelp;
  }
  private initializeRevision = 0;
  private toastTimer?: ReturnType<typeof setTimeout>;
  post = (data: unknown) => {
    const host = this.chatHost;
    if (host && this.chatSource === host.source && data && typeof data === 'object')
      host.send(data);
  };
  defineThemeWithBeing() {
    if (!this.chatSource || this.chatLoading) return;
    const source = this.chatSource;
    this.navigate('chat');
    requestAnimationFrame(() => {
      if (source === this.chatSource)
        this.post({
          type: 'beings:define-theme',
          revision: new URL(source).searchParams.get('revision'),
        });
    });
  }
  async draftWorkMessage(text: string, originSceneId?: string) {
    const source = this.chatSource;
    const currentSceneId = this.snapshot?.chatScene?.scene_id;
    const sceneId = originSceneId || currentSceneId || this.snapshot?.chatSessions?.[0]?.scene_id;
    if (!sceneId || !source || this.chatLoading)
      throw new Error(t('beingChatIsConnectingTryAgain'));
    if (sceneId !== currentSceneId) await this.changeChatSession('select', sceneId);
    if (source !== this.chatSource || sceneId !== this.snapshot?.chatScene?.scene_id)
      throw new Error(t('beingChatChangedAddTheDraft'));
    this.navigate('chat');
    this.workspace.compose({ text, sceneId, append: true });
  }
  async sendWorkChoice(sceneId: string, text: string, guide: string) {
    const host = this.chatHost;
    if (!host?.revision || host.source !== this.chatSource || this.chatLoading)
      throw new Error(t('beingChatIsConnectingTryAgain'));
    if (sceneId !== this.snapshot?.chatScene?.scene_id)
      await this.changeChatSession('select', sceneId, undefined, { keepView: true });
    if (
      host !== this.chatHost ||
      host.source !== this.chatSource ||
      sceneId !== this.snapshot?.chatScene?.scene_id ||
      !host.sendWorkChoice
    )
      throw new Error(t('workChoiceChatUnavailable'));
    await host.sendWorkChoice(sceneId, text, guide);
  }
  readonly workspace = new WorkspaceModel(
    (view) => this.navigate(view),
    (error) => this.toast(error),
    (data) => this.post(data),
    () => Boolean(this.chatSource),
  );
  readonly town?: TownModel;
  readonly kits: ToolLibrary;
  readonly plugins: PluginsModel;
  constructor(readonly api: DesktopAPI) {
    super();
    this.updates = new ClientUpdates(api, this.changed, this.toast);
    this.plugins = new PluginsModel(api?.plugins, this.navigate, {
      notice: (text) => this.toast(text),
      post: (message) => this.post(message),
      scene: () => this.snapshot?.chatScene?.scene_id || '',
      ready: () => Boolean(this.chatSource && !this.chatLoading),
      openWorkSource: (sceneId, seq) => this.changeChatSession('select', sceneId, seq),
      showChat: () => {
        if (this.view !== 'chat') {
          this.chatSplitOpen = true;
          this.changed();
        }
      },
    });
    if (TOWN_ENABLED) {
      this.town = new TownModel(
        api,
        this.toast,
        this.navigate,
        this.workspace.scenes,
        () => {
          this.navigate('chat');
          this.workspace.toggle(true);
        },
        (data) => this.post(data),
        () => this.changed(),
        () => Boolean(this.chatSource && !this.chatLoading),
        () => {
          if (this.settingsRoute !== 'town') this.beginSettingsRoute('town');
        },
      );
      this.town.plugins = this.plugins;
    }
    this.kits = this.town?.tools ?? new ToolLibrary(api, this.toast);
  }
  start() {
    void this.plugins.refresh();
    const cleanupWorkspace = this.workspace.start();
    if (!this.api) {
      this.startup = 'error';
      this.toast(t('openThisPageInBeing'));
      return () => {
        clearTimeout(this.toastTimer);
        cleanupWorkspace();
      };
    }
    try {
      this.chatHistoryLimit = chatHistoryLimit(
        Number(localStorage.getItem(CHAT_HISTORY_LIMIT_KEY)),
      );
      this.showReasoning = localStorage.getItem('beings:show-reasoning') === 'true';
      this.sceneCreationEnabled = localStorage.getItem('beings:scene-creation') === 'true';
      const size = Number(localStorage.getItem('beings:reading-size'));
      if (Number.isInteger(size) && size >= 13 && size <= 21) this.readingSize = size;
    } catch {
      /* Optional preference. */
    }
    const stopHome = this.api.home?.subscribe((state) => this.updateHome(state));
    const syncPluginContext = () => this.plugins.updateContext(hostPluginContext(this));
    const cleanups = [
      this.themes.start(),
      this.plugins.start(),
      this.subscribe(syncPluginContext),
      this.workspace.subscribe(syncPluginContext),
      cleanupWorkspace,
      () => stopHome?.(),
      // Connectors also use the local Kit installer when Town is unavailable.
      ...(this.town
        ? [this.town.subscribe(syncPluginContext), this.town.start()]
        : [() => this.kits.reset()]),
      this.api.onNotificationOpen(() => {
        if (this.startup === 'ready') void this.openNotification();
      }),
      this.sessions.start(),
      this.portal.start(),
      this.updates.start(),
    ];
    void this.initialize();
    return () => {
      ++this.initializeRevision;
      this.resetPermissionContext();
      this.connectionDraft.cancelDefaults();
      clearTimeout(this.toastTimer);
      cleanups.forEach((cleanup) => cleanup());
    };
  }
  async initialize() {
    const revision = ++this.initializeRevision;
    this.startup = 'loading';
    this.changed();
    try {
      // Paint the saved palette as soon as local IPC returns, even if Home is still loading.
      const appearance =
        this.api.desktopTheme?.() ??
        this.api.appearance().then((scheme) => ({ mode: scheme, themes: {}, scheme }));
      const [, state, home] = await Promise.all([
        appearance.then((theme) => {
          if (revision !== this.initializeRevision) return;
          this.theme = theme.scheme;
          this.themePreferences = theme;
          this.changed();
        }),
        this.api.snapshot(),
        this.api.home?.state(),
      ]);
      if (revision !== this.initializeRevision) return;
      if (home) this.updateHome(home);
      this.applySnapshot(state);
      this.startup = 'ready';
      await this.openNotification();
    } catch {
      if (revision === this.initializeRevision) this.startup = 'error';
    }
    this.changed();
  }
  toast = (error: unknown, copied = false, tone?: 'error', permissionMode?: PermissionMode) => {
    this.permissionToastMode = permissionMode;
    this.toastCopied = copied;
    this.toastTone = tone;
    this.toastMessage = error === '' ? '' : errorText(error);
    this.changed();
    clearTimeout(this.toastTimer);
    if (!this.toastMessage) return;
    this.toastTimer = setTimeout(() => {
      this.toastMessage = '';
      this.permissionToastMode = undefined;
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
    if (!this.town && view === 'plugin-library') return this.openPluginSettings();
    if (!canOpenView(view)) return;
    if (
      this.view === 'work' &&
      view !== 'work' &&
      view !== 'chat' &&
      this.work.views.deferNavigation(() => this.navigate(view, id))
    )
      return;
    // Chat links and settings entries use the same Portal surface.
    if (view === 'portal') {
      this.openPortalSettings();
      return;
    }
    if (view === 'plugin-library' && this.town) {
      view = 'kits';
      this.town.groveKind = 'plugin';
      this.town.pluginKind = 'town';
    }
    if (view === 'chat') {
      // An exclusive side panel leaves only the main pane available for chat.
      if (this.dismissSidePanel && this.view !== 'chat') this.closePlace();
      else this.revealChat();
      return;
    }
    this.view = view;
    this.workspace.enter(view);
    this.town?.show(view, id);
    this.changed();
  };
  chatRefresh?: { id: string; sceneId?: string };
  refreshChat = () => {
    if (!this.snapshot || !this.chatSource || this.chatLoading) return;
    // A completed reply can still be waiting for its history row. Keep its reader mounted.
    this.chatRefresh = { id: crypto.randomUUID(), sceneId: this.snapshot.chatScene?.scene_id };
    this.post({ type: 'beings:chat-refresh', id: this.chatRefresh.id });
    this.setSbsEnabled();
    this.post({ type: 'beings:sbs-request' });
  };
  applySnapshot(next: Snapshot, reload = false, origin: 'refresh' | 'selection' = 'refresh') {
    const hasToken = !this.homeOnly && next.settings.hasToken;
    if (this.homeOnly)
      next = {
        ...next,
        settings: { ...next.settings, endpoint: '', being: '', hasToken },
        portal: { phase: 'stopped', message: '', logs: [] },
        background: undefined,
        chatScene: undefined,
        chatSessions: [],
      };
    const homeScope = this.homeChatScope;
    this.work.configure(next.settings.endpoint);
    const sameConnection = this.samePermissionScope(next);
    const sameBeing = Boolean(this.chatSource && sameConnection);
    // Portal refreshes carry the endpoint's active scene, which can lag a window selection.
    // Explicit selections publish to the live runtime through ChatSessions instead.
    const selectedId = this.snapshot?.chatScene?.scene_id;
    if (
      sameBeing &&
      hasToken &&
      origin === 'refresh' &&
      next.chatSessions &&
      selectedId !== next.chatScene?.scene_id
    ) {
      const selected = next.chatSessions?.find((scene) => scene.scene_id === selectedId);
      if (selected) next = { ...next, chatScene: selected };
      else reload = true;
    }
    const sceneChanged = this.snapshot?.chatScene?.scene_id !== next.chatScene?.scene_id;
    const sameChat = sameBeing && !sceneChanged;
    const cachedReload = reload && next === this.snapshot;
    if (!hasToken || !sameConnection) this.resetPermissionContext();
    else if (sceneChanged) this.syncPermissionApproval();
    if (reload || sceneChanged) this.permissionSettingsOpen = false;
    if (!sameChat && this.feedback && this.feedback.kind !== 'client') this.feedback = undefined;
    if (!sameChat || reload) this.subagentTaskIds = [];
    if (reload || !hasToken || !sameBeing) this.portal.reset();
    reload ||= Boolean(this.snapshot && !sameBeing);
    if (!sameChat || reload) this.chatSbsSceneId = undefined;
    if (!sameBeing || !hasToken) this.chatBeingName = undefined;
    // SBS belongs to the Being, not the selected room. The existing bridge
    // only publishes changes, so a scene switch must retain its last status.
    if (!sameBeing || reload) {
      this.chatSbsOrigin = undefined;
      this.chatSbsPhase = undefined;
    }
    this.snapshot = next;
    this.connectionDraft.syncPermissions();
    const failure = this.permissionFailure;
    if (!cachedReload) {
      if ((failure?.mode ?? this.permissionToastMode) === this.permissionMode) {
        this.clearPermissionFailure();
      } else if (failure?.unverified) {
        // Replace only our visible toast, keeping its original expiry and any newer notification.
        this.rememberPermissionFailure(failure, failure.reason, false);
        if (this.permissionToastMode) this.toastMessage = this.permissionFailureText(false);
      }
    }
    this.workspace.snapshot(next);
    const hasChat = Boolean(hasToken || homeScope);
    const replaceConversation = !hasChat || !this.chatSource || reload;
    if (replaceConversation) {
      this.chatRefresh = undefined;
      this.sessions.reset();
      this.localHistory.clear();
      this.chatSceneStatuses = new ChatSceneStatuses();
      this.chatSceneActivity = {};
      this.readSceneReplies.clear();
      this.sbsKnown = false;
      this.chatLoading = hasChat;
      this.chatHistoryScopeKnown = false;
      // The previous account's matches must disappear before the next conversation loads.
      this.searchOpen = false;
      this.search = '';
      this.searchEntries = [];
      this.searchLoading = false;
      this.searchError = '';
    }
    if (hasChat && replaceConversation) {
      const mainSceneId = next.chatSessions?.[0]?.scene_id;
      if (!sameChat)
        this.chatHistoryScope =
          mainSceneId && next.chatScene && next.chatScene.scene_id !== mainSceneId
            ? 'current'
            : 'all';
      this.connection = 'connecting';
      this.chatSource = `beings://chat/?name=${encodeURIComponent(next.settings.being)}&history_scope=${encodeURIComponent(next.settings.endpoint)}&history_limit=${this.chatHistoryLimit}&scene_scope=${this.chatHistoryScope}&scene_strict=1&theme=${this.colorScheme}&revision=${crypto.randomUUID()}`;
      if (homeScope && !hasToken) {
        this.chatSource = `beings://chat/?name=${encodeURIComponent(this.beingDisplayName)}&history_scope=${encodeURIComponent(homeScope)}&history_limit=${this.chatHistoryLimit}&home_session=${this.homeState?.sessionVersion}&theme=${this.colorScheme}&revision=${crypto.randomUUID()}`;
      } else {
        if (next.deliveryScope)
          this.chatSource += '&delivery_scope=' + encodeURIComponent(next.deliveryScope);
        const cacheScope = chatCacheScope(
          next.settings.endpoint,
          this.homeState,
          next.settings.being,
        );
        if (cacheScope !== next.settings.endpoint)
          this.chatSource += `&chat_cache_scope=${encodeURIComponent(cacheScope)}`;
        if (next.chatScene)
          this.chatSource += `&main_scene_id=${encodeURIComponent(mainSceneId || next.chatScene.scene_id)}&scene_id=${encodeURIComponent(next.chatScene.scene_id)}&scene_label=${encodeURIComponent(next.chatScene.scene_meta.scene_label)}`;
      }
    }
    if (!hasChat) {
      this.chatSbsOrigin = undefined;
      this.chatSbsPhase = undefined;
      this.chatSource = '';
      this.connection = '';
    }
    this.changed();
  }
  frameLoaded() {
    // Replay changes made between session construction and bridge subscription.
    if (!this.chatLoading) {
      this.sessions.postCurrentSession();
      return;
    }
    this.chatLoading = false;
    this.search = '';
    this.searchEntries = [];
    this.workspace.frameLoaded();
    this.sessions.postCurrentSession();
    this.postAppearance();
    this.post({ type: 'beings:sbs-request' });
    if (this.chatSource) {
      const revision = new URL(this.chatSource).searchParams.get('revision');
      this.post({ type: 'beings:scene-sbs-request', revision });
      this.post({ type: 'beings:history-scope-request', revision });
    }
    this.town?.updateLive();
    this.post({ type: 'beings:search-request', query: this.searchOpen ? this.search : '' });
    this.changed();
  }
  toggleSbs() {
    if (!this.hasToken || !this.sbsKnown || this.chatLoading) return;
    this.sbsKnown = false;
    this.post({ type: 'beings:sbs-toggle' });
    this.changed();
  }
  private readonly sessions = new ChatSessions(this);
  readonly changeChatSession = this.sessions.changeChatSession;
  readonly finishHistoryTarget = this.sessions.finishHistoryTarget;
  readonly returnToMainChat = this.sessions.returnToMainChat;
  get canReturnToMainChat() {
    return (this.view !== 'chat' && !this.chatSplitVisible) || !!this.sessions.mainChatTarget;
  }
  readonly setChatHistoryScope = this.sessions.setChatHistoryScope;
  readonly changeChatHistoryScope = this.sessions.changeChatHistoryScope;
  changeChatSbsVisibility(show: boolean) {
    const sceneId = this.snapshot?.chatScene?.scene_id;
    if (!this.chatSource || this.chatLoading || !sceneId || this.chatSbsSceneId !== sceneId) return;
    this.chatShowSbsMessages = show;
    this.changed();
    this.post({
      type: 'beings:scene-sbs',
      sceneId,
      show,
      revision: new URL(this.chatSource).searchParams.get('revision'),
    });
  }
  setSbsEnabled(enabled?: boolean) {
    if (typeof enabled === 'boolean') this.sbsEnabled = enabled;
    this.sbsKnown = typeof enabled === 'boolean';
    this.changed();
  }
  get colorScheme() {
    return renderedColorScheme(this.theme);
  }
  get desktopPalette() {
    return this.themes.palette;
  }
  postAppearance() {
    this.post({ type: 'beings:chat-top-inset', value: this.chatTopInset });
    this.themes.postThemeAppearance();
    this.post({ type: 'beings:reading', size: this.readingSize });
    this.post({ type: 'beings:reasoning-display', show: this.showReasoning });
    if (this.chatSource)
      this.post({
        type: 'beings:history-limit',
        limit: this.chatHistoryLimit,
        revision: new URL(this.chatSource).searchParams.get('revision'),
      });
  }
  setChatHistoryLimit(limit: number) {
    if (!validChatHistoryLimit(limit)) return;
    try {
      localStorage.setItem(CHAT_HISTORY_LIMIT_KEY, String(limit));
    } catch {
      this.toast(t('couldntSaveChatHistorySettingsTry'));
      return;
    }
    this.chatHistoryLimit = limit;
    this.postAppearance();
    this.changed();
    this.toast(t('historyLimitSavedForFutureLoads'));
  }
  toggleTheme() {
    return this.setTheme(this.colorScheme === 'light' ? 'dark' : 'light');
  }
  setChatLayout(layout: ChatLayout) {
    try {
      localStorage.setItem('beings:chat-layout', layout);
    } catch {
      this.toast(commonText('messageLayoutSaveFailed'));
      return;
    }
    this.chatLayout = layout;
    this.changed();
  }
  setShowReasoning(show: boolean) {
    try {
      localStorage.setItem('beings:show-reasoning', String(show));
    } catch {
      this.toast(t('couldntSaveReasoningSettingsTryAgain'));
      return;
    }
    this.showReasoning = show;
    this.post({ type: 'beings:reasoning-display', show });
    this.changed();
  }
  setSceneCreationEnabled(enabled: boolean) {
    try {
      localStorage.setItem('beings:scene-creation', String(enabled));
    } catch {
      this.toast(t('couldntSaveNewChatSettingsTry'));
      return;
    }
    this.sceneCreationEnabled = enabled;
    this.changed();
  }
  setReadingSize(size: number) {
    this.readingSize = size;
    this.postAppearance();
    this.changed();
    try {
      localStorage.setItem('beings:reading-size', String(size));
    } catch {
      /* Optional preference. */
    }
  }
  openSearch() {
    if (!this.chatSource) return;
    this.searchOpen = true;
    this.changed();
  }
  closeSearch() {
    if (!this.searchOpen) return;
    this.searchOpen = false;
    this.searchEntries = [];
    this.searchLoading = false;
    this.searchError = '';
    // Cancel the scan but keep the query for reopening and the chat-side index for jumps.
    this.post({ type: 'beings:search-request', query: '' });
    this.changed();
  }
  chatAction(action: string) {
    this.clientSettingsOpen = false;
    this.settingsRoute = '';
    this.settingsForwardRoute = '';
    this.navigate('chat');
    this.post({ type: 'beings:chat-action', action });
  }
  private beginSettingsRoute(route: SettingsRoute) {
    this.settingsRoute = route;
    this.settingsForwardRoute = '';
    this.clientSettingsOpen = false;
    this.changed();
  }
  openConnectionSettings(section: 'portal' | 'subagent') {
    if (section === 'portal') {
      this.openPortalSettings(true);
      return;
    }
    this.connectionSettingsSection = section;
    this.beginSettingsRoute('connection');
    this.connectionDraft.showSettings();
  }
  openTownSettings() {
    if (!this.town) return;
    this.beginSettingsRoute('town');
    void this.town.pairing.show();
  }
  openModelSettings() {
    this.beginSettingsRoute('model');
    this.subagentFromConnection = false;
    this.modelSettingsTarget = 'Heart';
    this.subagentSettingsOpen = true;
    this.changed();
  }
  openPluginSettings() {
    this.beginSettingsRoute('plugins');
  }
  chatConnectorTarget?: {
    kit: HomeConnectorCatalogItem;
    reauthorization?: ChatReauthorizationTarget;
  };
  readonly chatReauthorizationIntents = new Map<string, ChatReauthorizationIntent>();
  openAppSettings(kit?: HomeConnectorCatalogItem, reauthorization?: ChatReauthorizationTarget) {
    this.chatConnectorTarget = kit && { kit, reauthorization };
    this.beginSettingsRoute('apps');
  }
  openWorkAgentSettings() {
    this.beginSettingsRoute('work-agents');
  }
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
        this.post({
          type: 'beings:floating-composer-open',
          name,
          revision: new URL(source).searchParams.get('revision'),
        });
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
      this.beginSettingsRoute('portal');
      this.connectionDraft.showSettings();
      return;
    }
    if (this.settingsRoute === 'portal' && this.settingsOpen) {
      this.settingsOpen = false;
      this.connectionDraft.cancelDefaults();
    }
    this.beginSettingsRoute('portal');
  }
  openDiagnostics() {
    this.beginSettingsRoute('diagnostics');
    this.diagnosticsOpen = true;
    this.changed();
  }
  dismissSettingsRoute = () => {
    this.settingsRoute = '';
    this.settingsForwardRoute = '';
    this.changed();
  };
  returnToClientSettings = () => {
    const route = this.settingsRoute;
    if (!route) return;
    this.settingsRoute = '';
    this.settingsForwardRoute = route;
    if (this.settingsOpen || route === 'connection') {
      this.settingsOpen = false;
      this.connectionDraft.cancelDefaults();
    }
    this.diagnosticsOpen = false;
    this.subagentSettingsOpen = false;
    if (route === 'model') this.post({ type: 'beings:chat-action', action: 'close' });
    void this.openClientSettings(true);
  };
  forwardSettingsRoute = () => {
    const route = this.settingsForwardRoute;
    if (!route) return;
    if (route === 'connection') this.openConnectionSettings(this.connectionSettingsSection);
    else if (route === 'town') this.openTownSettings();
    else if (route === 'model') this.openModelSettings();
    else if (route === 'portal') this.openPortalSettings();
    else if (route === 'diagnostics') this.openDiagnostics();
    else if (route === 'plugins') this.openPluginSettings();
    else if (route === 'apps') this.openAppSettings();
    else if (route === 'work-agents') this.openWorkAgentSettings();
  };
  closeClientSettings = () => {
    this.closeSettings();
    this.subagentSettingsOpen = false;
    this.subagentFromConnection = false;
    this.diagnosticsOpen = false;
    this.clientSettingsOpen = false;
    this.settingsRoute = '';
    this.settingsForwardRoute = '';
    this.changed();
  };
  private revealChat() {
    const scene = this.snapshot?.chatScene?.scene_id;
    if (scene && this.chatSceneActivity[scene] === 'done') {
      this.readSceneReplies.add(scene);
      delete this.chatSceneActivity[scene];
    }
    this.chatSplitOpen = true;
    this.changed();
  }
  openChatFromRail(closePluginPanel: () => void) {
    if (!this.chatVisible) return void this.returnToMainChat();
    this.showChatPage(() => {
      this.beingInfoOpen = false;
      this.plugins.closeSidebar();
      this.dismissSidePanel?.();
      closePluginPanel();
    });
  }
  closePlace = () => this.showChatPage();
  private showChatPage(beforeReveal?: () => void) {
    if (
      this.view === 'work' &&
      this.work.views.deferNavigation(() => this.showChatPage(beforeReveal))
    )
      return;
    beforeReveal?.();
    if (this.view === 'chat') return this.revealChat();
    this.settingsRoute = '';
    this.settingsForwardRoute = '';
    this.view = 'chat';
    this.workspace.enter('chat');
    this.town?.show('chat');
    this.revealChat();
  }
  returnFromPlace = () => {
    if (this.settingsRoute === 'portal') this.returnToClientSettings();
    else this.town?.returnToSource();
  };
  forwardFromPlace = () => {
    this.town?.forwardToDestination();
  };
  async openClientSettings(preserveHistory = false) {
    this.settingsRoute = '';
    if (!preserveHistory) this.settingsForwardRoute = '';
    this.clientSettingsOpen = true;
    this.changed();
    void this.loadNotifications();
    await this.systemSettings.startup();
  }
  private async openNotification() {
    const revision = this.initializeRevision;
    await this.run(async () => {
      const target = await this.api.takeNotificationTarget();
      if (!target || revision !== this.initializeRevision) return;
      if (target.channel !== 'scenes') {
        if (!this.town) return;
        if (target.channel === 'mail') this.town.tabs.mail = 'inbox';
        if (target.channel === 'firesides') {
          if (target.firesideId) this.town.selectedRing = target.firesideId;
          this.town.ringSearch = '';
        }
      }
      this.closeClientSettings();
      this.closeSettings();
      this.diagnosticsOpen = false;
      this.closeSearch();
      if (target.channel === 'scenes') {
        if (target.endpoint !== this.snapshot?.settings.endpoint) return;
        const failure = target.failedRun;
        if (failure) {
          if ('itemId' in failure) this.openWork(failure.itemId, false, undefined, failure);
          else this.openWork(failure.taskId, false, failure.resultId);
          return;
        }
        await this.changeChatSession('select', target.sceneId);
        this.navigate('chat');
        return;
      }
      // Open the normal group page, with its room list and selected group.
      // directId is reserved for content links and bypasses that page.
      this.navigate(target.channel);
    });
  }
  closeSettings() {
    this.connectionDraft.close();
    this.settingsOpen = false;
    this.settingsRoute = '';
    this.settingsForwardRoute = '';
    this.changed();
  }
}
