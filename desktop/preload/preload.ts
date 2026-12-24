import { t } from './locales';
import { localeRuntime, locale } from '../shared/i18n';
import { invoke, subscribe } from './ipc';
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { DesktopAPI } from '../shared/types';
import {
  homeConnectorIcon,
  CONNECTOR_NETWORK_ROUTES,
  type ConnectorOperation,
  type HomeConnectorAPI,
  connectorListQuery,
  connectorNetworkPath,
  homeKitBundlePath,
} from '../shared/home/api';

// Most resource names match the public API directly. Map the remaining wire names here.
type ConnectorRequests = Pick<HomeConnectorAPI, ConnectorOperation & keyof HomeConnectorAPI> & {
  'app-detail': HomeConnectorAPI['appDetail'];
  'legacy-catalog': HomeConnectorAPI['catalog'];
  'local-kit-bundle': () => Promise<Uint8Array>;
  'local-kit-history': HomeConnectorAPI['localKitHistory'];
  'report-local-kit-history': HomeConnectorAPI['reportLocalKitHistory'];
  'remove-account': HomeConnectorAPI['removeAccount'];
  'set-tool': HomeConnectorAPI['setTool'];
  'being-access': HomeConnectorAPI['setBeingAccess'];
  'get-being-access': HomeConnectorAPI['beingAccess'];
};

function connectorRequest<K extends ConnectorOperation>(
  operation: K,
  ids?: string[],
  input?: object,
): ReturnType<ConnectorRequests[K]>;
async function connectorRequest(
  operation: ConnectorOperation,
  ids: string[] = [],
  input?: object,
): Promise<unknown> {
  const key = await invoke('beings:home-connector-network-key');
  const { method } = CONNECTOR_NETWORK_ROUTES[operation];
  const url = new URL(`beings://desktop${connectorNetworkPath(operation, ids)}`);
  if (input instanceof URLSearchParams) url.search = input.toString();
  const response = await fetch(url.href, {
    method,
    credentials: 'omit',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'X-Connector-Access': key },
    body: method === 'GET' ? undefined : JSON.stringify(input),
  });
  if (operation === 'local-kit-bundle' && response.ok)
    return new Uint8Array(await response.arrayBuffer());
  const body = await response.text();
  if (operation === 'catalog' && [404, 405].includes(response.status))
    return connectorRequest('legacy-catalog', ids, input);
  const message = response.headers.get('X-Connector-Error');
  if (operation === 'lifecycle' && response.status === 409 && message)
    return { accepted: false, message: decodeURIComponent(message) };
  if (message && !response.ok) throw new Error(decodeURIComponent(message));
  if (response.status === 204) return operation === 'lifecycle' ? { accepted: true } : undefined;
  if (!body.trim())
    throw new Error(
      response.ok
        ? t('theConnectorReturnedAnEmptyResponse')
        : t('connectorRequestFailedHttpStatus', { status: response.status }),
    );
  let value: { error?: unknown };
  try {
    value = JSON.parse(body);
  } catch {
    throw new Error(t('theConnectorReturnedAnInvalidResponse'));
  }
  if (!response.ok)
    throw new Error(
      typeof value?.error === 'string'
        ? value.error
        : t('connectorRequestFailedHttpStatus', { status: response.status }),
    );
  if (operation === 'lifecycle') return { accepted: true };
  if (operation === 'catalog' || operation === 'legacy-catalog') {
    const page = value as import('../shared/home/api').HomeConnectorCatalogPage;
    if (!page || !Array.isArray(page.items)) throw new Error(t('invalidAppCatalogResponse'));
    return {
      ...page,
      items: page.items.map((item) => ({ ...item, icon_url: homeConnectorIcon(item.icon_url) })),
    };
  }
  if (operation === 'app-detail') {
    const detail = value as import('../shared/home/api').HomeAppDetail;
    if (
      !detail?.app ||
      !['cloud_connector', 'local_kit'].includes(detail.kind) ||
      (detail.kind === 'local_kit'
        ? !detail.local_kit || !Array.isArray(detail.local_kit.tools)
        : !detail.connector ||
          !Array.isArray(detail.connector.accounts) ||
          !Array.isArray(detail.connector.methods))
    )
      throw new Error(t('invalidAppDetailsResponse'));
    detail.app.icon_url = homeConnectorIcon(detail.app.icon_url);
    if (detail.kind === 'cloud_connector')
      detail.connector.icon_url = homeConnectorIcon(detail.connector.icon_url);
    return detail;
  }
  return value;
}

