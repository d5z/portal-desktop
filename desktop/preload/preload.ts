import { subscribe } from './events';
import { needsNamedMedium } from '../shared/subagent-model';
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { DesktopAPI } from '../shared/types';
import { resolveHomeResource, CONNECTOR_NETWORK_ROUTES, type ConnectorOperation, connectorListQuery, connectorNetworkPath, homeKitBundlePath } from '../shared/home';

async function connectorRequest(operation: ConnectorOperation, ids: string[] = [], input?: object | URLSearchParams): Promise<any> {
  const key = await ipcRenderer.invoke('beings:home-connector-network-key');
  const { method } = CONNECTOR_NETWORK_ROUTES[operation];
  const url = new URL(`beings://desktop${connectorNetworkPath(operation, ids)}`);
  if (input instanceof URLSearchParams) url.search = input.toString();
  const response = await fetch(url.href, {
    method, credentials: 'omit', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'X-Connector-Access': key },
    body: method === 'GET' ? undefined : JSON.stringify(input),
  });
  if (operation === 'local-kit-bundle' && response.ok) return new Uint8Array(await response.arrayBuffer());
  const body = await response.text();
  if (operation === 'catalog' && [404, 405].includes(response.status)) return connectorRequest('legacy-catalog', ids, input);
  const message = response.headers.get('X-Connector-Error');
  if (operation === 'lifecycle' && response.status === 409 && message)
    return { accepted: false, message: decodeURIComponent(message) };
  if (message && !response.ok) throw new Error(decodeURIComponent(message));
  if (response.status === 204) return operation === 'lifecycle' ? { accepted: true } : undefined;
  if (!body.trim()) throw new Error(response.ok ? 'Connector 返回空响应。' : `Connector 请求失败（HTTP ${response.status}）。`);
  let value: { error?: unknown };
  try { value = JSON.parse(body); }
  catch { throw new Error('Connector 返回无效响应。'); }
  if (!response.ok) throw new Error(typeof value?.error === 'string' ? value.error : `Connector 请求失败（HTTP ${response.status}）。`);
  if (operation === 'lifecycle') return { accepted: true };
  const icon = (url: string | null | undefined) => {
    if (!url) return null;
    try { return resolveHomeResource(url).href; } catch { return null; }
  };
  if (operation === 'catalog' || operation === 'legacy-catalog') {
    const page = value as import('../shared/home').HomeConnectorCatalogPage;
    if (!page || !Array.isArray(page.items)) throw new Error('统一应用目录响应无效。');
    return { ...page, items: page.items.map(item => ({ ...item, icon_url: icon(item.icon_url) })) };
  }
  if (operation === 'app-detail') {
    const detail = value as import('../shared/home').HomeAppDetail;
    if (!detail?.app || !['cloud_connector', 'local_kit'].includes(detail.kind) ||
        (detail.kind === 'local_kit' ? !detail.local_kit || !Array.isArray(detail.local_kit.tools) : !detail.connector || !Array.isArray(detail.connector.accounts) || !Array.isArray(detail.connector.methods))) throw new Error('统一应用详情响应无效。');
    detail.app.icon_url = icon(detail.app.icon_url);
    if (detail.kind === 'cloud_connector') detail.connector.icon_url = icon(detail.connector.icon_url);
    return detail;
  }
  return value;
}

