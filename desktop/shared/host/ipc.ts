import type { HomeKitPreparation, HomeState } from '../home/api';
import type { ViewerEvent } from '../home/viewer';
import type { PluginEvent, PluginHostRequest } from '../plugins/manifest';
import type { ToolApprovalView } from '../security';
import type { SceneTaskSnapshot } from '../subagent/tasks';
import type { BrowserState, FloatingComposerPlacement } from './window';
import type { DesktopAPI, SaveSettings, Snapshot } from '../types';
import type { ComputerPreviewFrame, PortalState } from './portal';
import type { UpdateState } from './system';
import type { TownLiveState } from '../town/types';

type Desktop = Required<DesktopAPI>;
type Home = Required<Desktop['home']>;
type Plugins = Required<Desktop['plugins']>;

/** Trusted main-window requests. Only preload conversions need a different wire signature. */
export interface DesktopRequests {
  'beings:home-connector-network-key': Home['connectorResources']['access'];
  'beings:home-connector-context': Home['connectorResources']['context'];
  'beings:home-connector-open': Home['connectors']['openAuthorization'];
  'beings:home-files-list': Home['files']['list'];
  'beings:home-files-preview': Home['files']['preview'];
  'beings:home-files-download': Home['files']['download'];
  'beings:home-state': Home['state'];
  'beings:home-refresh': Home['refresh'];
  'beings:home-refresh-computer': Home['refreshComputer'];
  'beings:home-action': Home['action'];
  'beings:home-bounds': Home['bounds'];
  'beings:home-preview': Home['preview'];

  'beings:dsh-activation-failures': Desktop['dshPlugins']['reportFailures'];
  'beings:dsh-state': Desktop['dshPlugins']['state'];
  'beings:dsh-install': Desktop['dshPlugins']['install'];
  'beings:dsh-enable': Desktop['dshPlugins']['enable'];
  'beings:dsh-remove': Desktop['dshPlugins']['remove'];
  'beings:dsh-configure': Desktop['dshPlugins']['configure'];

  'beings:local-files-check': Desktop['checkLocalFiles'];
  'beings:local-file-reveal': Desktop['revealLocalFile'];
  'beings:local-file-preview': Desktop['previewLocalFile'];
  'beings:local-file-release': Desktop['releaseLocalFilePreview'];
  'beings:download-directory': Desktop['downloadDirectory'];
  'beings:attachment-source': (path: string) => ReturnType<Desktop['registerAttachmentSource']>;
  'beings:open-skydive': Desktop['openSkydive'];
  'beings:local-apps': Desktop['localApps'];
  'beings:associate-app': Desktop['associateApp'];
  'beings:unlink-app': Desktop['unlinkApp'];

  'beings:plugins-icon': Plugins['setIcon'];
  'beings:plugins-placement': Plugins['setPlacement'];
  'beings:plugins-window-open': Plugins['openWindow'];
  'beings:plugins-host-reply': Plugins['replyHostRequest'];
  'beings:plugins-list': Plugins['list'];
  'beings:plugins-import': Plugins['importLocal'];
  'beings:plugins-install': Plugins['installGrove'];
  'beings:plugins-sidebar-slot-visible': Plugins['setSidebarSlotVisible'];
  'beings:plugins-enable': Plugins['setEnabled'];
  'beings:plugins-remove': Plugins['remove'];
  'beings:plugins-open': Plugins['open'];
  'beings:plugins-context': Plugins['updateContext'];
  'beings:plugins-close': Plugins['close'];
  'beings:plugins-call': Plugins['call'];

