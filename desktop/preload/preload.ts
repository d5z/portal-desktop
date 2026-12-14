import { needsNamedMedium } from '../shared/subagent-model';
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { DesktopAPI, PortalState, TownLiveState } from '../shared/types';
import { resolveHomeResource, CONNECTOR_NETWORK_METHODS, connectorNetworkPath, homeKitBundlePath } from '../shared/home';

async function connectorRequest(operation: keyof typeof CONNECTOR_NETWORK_METHODS, ...args: unknown[]): Promise<any> {
  const key = await ipcRenderer.invoke('beings:home-connector-network-key');
  const method = CONNECTOR_NETWORK_METHODS[operation];
  const requestArgs = [...args];
  while (requestArgs.length && requestArgs.at(-1) === undefined) requestArgs.pop();
  const url = new URL(`beings://desktop${connectorNetworkPath(operation, requestArgs)}`);
  if (method === 'GET' && requestArgs.length) url.searchParams.set('args', JSON.stringify(requestArgs));
  const response = await fetch(url.href, {
    method, credentials: 'omit', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'X-Connector-Access': key },
    ...(method === 'GET' ? {} : { body: JSON.stringify(operation === 'report-local-kit-history' ? requestArgs[0] : requestArgs) }),
  });
  if (response.status === 204) return;
  if (operation === 'local-kit-bundle' && response.ok) return new Uint8Array(await response.arrayBuffer());
  const body = await response.text();
  if (operation === 'catalog' && [404, 405].includes(response.status)) return connectorRequest('legacy-catalog', ...args);
  if (!response.ok && response.headers.has('X-Connector-Error')) throw new Error(decodeURIComponent(response.headers.get('X-Connector-Error')!));
  if (!body.trim()) throw new Error(response.ok ? 'Connector 返回空响应。' : `Connector 请求失败（HTTP ${response.status}）。`);
  let value: { error?: unknown; accepted?: boolean };
  try { value = JSON.parse(body) as { error?: unknown; accepted?: boolean }; }
  catch { throw new Error('Connector 返回无效响应。'); }
  if (!response.ok && !(operation === 'lifecycle' && response.status === 409 && value?.accepted === false)) {
    throw new Error(typeof value?.error === 'string' ? value.error : `Connector 请求失败（HTTP ${response.status}）。`);
  }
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
      catalog: query => connectorRequest('catalog', query),
      localKitHistory: after => connectorRequest('local-kit-history', after),
      reportLocalKitHistory: input => connectorRequest('report-local-kit-history', input),
      installations: after => connectorRequest('installations', after),
      installation: installationId => connectorRequest('installation', installationId),
      removeAccount: (releaseId, connectionId) => connectorRequest('remove-account', releaseId, connectionId),
      appDetail: releaseId => connectorRequest('app-detail', releaseId),
      detail: async releaseId => {
        const detail = await connectorRequest('app-detail', releaseId) as import('../shared/home').HomeAppDetail;
        if (detail.kind !== 'cloud_connector') throw new Error('本地 Kit 不支持云端连接操作。');
        return detail.connector;
      },
      preview: (releaseId, input) => connectorRequest('preview', releaseId, input),
      confirm: (intentId, input) => connectorRequest('confirm', intentId, input),
      state: intentId => connectorRequest('state', intentId),
      advance: intentId => connectorRequest('advance', intentId),
      cancel: intentId => connectorRequest('cancel', intentId),
      openAuthorization: url => ipcRenderer.invoke('beings:home-connector-open', url),
      tools: installationId => connectorRequest('tools', installationId),
      setTool: (installationId, input) => connectorRequest('set-tool', installationId, input),
      setBeingAccess: (installationId, enabled, expectedRevision) => connectorRequest('being-access', installationId, enabled, expectedRevision),
      beingAccess: installationId => connectorRequest('get-being-access', installationId),
      lifecycle: (installationId, action, expectedRevision, requestId) => connectorRequest('lifecycle', installationId, action, expectedRevision, requestId),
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
    onExpand: callback => {
      const listener = () => callback();
      ipcRenderer.on('beings:home-expand', listener);
      return () => ipcRenderer.removeListener('beings:home-expand', listener);
    },
    subscribe: callback => {
      const listener = (_event: unknown, state: import('../shared/home').HomeState) => callback(state);
      ipcRenderer.on('beings:home-state', listener);
      return () => ipcRenderer.removeListener('beings:home-state', listener);
    },
  },
  dshPlugins: {
    onModelNotice: callback => {
      const listener = (_event: unknown, message: string) => callback(message);
      ipcRenderer.on('beings:dsh-model-notice', listener);
      return () => ipcRenderer.removeListener('beings:dsh-model-notice', listener);
    },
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
    onHostRequest: callback => {
      const listener = (_event: unknown, request: import('../shared/plugins').PluginHostRequest) => callback(request);
      ipcRenderer.on('beings:plugin-host-request', listener);
      return () => ipcRenderer.removeListener('beings:plugin-host-request', listener);
    },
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
    onEvent: callback => {
      const listener = (_event: unknown, event: import('../shared/plugins').PluginEvent) => callback(event);
      ipcRenderer.on('beings:plugin-event', listener);
      return () => ipcRenderer.removeListener('beings:plugin-event', listener);
    },
  },
  platform: process.platform,
  changeChatSession: (operation, value, endpoint) => ipcRenderer.invoke('beings:chat-session', operation, value, endpoint),
  clientStartup: enabled => ipcRenderer.invoke('beings:client-startup', enabled),
  notifications: patch => ipcRenderer.invoke('beings:notifications', patch),
  testNotification: () => ipcRenderer.invoke('beings:notification-test'),
  notifySceneActivity: (endpoint, activity) => ipcRenderer.invoke('beings:scene-notification', endpoint, activity),
  takeNotificationTarget: () => ipcRenderer.invoke('beings:notification-target'),
  onNotificationOpen: callback => {
    const listener = () => callback();
    ipcRenderer.on('beings:notification-open', listener);
    return () => ipcRenderer.removeListener('beings:notification-open', listener);
  },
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
  onFloatingComposerPlacement: callback => {
    const listener = (_event: unknown, placement: import('../shared/types').FloatingComposerPlacement) => callback(placement);
    ipcRenderer.on('beings:floating-composer-placement', listener);
    return () => ipcRenderer.removeListener('beings:floating-composer-placement', listener);
  },
  onFloatingComposerClosed: callback => {
    const listener = () => callback();
    ipcRenderer.on('beings:floating-composer-closed', listener);
    return () => ipcRenderer.removeListener('beings:floating-composer-closed', listener);
  },
  browserAction: action => ipcRenderer.invoke('beings:browser-action', action),
  browserBounds: bounds => ipcRenderer.invoke('beings:browser-bounds', bounds),
  onBrowser: callback => {
    const listener = (_event: unknown, state: import('../shared/types').BrowserState) => callback(state);
    ipcRenderer.on('beings:browser-state', listener);
    return () => ipcRenderer.removeListener('beings:browser-state', listener);
  },
  checkUpdates: () => ipcRenderer.invoke('beings:check-updates'),
  downloadUpdate: () => ipcRenderer.invoke('beings:download-update'),
  installUpdate: () => ipcRenderer.invoke('beings:install-update'),
  cancelUpdate: () => ipcRenderer.invoke('beings:cancel-update'),
  updateState: () => ipcRenderer.invoke('beings:update-state'),
  onUpdate: callback => {
    const listener = (_event: unknown, state: import('../shared/types').UpdateState) => callback(state);
    ipcRenderer.on('beings:update-state', listener);
    return () => ipcRenderer.removeListener('beings:update-state', listener);
  },
  appearance: theme => ipcRenderer.invoke('beings:appearance', theme),
  desktopTheme: change => ipcRenderer.invoke('beings:desktop-theme', change),
  exportDesktopTheme: (variant, palette) => ipcRenderer.invoke('beings:export-desktop-theme', variant, palette),
  town: query => ipcRenderer.invoke('beings:town', query),
  townLive: () => ipcRenderer.invoke('beings:town-live'),
  reconnectTown: () => ipcRenderer.invoke('beings:town-reconnect'),
  sendTown: input => ipcRenderer.invoke('beings:town-send', input),
  onTownLive: callback => {
    const listener = (_event: unknown, state: TownLiveState) => callback(state);
    ipcRenderer.on('beings:town-live', listener);
    return () => ipcRenderer.removeListener('beings:town-live', listener);
  },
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
    const detail = await connectorRequest('app-detail', releaseId) as import('../shared/home').HomeAppDetail;
    if (detail.kind !== 'local_kit' || detail.app.release_id !== releaseId || detail.local_kit.source_id !== id || detail.local_kit.installer !== 'desktop_legacy') throw new Error('本地 Kit 来源与目录不一致，请刷新后重试。');
    if (detail.app.availability !== 'listed' || !detail.local_kit.bundle) throw new Error(detail.app.unavailable_reason || '此 Kit 暂无可用的安装包。');
    homeKitBundlePath(releaseId, detail.local_kit.bundle);
    const archive = await connectorRequest('local-kit-bundle', releaseId, detail.local_kit.bundle.sha256);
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
  onWorkChanged: callback => {
    const listener = (_event: unknown, endpoint: string) => callback(endpoint);
    ipcRenderer.on('beings:work-changed', listener);
    return () => ipcRenderer.removeListener('beings:work-changed', listener);
  },
  onChatSessionsChanged: callback => {
    const listener = (_event: unknown, endpoint: string, open: boolean) => callback(endpoint, open);
    ipcRenderer.on('beings:chat-sessions-changed', listener);
    return () => ipcRenderer.removeListener('beings:chat-sessions-changed', listener);
  },
  onWorkBlockersChanged: callback => {
    const listener = () => callback();
    ipcRenderer.on('beings:work-blockers-changed', listener);
    return () => ipcRenderer.removeListener('beings:work-blockers-changed', listener);
  },
  setToolApprovalMode: (id, mode) => ipcRenderer.invoke('beings:tool-approval-mode', id, mode),
  onToolApproval: callback => {
    const listener = (_event: unknown, value: import('../shared/security').ToolApprovalView | null) => callback(value);
    ipcRenderer.on('beings:tool-approval', listener);
    return () => ipcRenderer.removeListener('beings:tool-approval', listener);
  },
  sceneTasks: () => ipcRenderer.invoke('beings:scene-tasks'),
  subagentTaskDetails: (endpoint, taskIds) => ipcRenderer.invoke('beings:subagent-task-details', endpoint, taskIds),
  recentChatHistory: endpoint => ipcRenderer.invoke('beings:recent-chat-history', endpoint),
  onSceneTasks: callback => {
    const listener = (_event: unknown, snapshot: import('../shared/subagent').SceneTaskSnapshot) => callback(snapshot);
    ipcRenderer.on('beings:scene-tasks', listener);
    return () => ipcRenderer.removeListener('beings:scene-tasks', listener);
  },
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
  onPortal: callback => {
    const listener = (_event: unknown, state: PortalState) => callback(state);
    ipcRenderer.on('beings:portal-state', listener);
    return () => ipcRenderer.removeListener('beings:portal-state', listener);
  },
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
      onTheme: callback => {
        const listener = (_event: unknown, theme: 'light' | 'dark') => callback(theme);
        ipcRenderer.on('beings:plugin-window-theme', listener);
        return () => ipcRenderer.removeListener('beings:plugin-window-theme', listener);
      },
    };
    contextBridge.exposeInMainWorld('beingsPluginWindow', windowApi);
  } else contextBridge.exposeInMainWorld('beings', api);
}