const api: DesktopAPI = {
  onWindowFullscreen: subscribe('beings:window-fullscreen'),
  locale,
  onLocaleChanged: (callback) =>
    subscribe('beings:locale-changed')((next) => {
      localeRuntime.adoptHost(next);
      callback(next.active, next);
    }),
  confirmationPending: () => invoke('beings:confirmation-pending'),
  answerConfirmation: (id, answer) => invoke('beings:confirmation-answer', id, answer),
  onConfirmationChanged: subscribe('beings:confirmation-changed'),
  home: {
    connectorResources: {
      context: () => invoke('beings:home-connector-context'),
      access: () => invoke('beings:home-connector-network-key'),
    },
    connectors: {
      catalog: (query = {}) =>
        connectorRequest('catalog', [], connectorListQuery('catalog', query)),
      localKitHistory: (after) =>
        connectorRequest(
          'local-kit-history',
          [],
          connectorListQuery('local-kit-history', { after }),
        ),
      reportLocalKitHistory: (input) => connectorRequest('report-local-kit-history', [], input),
      installations: (after) =>
        connectorRequest('installations', [], connectorListQuery('installations', { after })),
      installation: (installationId) => connectorRequest('installation', [installationId]),
      removeAccount: (releaseId, connectionId) =>
        connectorRequest('remove-account', [releaseId, connectionId]),
      appDetail: (releaseId) => connectorRequest('app-detail', [releaseId]),
      detail: async (releaseId) => {
        const detail = await connectorRequest('app-detail', [releaseId]);
        if (detail.kind !== 'cloud_connector')
          throw new Error(t('localKitsDontSupportCloudConnections'));
        return detail.connector;
      },
      preview: (releaseId, input) => connectorRequest('preview', [releaseId], input),
      confirm: (intentId, { adopt, values }) =>
        connectorRequest('confirm', [intentId], {
          adopt,
          ...(values && Object.keys(values).length ? { values } : {}),
        }),
      state: (intentId) => connectorRequest('state', [intentId]),
      advance: (intentId) => connectorRequest('advance', [intentId]),
      cancel: (intentId) => connectorRequest('cancel', [intentId]),
      openAuthorization: (url) => invoke('beings:home-connector-open', url),
      tools: (installationId) => connectorRequest('tools', [installationId]),
      setTool: (installationId, input) => connectorRequest('set-tool', [installationId], input),
      setBeingAccess: (installationId, enabled, expectedRevision) =>
        connectorRequest('being-access', [installationId], {
          enabled,
          expected_revision: expectedRevision,
        }),
      beingAccess: (installationId) => connectorRequest('get-being-access', [installationId]),
      lifecycle: (installationId, action, expectedRevision, requestId = crypto.randomUUID()) =>
        connectorRequest('lifecycle', [installationId], {
          action,
          expected_revision: expectedRevision,
          request_id: requestId,
        }),
    },
    files: {
      list: (path) => invoke('beings:home-files-list', path),
      preview: (path) => invoke('beings:home-files-preview', path),
      download: (path, reveal) => invoke('beings:home-files-download', path, reveal),
    },
    state: () => invoke('beings:home-state'),
    refresh: () => invoke('beings:home-refresh'),
    refreshComputer: () => invoke('beings:home-refresh-computer'),
    action: (action) => invoke('beings:home-action', action),
    bounds: (bounds) => invoke('beings:home-bounds', bounds),
    preview: () => invoke('beings:home-preview'),
    onExpand: subscribe('beings:home-expand'),
    subscribe: subscribe('beings:home-state'),
  },
  dshPlugins: {
    onModelNotice: subscribe('beings:dsh-model-notice'),
    reportFailures: (failures) => invoke('beings:dsh-activation-failures', failures),
    state: () => invoke('beings:dsh-state'),
    install: (source) => invoke('beings:dsh-install', source),
    enable: (id, enabled) => invoke('beings:dsh-enable', id, enabled),
    remove: (id) => invoke('beings:dsh-remove', id),
    configure: (id, config) => invoke('beings:dsh-configure', id, config),
  },
  checkLocalFiles: (paths) => invoke('beings:local-files-check', paths),
  revealLocalFile: (path) => invoke('beings:local-file-reveal', path),
  previewLocalFile: (path) => invoke('beings:local-file-preview', path),
  releaseLocalFilePreview: (id) => invoke('beings:local-file-release', id),
  downloadDirectory: (change) => invoke('beings:download-directory', change === true),
  registerAttachmentSource: (file) =>
    invoke('beings:attachment-source', webUtils.getPathForFile(file)),
  openSkydive:
    process.platform === 'darwin' || process.platform === 'win32'
      ? (scope) => invoke('beings:open-skydive', scope)
      : undefined,
  localApps: () => invoke('beings:local-apps'),
  associateApp: (entry) => invoke('beings:associate-app', entry),
  unlinkApp: (id) => invoke('beings:unlink-app', id),
  plugins: {
    setIcon: (id, view, icon) => invoke('beings:plugins-icon', id, view, icon),
    setPlacement: (id, view, placement) => invoke('beings:plugins-placement', id, view, placement),
    openWindow: (id, view, command) => invoke('beings:plugins-window-open', id, view, command),
    replyHostRequest: (id, value, error) => invoke('beings:plugins-host-reply', id, value, error),
    onHostRequest: subscribe('beings:plugin-host-request'),
    list: () => invoke('beings:plugins-list'),
    importLocal: () => invoke('beings:plugins-import'),
    installGrove: (id) => invoke('beings:plugins-install', id),
    setSidebarSlotVisible: (id, slot, visible) =>
      invoke('beings:plugins-sidebar-slot-visible', id, slot, visible),
    setEnabled: (id, enabled) => invoke('beings:plugins-enable', id, enabled),
    remove: (id) => invoke('beings:plugins-remove', id),
    open: (id, view, command, slot) => invoke('beings:plugins-open', id, view, command, slot),
    updateContext: (context) => invoke('beings:plugins-context', context),
    close: (token) => invoke('beings:plugins-close', token),
    call: (token, method, value) => invoke('beings:plugins-call', token, method, value),
    onEvent: subscribe('beings:plugin-event'),
  },
  platform: process.platform,
  changeChatSession: (operation, value, endpoint, removalVersion) =>
    invoke('beings:chat-session', operation, value, endpoint, removalVersion),
  language: (preference) => invoke('beings:language', preference),
  clientStartup: (enabled) => invoke('beings:client-startup', enabled),
  notifications: (patch) => invoke('beings:notifications', patch),
  testNotification: () => invoke('beings:notification-test'),
  notifySceneActivity: (endpoint, activity) =>
    invoke('beings:scene-notification', endpoint, activity),
  takeNotificationTarget: () => invoke('beings:notification-target'),
  onNotificationOpen: subscribe('beings:notification-open'),
  quit: () => invoke('beings:quit'),
  browserState: () => invoke('beings:browser-state'),
  openBrowser: (url) => invoke('beings:browser-open', url),
  copyText: (text) => invoke('beings:clipboard-copy', text),
  copyImage: (data, mime) => invoke('beings:clipboard-image', data, mime),
  editChat: (command) => invoke('beings:chat-edit', command),
  editSelection: (command) => invoke('beings:selection-edit', command),
  floatingComposer: (enabled) => invoke('beings:floating-composer', enabled),
  layoutFloatingComposer: (expanded, height) =>
    invoke('beings:floating-composer-layout', expanded, height),
  moveFloatingComposer: (dx, dy) => invoke('beings:floating-composer-move', dx, dy),
  showFloatingComposerChat: () => invoke('beings:floating-composer-show-chat'),
  onFloatingComposerPlacement: subscribe('beings:floating-composer-placement'),
  onFloatingComposerClosed: subscribe('beings:floating-composer-closed'),
  browserAction: (action) => invoke('beings:browser-action', action),
  browserBounds: (bounds) => invoke('beings:browser-bounds', bounds),
  onBrowser: subscribe('beings:browser-state'),
  checkUpdates: (channel) => invoke('beings:check-updates', channel),
  downloadUpdate: (expectedVersion) => invoke('beings:download-update', expectedVersion),
  installUpdate: () => invoke('beings:install-update'),
  cancelUpdate: () => invoke('beings:cancel-update'),
  updateState: () => invoke('beings:update-state'),
  onUpdate: subscribe('beings:update-state'),
  appearance: (theme) => invoke('beings:appearance', theme),
  desktopTheme: (change) => invoke('beings:desktop-theme', change),
  exportDesktopTheme: (variant, palette) => invoke('beings:export-desktop-theme', variant, palette),
  town: (query) => invoke('beings:town', query),
  townLive: () => invoke('beings:town-live'),
  reconnectTown: () => invoke('beings:town-reconnect'),
  townSendReview: true,
  pendingTownPosts: (sender, dismissId) => invoke('beings:town-pending', sender, dismissId),
  sendTown: (input, sender) => invoke('beings:town-send', input, sender),
  onTownLive: subscribe('beings:town-live'),
  townAuth: () => invoke('beings:town-auth'),
  pairTown: (input) => invoke('beings:town-pair', input),
  autoPairTown: (input) => invoke('beings:town-auto-pair', input),
  cancelTownPair: (requestId) => invoke('beings:town-pair-cancel', requestId),
  saveTownToken: (token) => invoke('beings:town-token', token),
  localToolPermissions: (kind) => invoke('beings:local-tools', kind),
  setLocalToolEnabled: (kind, id, revision, enabled, tools) =>
    invoke('beings:set-local-tool', kind, id, revision, enabled, tools),
  localKits: () => invoke('beings:kits'),
  deleteKit: (name) => invoke('beings:kit-delete', name),
  importKit: () => invoke('beings:kit-import'),
  prepareKit: async (id, releaseId) => {
    if (!releaseId) return invoke('beings:kit-prepare', id);
    const detail = await connectorRequest('app-detail', [releaseId]);
    if (
      detail.kind !== 'local_kit' ||
      detail.app.release_id !== releaseId ||
      detail.local_kit.source_id !== id ||
      detail.local_kit.installer !== 'desktop_legacy'
    )
      throw new Error(t('kitSourceMismatch'));
    if (detail.app.availability !== 'listed' || !detail.local_kit.bundle)
      throw new Error(detail.app.unavailable_reason || t('kitInstallerMissing'));
    homeKitBundlePath(releaseId, detail.local_kit.bundle);
    const archive = await connectorRequest('local-kit-bundle', [
      releaseId,
      detail.local_kit.bundle.sha256,
    ]);
    return invoke('beings:kit-prepare-home', { sourceId: id, releaseId, archive });
  },
  installKit: (input) => invoke('beings:kit-install', input),
  discardKit: (ticket) => invoke('beings:kit-discard', ticket),
  openKits: () => invoke('beings:kits-open'),
  openTownLink: (route) => invoke('beings:town-open', route),
  snapshot: () => invoke('beings:snapshot'),
  save: async (input) => {
    if (input.subagentInherit === undefined && !input.subagentSetup)
      return invoke('beings:save', input);
    const { key, url, body } = await invoke('beings:subagent-network-prepare', input);
    const response = await fetch(url, {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-Subagent-Access': key },
      body,
    });
    // DevTools retains the original response; the form displays the safe summary.
    if (response.headers.has('X-Subagent-Error')) {
      await response.arrayBuffer();
      throw new Error(decodeURIComponent(response.headers.get('X-Subagent-Error')!));
    }
    if (!response.ok) {
      const value = await response.json();
      throw new Error(
        value.error || t('subagentSetupFailedHttpStatus', { status: response.status }),
      );
    }
    await response.arrayBuffer();
    return invoke('beings:subagent-network-result', key);
  },
  onDeviceNotice: subscribe('beings:device-notice'),
  onDeviceDraft: subscribe('beings:device-draft'),
  answerDeviceDraft: (id, accepted) => invoke('beings:answer-device-draft', id, accepted),
  nativeDeviceStep: (id, step) => invoke('beings:native-device-step', id, step),
  requestRecording: (id, action) => invoke('beings:request-recording', id, action),
  finishRecording: (id, bytes) => invoke('beings:finish-recording', id, bytes),
  accessMode: () => invoke('beings:access-mode'),
  changeAccessMode: (scope, revision, full, approval) =>
    invoke('beings:change-access-mode', scope, revision, full, approval),
  onAccessModeChanged: subscribe('beings:access-mode-changed'),
  devicePermissions: () => invoke('beings:device-permissions'),
  changeDevicePermission: (scope, revision, change) =>
    invoke('beings:change-device-permission', scope, revision, change),
  selectTaskWorkspace: (id) => invoke('beings:select-task-workspace', id),
  selectWorkspace: () => invoke('beings:select-workspace'),
  workspacePermission: () => invoke('beings:workspace-permission'),
  localFilePermissions: (pick) => invoke('beings:local-file-permissions', pick),
  onWorkspaceFiles: (id, revision, accept) => {
    // Only native drops and picker selections on the registered folder can mint a copy.
    // The page gets a single-use action, never a source path or a general file reader.
    let active = true;
    const receive = (event: Event) => {
      const target = event.target;
      if (!event.isTrusted || !(target instanceof Element)) return;
      const zone = target.closest<HTMLElement>('[data-workspace-import]');
      if (zone?.dataset.workspaceImport !== id || zone.matches(':disabled, [disabled] *')) return;
      const input = target instanceof HTMLInputElement && target.type === 'file' ? target : null;
      const files = event instanceof DragEvent ? event.dataTransfer?.files : input?.files;
      if (!files?.length) return;
      event.preventDefault();
      const selected = Array.from(files, (file) => {
        const path = webUtils.getPathForFile(file);
        const source = { path, size: file.size, modified: file.lastModified };
        let used = false;
        return {
          name: file.name,
          async copy(): Promise<import('../shared/security').WorkspaceCopyResult> {
            if (!active || used || !path) return 'failed';
            used = true;
            return invoke('beings:import-workspace-file', id, revision, source);
          },
        };
      });
      if (input) input.value = '';
      accept(selected);
    };
    window.addEventListener('drop', receive, true);
    window.addEventListener('change', receive, true);
    return () => {
      active = false;
      window.removeEventListener('drop', receive, true);
      window.removeEventListener('change', receive, true);
    };
  },
  saveFileRule: (id, revision, rule) => invoke('beings:save-file-rule', id, revision, rule),
  setGrantBlocked: (id, revision, blocked) =>
    invoke('beings:set-grant-blocked', id, revision, blocked),
  savedFileGrants: () => invoke('beings:saved-file-grants'),
  revokeWorkGrant: (id) => invoke('beings:revoke-work-grant', id),
  revokeProjectGrant: (id) => invoke('beings:revoke-project-grant', id),
  revokeFileGrant: (id, revision) => invoke('beings:revoke-file-grant', id, revision),
  waitingPermissions: () => invoke('beings:waiting-permissions'),
  reviewPermission: (id, revision, copy) => invoke('beings:review-permission', id, revision, copy),
  toolApprovalPending: () => invoke('beings:tool-approval-pending'),
  answerToolApproval: (id, allowed) => invoke('beings:tool-approval-answer', id, allowed),
  prepareWorkSessionDirectory: (endpoint, sceneId, executor, projectId) =>
    invoke('beings:work-session-directory', endpoint, sceneId, executor, projectId),
  onWorkChanged: subscribe('beings:work-changed'),
  onChatSessionsChanged: subscribe('beings:chat-sessions-changed'),
  onWorkBlockersChanged: subscribe('beings:work-blockers-changed'),
  onToolApproval: subscribe('beings:tool-approval'),
  sceneTasks: () => invoke('beings:scene-tasks'),
  subagentTaskDetails: (endpoint, taskIds) =>
    invoke('beings:subagent-task-details', endpoint, taskIds),
  recentChatHistory: (endpoint) => invoke('beings:recent-chat-history', endpoint),
  onSceneTasks: subscribe('beings:scene-tasks'),
  subagentConfig: () => invoke('beings:subagent-config'),
  subagentStatus: () => invoke('beings:subagent-status'),
  choose: (kind) => invoke('beings:choose', kind),
  startPortal: () => invoke('beings:portal-start'),
  restartPortal: () => invoke('beings:portal-restart'),
  forceStartPortal: () => invoke('beings:portal-force-start'),
  connectionDefaults: (input) => invoke('beings:connection-defaults', input),
  stopPortal: () => invoke('beings:portal-stop'),
  computerPermissionStatus: () => invoke('beings:computer-permission-status'),
  onComputerPreview: subscribe('beings:computer-preview'),
  controlComputerPreview: (id, action) => invoke('beings:computer-preview-control', id, action),
  requestComputerPermission: (permission) =>
    invoke('beings:computer-permission-request', permission),
  openWorkspace: () => invoke('beings:workspace'),
  openLogs: () => invoke('beings:logs'),
  feedbackContext: () => invoke('beings:feedback-context'),
  captureFeedbackWindow: () => invoke('beings:feedback-window'),
  collectLogs: () => invoke('beings:collect-logs'),
  portalLogReference: () => invoke('beings:portal-log-reference'),
  clearClientCache: () => invoke('beings:clear-client-cache'),
  diagnostics: () => invoke('beings:diagnostics'),
  exportDiagnostics: () => invoke('beings:diagnostics-export'),
  onPortal: subscribe('beings:portal-state'),
};
if (process.isMainFrame) {
  if (process.argv.includes('--beings-plugin-window')) {
    const windowApi: import('../shared/plugins/manifest').PluginWindowAPI = {
      locale,
      onLocaleChanged: api.onLocaleChanged,
      info: () => ipcRenderer.invoke('beings:plugin-window', 'info'),
      open: () => ipcRenderer.invoke('beings:plugin-window', 'open'),
      close: (token) => ipcRenderer.invoke('beings:plugin-window', 'close', token),
      call: (token, method, value) =>
        ipcRenderer.invoke('beings:plugin-window', 'call', token, method, value),
      action: (action: string, value?: unknown) =>
        ipcRenderer.invoke('beings:plugin-window', 'action', action, value),
      onEvent: (callback) => api.plugins!.onEvent!(callback),
      onTheme: subscribe('beings:plugin-window-theme'),
    };
    contextBridge.exposeInMainWorld('beingsPluginWindow', windowApi);
  } else contextBridge.exposeInMainWorld('beings', api);
}