  'beings:chat-session': Desktop['changeChatSession'];
  'beings:language': Desktop['language'];
  'beings:client-startup': Desktop['clientStartup'];
  'beings:notifications': Desktop['notifications'];
  'beings:notification-test': Desktop['testNotification'];
  'beings:scene-notification': Desktop['notifySceneActivity'];
  'beings:notification-target': Desktop['takeNotificationTarget'];
  'beings:quit': Desktop['quit'];
  'beings:browser-state': Desktop['browserState'];
  'beings:browser-open': Desktop['openBrowser'];
  'beings:clipboard-copy': Desktop['copyText'];
  'beings:clipboard-image': Desktop['copyImage'];
  'beings:chat-edit': Desktop['editChat'];
  'beings:selection-edit': Desktop['editSelection'];
  'beings:floating-composer': Desktop['floatingComposer'];
  'beings:floating-composer-layout': Desktop['layoutFloatingComposer'];
  'beings:floating-composer-move': Desktop['moveFloatingComposer'];
  'beings:floating-composer-show-chat': Desktop['showFloatingComposerChat'];
  'beings:browser-action': Desktop['browserAction'];
  'beings:browser-bounds': Desktop['browserBounds'];

  'beings:check-updates': Desktop['checkUpdates'];
  'beings:download-update': Desktop['downloadUpdate'];
  'beings:install-update': Desktop['installUpdate'];
  'beings:cancel-update': Desktop['cancelUpdate'];
  'beings:update-state': Desktop['updateState'];
  'beings:appearance': Desktop['appearance'];
  'beings:desktop-theme': Desktop['desktopTheme'];
  'beings:export-desktop-theme': Desktop['exportDesktopTheme'];

  'beings:town': Desktop['town'];
  'beings:town-live': Desktop['townLive'];
  'beings:town-reconnect': Desktop['reconnectTown'];
  'beings:town-pending': NonNullable<Desktop['pendingTownPosts']>;
  'beings:town-send': Desktop['sendTown'];
  'beings:town-auth': Desktop['townAuth'];
  'beings:town-pair': Desktop['pairTown'];
  'beings:town-auto-pair': Desktop['autoPairTown'];
  'beings:town-pair-cancel': Desktop['cancelTownPair'];
  'beings:town-token': Desktop['saveTownToken'];
  'beings:town-open': Desktop['openTownLink'];

  'beings:local-tools': Desktop['localToolPermissions'];
  'beings:set-local-tool': Desktop['setLocalToolEnabled'];
  'beings:kits': Desktop['localKits'];
  'beings:kit-delete': Desktop['deleteKit'];
  'beings:kit-import': Desktop['importKit'];
  'beings:kit-prepare': (id: string) => ReturnType<Desktop['prepareKit']>;
  'beings:kit-prepare-home': (
    input: Omit<HomeKitPreparation, 'detail'>,
  ) => ReturnType<Desktop['prepareKit']>;
  'beings:kit-install': Desktop['installKit'];
  'beings:kit-discard': Desktop['discardKit'];
  'beings:kits-open': Desktop['openKits'];

  'beings:snapshot': Desktop['snapshot'];
  'beings:save': Desktop['save'];
  'beings:subagent-network-prepare': (
    input: SaveSettings,
  ) => Promise<{ key: string; url: string; body: string }>;
  'beings:subagent-network-result': (key: string) => Promise<Snapshot>;