const api: DesktopAPI = {
  confirmationPending: () => ipcRenderer.invoke('beings:confirmation-pending'),
  answerConfirmation: (id, answer) => ipcRenderer.invoke('beings:confirmation-answer', id, answer),
  onConfirmationChanged: callback => {
    const listener = () => callback();
    ipcRenderer.on('beings:confirmation-changed', listener);
    return () => ipcRenderer.removeListener('beings:confirmation-changed', listener);
  },
  home: {
    connectorResources: {
      context: () => ipcRenderer.invoke('beings:home-connector-context'),
      access: () => ipcRenderer.invoke('beings:home-connector-network-key'),
    },
    connectors: {
      catalog: (query = {}) => connectorRequest('catalog', [], connectorListQuery('catalog', query)),
      localKitHistory: after => connectorRequest('local-kit-history', [], connectorListQuery('local-kit-history', { after })),
      reportLocalKitHistory: input => connectorRequest('report-local-kit-history', [], input),
      installations: after => connectorRequest('installations', [], connectorListQuery('installations', { after })),
      installation: installationId => connectorRequest('installation', [installationId]),
      removeAccount: (releaseId, connectionId) => connectorRequest('remove-account', [releaseId, connectionId]),
      appDetail: releaseId => connectorRequest('app-detail', [releaseId]),
      detail: async releaseId => {
        const detail = await connectorRequest('app-detail', [releaseId]) as import('../shared/home').HomeAppDetail;
        if (detail.kind !== 'cloud_connector') throw new Error('本地 Kit 不支持云端连接操作。');
        return detail.connector;
      },
      preview: (releaseId, input) => connectorRequest('preview', [releaseId], input),
      confirm: (intentId, { adopt, values }) => connectorRequest('confirm', [intentId], {
        adopt, ...(values && Object.keys(values).length ? { values } : {}),
      }),
      state: intentId => connectorRequest('state', [intentId]),
      advance: intentId => connectorRequest('advance', [intentId]),
      cancel: intentId => connectorRequest('cancel', [intentId]),
      openAuthorization: url => ipcRenderer.invoke('beings:home-connector-open', url),
      tools: installationId => connectorRequest('tools', [installationId]),
      setTool: (installationId, input) => connectorRequest('set-tool', [installationId], input),
      setBeingAccess: (installationId, enabled, expectedRevision) => connectorRequest('being-access', [installationId], { enabled, expected_revision: expectedRevision }),
      beingAccess: installationId => connectorRequest('get-being-access', [installationId]),
      lifecycle: (installationId, action, expectedRevision, requestId = crypto.randomUUID()) => connectorRequest('lifecycle', [installationId], {
        action, expected_revision: expectedRevision, request_id: requestId,
      }),
    },
    files: {
      list: path => ipcRenderer.invoke('beings:home-files-list', path),
      preview: path => ipcRenderer.invoke('beings:home-files-preview', path),
      download: path => ipcRenderer.invoke('beings:home-files-download', path),
    },
    state: () => ipcRenderer.invoke('beings:home-state'),
    refresh: () => ipcRenderer.invoke('beings:home-refresh'),
    action: action => ipcRenderer.invoke('beings:home-action', action),
    bounds: bounds => ipcRenderer.invoke('beings:home-bounds', bounds),
    preview: () => ipcRenderer.invoke('beings:home-preview'),
    onExpand: subscribe('beings:home-expand'),
    subscribe: subscribe('beings:home-state'),
  },
  dshPlugins: {
    onModelNotice: subscribe('beings:dsh-model-notice'),
    reportFailures: failures => ipcRenderer.invoke('beings:dsh-activation-failures', failures),
    state: () => ipcRenderer.invoke('beings:dsh-state'),
    install: source => ipcRenderer.invoke('beings:dsh-install', source),
    enable: (id, enabled) => ipcRenderer.invoke('beings:dsh-enable', id, enabled),
    remove: id => ipcRenderer.invoke('beings:dsh-remove', id),
    configure: (id, config) => ipcRenderer.invoke('beings:dsh-configure', id, config),
  },
  checkLocalFiles: paths => ipcRenderer.invoke('beings:local-files-check', paths),
  revealLocalFile: path => ipcRenderer.invoke('beings:local-file-reveal', path),
  previewLocalFile: path => ipcRenderer.invoke('beings:local-file-preview', path),
  releaseLocalFilePreview: id => ipcRenderer.invoke('beings:local-file-release', id),
  downloadDirectory: change => ipcRenderer.invoke('beings:download-directory', change === true),
  registerAttachmentSource: file => ipcRenderer.invoke('beings:attachment-source',webUtils.getPathForFile(file)),
  localApps: () => ipcRenderer.invoke('beings:local-apps'),
  associateApp: entry => ipcRenderer.invoke('beings:associate-app', entry),
  unlinkApp: id => ipcRenderer.invoke('beings:unlink-app', id),
  plugins: {
    setIcon: (id, view, icon) => ipcRenderer.invoke('beings:plugins-icon', id, view, icon),
    setPlacement: (id, view, placement) => ipcRenderer.invoke('beings:plugins-placement', id, view, placement),
    openWindow: (id, view, command) => ipcRenderer.invoke('beings:plugins-window-open', id, view, command),
    replyHostRequest: (id, value, error) => ipcRenderer.invoke('beings:plugins-host-reply', id, value, error),
    onHostRequest: subscribe('beings:plugin-host-request'),
    list: () => ipcRenderer.invoke('beings:plugins-list'),
    importLocal: () => ipcRenderer.invoke('beings:plugins-import'),
    installGrove: id => ipcRenderer.invoke('beings:plugins-install', id),
    setSidebarSlotVisible: (id, slot, visible) => ipcRenderer.invoke('beings:plugins-sidebar-slot-visible', id, slot, visible),
    setEnabled: (id, enabled) => ipcRenderer.invoke('beings:plugins-enable', id, enabled),
    remove: id => ipcRenderer.invoke('beings:plugins-remove', id),
    open: (id, view, command, slot) => ipcRenderer.invoke('beings:plugins-open', id, view, command, slot),
    updateContext: context => ipcRenderer.invoke('beings:plugins-context', context),
    close: token => ipcRenderer.invoke('beings:plugins-close', token),
    call: (token, method, value) => ipcRenderer.invoke('beings:plugins-call', token, method, value),
    onEvent: subscribe('beings:plugin-event'),
  },
  platform: process.platform,
  changeChatSession: (operation, value, endpoint) => ipcRenderer.invoke('beings:chat-session', operation, value, endpoint),
  clientStartup: enabled => ipcRenderer.invoke('beings:client-startup', enabled),
  notifications: patch => ipcRenderer.invoke('beings:notifications', patch),
  testNotification: () => ipcRenderer.invoke('beings:notification-test'),
  notifySceneActivity: (endpoint, activity) => ipcRenderer.invoke('beings:scene-notification', endpoint, activity),
  takeNotificationTarget: () => ipcRenderer.invoke('beings:notification-target'),
  onNotificationOpen: subscribe('beings:notification-open'),
  quit: () => ipcRenderer.invoke('beings:quit'),
  browserState: () => ipcRenderer.invoke('beings:browser-state'),
  openBrowser: url => ipcRenderer.invoke('beings:browser-open', url),
  copyText: text => ipcRenderer.invoke('beings:clipboard-copy', text),
  copyImage: (data, mime) => ipcRenderer.invoke('beings:clipboard-image', data, mime),
  editChat: command => ipcRenderer.invoke('beings:chat-edit', command),
  editSelection: command => ipcRenderer.invoke('beings:selection-edit', command),
  floatingComposer: enabled => ipcRenderer.invoke('beings:floating-composer', enabled),
  layoutFloatingComposer: (expanded, height) => ipcRenderer.invoke('beings:floating-composer-layout', expanded, height),
  moveFloatingComposer: (dx, dy) => ipcRenderer.invoke('beings:floating-composer-move', dx, dy),
  showFloatingComposerChat: () => ipcRenderer.invoke('beings:floating-composer-show-chat'),
  onFloatingComposerPlacement: subscribe('beings:floating-composer-placement'),
  onFloatingComposerClosed: subscribe('beings:floating-composer-closed'),
  browserAction: action => ipcRenderer.invoke('beings:browser-action', action),
  browserBounds: bounds => ipcRenderer.invoke('beings:browser-bounds', bounds),
  onBrowser: subscribe('beings:browser-state'),
  checkUpdates: () => ipcRenderer.invoke('beings:check-updates'),
  downloadUpdate: () => ipcRenderer.invoke('beings:download-update'),
  installUpdate: () => ipcRenderer.invoke('beings:install-update'),
  cancelUpdate: () => ipcRenderer.invoke('beings:cancel-update'),
  updateState: () => ipcRenderer.invoke('beings:update-state'),
  onUpdate: subscribe('beings:update-state'),
  appearance: theme => ipcRenderer.invoke('beings:appearance', theme),
  desktopTheme: change => ipcRenderer.invoke('beings:desktop-theme', change),
  exportDesktopTheme: (variant, palette) => ipcRenderer.invoke('beings:export-desktop-theme', variant, palette),
  town: query => ipcRenderer.invoke('beings:town', query),
  townLive: () => ipcRenderer.invoke('beings:town-live'),
  reconnectTown: () => ipcRenderer.invoke('beings:town-reconnect'),
  sendTown: input => ipcRenderer.invoke('beings:town-send', input),
  onTownLive: subscribe('beings:town-live'),
  townAuth: () => ipcRenderer.invoke('beings:town-auth'),
  pairTown: input => ipcRenderer.invoke('beings:town-pair', input),
  autoPairTown: input => ipcRenderer.invoke('beings:town-auto-pair', input),
  cancelTownPair: requestId => ipcRenderer.invoke('beings:town-pair-cancel', requestId),
  saveTownToken: token => ipcRenderer.invoke('beings:town-token', token),
  localKits: () => ipcRenderer.invoke('beings:kits'),
  deleteKit: name => ipcRenderer.invoke('beings:kit-delete', name),
  importKit: () => ipcRenderer.invoke('beings:kit-import'),
  prepareKit: async (id, releaseId) => {
    if (!releaseId) return ipcRenderer.invoke('beings:kit-prepare', id);
    const detail = await connectorRequest('app-detail', [releaseId]) as import('../shared/home').HomeAppDetail;
    if (detail.kind !== 'local_kit' || detail.app.release_id !== releaseId || detail.local_kit.source_id !== id || detail.local_kit.installer !== 'desktop_legacy') throw new Error('本地 Kit 来源与目录不一致，请刷新后重试。');
    if (detail.app.availability !== 'listed' || !detail.local_kit.bundle) throw new Error(detail.app.unavailable_reason || '此 Kit 暂无可用的安装包。');
    homeKitBundlePath(releaseId, detail.local_kit.bundle);
    const archive = await connectorRequest('local-kit-bundle', [releaseId, detail.local_kit.bundle.sha256]);
    return ipcRenderer.invoke('beings:kit-prepare-home', { sourceId: id, releaseId, archive });
  },
  installKit: input => ipcRenderer.invoke('beings:kit-install', input),
  discardKit: ticket => ipcRenderer.invoke('beings:kit-discard', ticket),
  openKits: () => ipcRenderer.invoke('beings:kits-open'),
  openTownLink: route => ipcRenderer.invoke('beings:town-open', route),
  snapshot: () => ipcRenderer.invoke('beings:snapshot'),
  save: async input => {
    if (input.subagentInherit === undefined && !input.subagentSetup) return ipcRenderer.invoke('beings:save', input);
    const submit = async (namedMedium = false) => {
      const { key, url, body } = await ipcRenderer.invoke('beings:subagent-network-prepare', input, namedMedium);
      const response = await fetch(url, {
        method: 'POST', credentials: 'omit', cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'X-Subagent-Access': key }, body,
      });
      return { key, response, body };
    };
    let { key, response, body } = await submit();
    if (response.status === 400 && needsNamedMedium(body, await response.clone().text())) {
      ({ key, response } = await submit(true));
    }
    // DevTools retains the original response; the form displays the safe summary.
    if (response.headers.has('X-Subagent-Error')) {
      await response.arrayBuffer();
      throw new Error(decodeURIComponent(response.headers.get('X-Subagent-Error')!));
    }
    if (!response.ok) {
      const value = await response.json();
      throw new Error(value.error || `subagent 配置失败（HTTP ${response.status}）。`);
    }
    await response.arrayBuffer();
    return ipcRenderer.invoke('beings:subagent-network-result', key);
  },
  toolApprovalPending: () => ipcRenderer.invoke('beings:tool-approval-pending'),
  answerToolApproval: (id, allowed) => ipcRenderer.invoke('beings:tool-approval-answer', id, allowed),
  prepareWorkSessionDirectory: (endpoint, sceneId, executor) => ipcRenderer.invoke('beings:work-session-directory', endpoint, sceneId, executor),
  onWorkChanged: subscribe('beings:work-changed'),
  onChatSessionsChanged: subscribe('beings:chat-sessions-changed'),
  onWorkBlockersChanged: subscribe('beings:work-blockers-changed'),
  setToolApprovalMode: (id, mode) => ipcRenderer.invoke('beings:tool-approval-mode', id, mode),
  onToolApproval: subscribe('beings:tool-approval'),
  sceneTasks: () => ipcRenderer.invoke('beings:scene-tasks'),
  subagentTaskDetails: (endpoint, taskIds) => ipcRenderer.invoke('beings:subagent-task-details', endpoint, taskIds),
  recentChatHistory: endpoint => ipcRenderer.invoke('beings:recent-chat-history', endpoint),
  onSceneTasks: subscribe('beings:scene-tasks'),
  subagentConfig: () => ipcRenderer.invoke('beings:subagent-config'),
  subagentStatus: () => ipcRenderer.invoke('beings:subagent-status'),
  choose: kind => ipcRenderer.invoke('beings:choose', kind),
  startPortal: () => ipcRenderer.invoke('beings:portal-start'),
  restartPortal: () => ipcRenderer.invoke('beings:portal-restart'),
  forceStartPortal: () => ipcRenderer.invoke('beings:portal-force-start'),
  connectionDefaults: input => ipcRenderer.invoke('beings:connection-defaults', input),
  stopPortal: () => ipcRenderer.invoke('beings:portal-stop'),
  openWorkspace: () => ipcRenderer.invoke('beings:workspace'),
  openLogs: () => ipcRenderer.invoke('beings:logs'),
  collectLogs: () => ipcRenderer.invoke('beings:collect-logs'),
  portalLogReference: () => ipcRenderer.invoke('beings:portal-log-reference'),
  diagnostics: () => ipcRenderer.invoke('beings:diagnostics'),
  exportDiagnostics: () => ipcRenderer.invoke('beings:diagnostics-export'),
  openLoom: () => ipcRenderer.invoke('beings:open-loom'),
  onPortal: subscribe('beings:portal-state'),
};
if (process.isMainFrame) {
  if (process.argv.includes('--beings-plugin-window')) {
    const windowApi: import('../shared/plugins').PluginWindowAPI = {
      info: () => ipcRenderer.invoke('beings:plugin-window', 'info'),
      open: () => ipcRenderer.invoke('beings:plugin-window', 'open'),
      close: token => ipcRenderer.invoke('beings:plugin-window', 'close', token),
      call: (token, method, value) => ipcRenderer.invoke('beings:plugin-window', 'call', token, method, value),
      action: (action, value) => ipcRenderer.invoke('beings:plugin-window', 'action', action, value),
      onEvent: callback => api.plugins!.onEvent!(callback),
      onTheme: subscribe('beings:plugin-window-theme'),
    };
    contextBridge.exposeInMainWorld('beingsPluginWindow', windowApi);
  } else contextBridge.exposeInMainWorld('beings', api);
}
