import { t } from '../locales/chat';
import { sendDesktopEvent } from '../app/events';
import { app, type BrowserWindow } from 'electron';
import path from 'node:path';
import { permissionMode } from '../../shared/security';
import { type ClientErrorLog } from '../app/error-log';
import type { Exclusive } from '../app/mutations';
import { windowPresentation } from '../app/window-presentation';
import { type SettingsStore } from '../app/settings';
import { type PluginRegistry } from '../plugins/registry';
import { ApprovalDialogs } from './approval-dialogs';
import { ClientContextReader } from './client-context';
import { ClientCommandServer } from './client-server';
import { type ChatSessions } from './scene';
import { createSceneCommand } from './scene-commands';
import { ToolApproval, type ApprovalPrompt } from './tool-approval';

export async function createDesktopCommands(options: {
  chatCacheScope(endpoint: string): string;
  workContext?(id: string, signal: AbortSignal, sceneId?: string): Promise<string>;
  homeWeb(args: string, signal: AbortSignal): Promise<string>;
  directory: string;
  store: SettingsStore;
  plugins: PluginRegistry;
  chatSessions?: ChatSessions;
  exclusive: Exclusive;
  closePluginSessions(): void;
  errorLog: ClientErrorLog;
  shellURL(): string;
  window(): BrowserWindow | null;
}) {
  const {
    directory,
    store,
    plugins,
    chatSessions,
    exclusive,
    errorLog,
    shellURL,
    window: getWindow,
  } = options;
  let startupNotice: string | undefined;
  const clientContext = new ClientContextReader(shellURL(), options.chatCacheScope);
  const logApproval = (entry: object) => errorLog.info('approval', JSON.stringify(entry));
  const approvalDialogs = new ApprovalDialogs((request) => {
    const window = getWindow();
    if (!window || window.isDestroyed() || window.webContents.isDestroyed()) {
      if (request)
        logApproval({ event: 'publish-skipped', id: request.id, reason: 'window-unavailable' });
      return;
    }
    sendDesktopEvent(window.webContents, 'beings:tool-approval', request);
    if (request)
      logApproval({
        event: 'publish-sent',
        id: request.id,
        loading: window.webContents.isLoadingMainFrame(),
        visible: window.isVisible(),
      });
  }, logApproval);
  app.once('before-quit', () => approvalDialogs.cancel('quit'));
  const toolApproval = new ToolApproval(
    () => permissionMode(store.settings.permissionMode),
    async (input) => {
      const window = getWindow();
      if (!window || window.isDestroyed()) throw new Error(t('approvalWindowUnavailable'));
      windowPresentation(window).show();
      return approvalDialogs.request(input);
    },
    () => {
      const current = approvalDialogs.current();
      if (current) logApproval({ event: 'queued', behindId: current.id });
    },
  );
  const sceneCommand = createSceneCommand(
    chatSessions,
    exclusive,
    () => store.connection?.endpoint,
    (endpoint, open, activeChanged) => {
      if (activeChanged) options.closePluginSessions();
      const window = getWindow();
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed())
        sendDesktopEvent(window.webContents, 'beings:chat-sessions-changed', endpoint, open);
    },
  );
  const clientCommands = new ClientCommandServer(
    path.join(directory, '.portal-client.json'),
    () => store.connection?.endpoint,
    (request, signal) => {
      if (request.verb === 'security-approve') return toolApproval.request(request, signal);
      if (request.verb === 'work' && options.workContext)
        return options.workContext(request.args.trim(), signal, request.sceneId);
      if (request.verb === 'scene') return sceneCommand(request, signal);
      if (request.verb === 'home-web') return options.homeWeb(request.args, signal);
      return request.verb === 'plugins'
        ? plugins.agentCommand(request.endpoint, request.args, request.sceneId)
        : clientContext.execute({ ...request, scenes: chatSessions?.list(request.endpoint) });
    },
  );
  try {
    await clientCommands.start();
  } catch (error) {
    startupNotice = errorLog.report('client-commands', error, t('couldNotStartTheChatHistory'));
  }
  app.once('will-quit', () => {
    clientContext.close();
    void clientCommands.close().catch((error) => errorLog.report('client-commands-close', error));
  });
  return {
    approvalDialogs,
    confirmOperation: (input: ApprovalPrompt) =>
      toolApproval.confirm({ ...input, focusDialog: true }),
    startupNotice,
  };
}