  'beings:confirmation-pending': Desktop['confirmationPending'];
  'beings:confirmation-answer': Desktop['answerConfirmation'];
  'beings:answer-device-draft': Desktop['answerDeviceDraft'];
  'beings:native-device-step': Desktop['nativeDeviceStep'];
  'beings:request-recording': Desktop['requestRecording'];
  'beings:finish-recording': Desktop['finishRecording'];
  'beings:access-mode': Desktop['accessMode'];
  'beings:change-access-mode': Desktop['changeAccessMode'];
  'beings:device-permissions': Desktop['devicePermissions'];
  'beings:change-device-permission': Desktop['changeDevicePermission'];
  'beings:select-task-workspace': Desktop['selectTaskWorkspace'];
  'beings:select-workspace': Desktop['selectWorkspace'];
  'beings:workspace-permission': Desktop['workspacePermission'];
  'beings:local-file-permissions': Desktop['localFilePermissions'];
  'beings:import-workspace-file': (
    id: string,
    revision: number,
    source: { path: string; size: number; modified: number },
  ) => Promise<import('../security').WorkspaceCopyResult>;
  'beings:save-file-rule': Desktop['saveFileRule'];
  'beings:set-grant-blocked': Desktop['setGrantBlocked'];
  'beings:saved-file-grants': Desktop['savedFileGrants'];
  'beings:revoke-work-grant': Desktop['revokeWorkGrant'];
  'beings:revoke-project-grant': Desktop['revokeProjectGrant'];
  'beings:revoke-file-grant': Desktop['revokeFileGrant'];
  'beings:waiting-permissions': Desktop['waitingPermissions'];
  'beings:review-permission': Desktop['reviewPermission'];
  'beings:tool-approval-pending': Desktop['toolApprovalPending'];
  'beings:tool-approval-answer': Desktop['answerToolApproval'];
  'beings:work-session-directory': Desktop['prepareWorkSessionDirectory'];
  'beings:scene-tasks': Desktop['sceneTasks'];
  'beings:subagent-task-details': Desktop['subagentTaskDetails'];
  'beings:recent-chat-history': Desktop['recentChatHistory'];
  'beings:subagent-config': Desktop['subagentConfig'];
  'beings:subagent-status': Desktop['subagentStatus'];

  'beings:choose': Desktop['choose'];
  'beings:portal-start': Desktop['startPortal'];
  'beings:portal-restart': Desktop['restartPortal'];
  'beings:portal-force-start': Desktop['forceStartPortal'];
  'beings:connection-defaults': Desktop['connectionDefaults'];
  'beings:portal-stop': Desktop['stopPortal'];
  'beings:computer-permission-status': Desktop['computerPermissionStatus'];
  'beings:computer-permission-request': Desktop['requestComputerPermission'];
  'beings:computer-preview-control': Desktop['controlComputerPreview'];

  'beings:workspace': Desktop['openWorkspace'];
  'beings:logs': Desktop['openLogs'];
  'beings:feedback-context': Desktop['feedbackContext'];
  'beings:feedback-window': Desktop['captureFeedbackWindow'];
  'beings:collect-logs': Desktop['collectLogs'];
  'beings:portal-log-reference': Desktop['portalLogReference'];
  'beings:clear-client-cache': Desktop['clearClientCache'];
  'beings:diagnostics': Desktop['diagnostics'];
  'beings:diagnostics-export': Desktop['exportDiagnostics'];
}

export type DesktopResult<K extends keyof DesktopRequests> = Awaited<
  ReturnType<DesktopRequests[K]>
>;

/** Main-to-preload notifications. Each tuple contains only the public payload. */
export interface DesktopEvents {
  'beings:device-notice': [notice: import('../devices').DeviceNotice];
  'beings:device-draft': [draft: import('../devices').DeviceDraft];
  'beings:locale-changed': [state: import('../i18n').HostLocale];
  'beings:browser-state': [state: BrowserState];
  'beings:confirmation-changed': [];
  'beings:computer-preview': [frame: ComputerPreviewFrame | null];
  'beings:chat-sessions-changed': [endpoint: string, open: boolean];
  'beings:dsh-model-notice': [message: string];
  'beings:floating-composer-closed': [];
  'beings:floating-composer-placement': [placement: FloatingComposerPlacement];
  'beings:home-expand': [];
  'beings:home-state': [state: HomeState];
  'beings:notification-open': [];
  'beings:plugin-event': [event: PluginEvent];
  'beings:plugin-host-request': [request: PluginHostRequest];
  'beings:plugin-window-theme': [theme: 'light' | 'dark'];
  'beings:portal-state': [state: PortalState];
  'beings:scene-tasks': [snapshot: SceneTaskSnapshot];
  'beings:tool-approval': [approval: ToolApprovalView | null];
  'beings:town-live': [state: TownLiveState];
  'beings:update-state': [state: UpdateState];
  'beings:window-fullscreen': [fullscreen: boolean];
  'beings:access-mode-changed': [];
  'beings:work-blockers-changed': [];
  'beings:work-changed': [endpoint: string];
  'home-viewer:event': [event: ViewerEvent];
}
