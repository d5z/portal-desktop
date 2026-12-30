import { showConfirmation } from '../app/confirmation';
import { t } from '../locales/plugins';
import { sendDesktopEvent } from '../app/events';
import { windowPresentation } from '../app/window-presentation';
import { app, shell, type BrowserWindow } from 'electron';
import path from 'node:path';
import type { PluginEventTopic } from '../../../plugins/sdk';
import type { ChatScene } from '../../shared/chat/scenes';
import type { SceneTaskSnapshot } from '../../shared/subagent/tasks';
import type { RegisterHandler } from '../app/ipc';
import type { Exclusive } from '../app/mutations';
import { isPackagedClient } from '../app/resources';
import { type SettingsStore } from '../app/settings';
import { type ChatProxy } from '../chat/proxy';
import { downloadFetch } from '../kits/download-fetch';
import { type TownClient } from '../../shared/town/client';
import type { TownLive } from '../../shared/town/live';
import { bundledPluginDirectories } from './bundled';
import { installOfficialPlugin, registerPluginsIpc } from './ipc';
import { PluginRegistry } from './registry';
import { createPluginServices } from './services';
import { PluginWindows } from './windows';
import { PluginWorkspace } from './workspace';
export function createDesktopPlugins(options: {
  directory: string;
  store: SettingsStore;
  proxy: ChatProxy;
  town?: TownClient;
  townLive?: TownLive;
  shellURL(): string;
  window(): BrowserWindow | null;
  appearance(): 'light' | 'dark';
  currentScene(): ChatScene | undefined;
  tasks(): Promise<SceneTaskSnapshot>;
}) {
  const {
    directory,
    store,
    proxy,
    town,
    townLive,
    shellURL,
    window: getWindow,
    currentScene: currentPluginScene,
  } = options;
  const pluginContextKey = () =>
    JSON.stringify([
      store.connection?.endpoint,
      store.connection?.token,
      townLive?.state.generation ?? 0,
      currentPluginScene(),
    ]);
  const pluginWorkspace = new PluginWorkspace(
    () => ({
      key: pluginContextKey(),
      endpoint: store.connection?.endpoint || '',
      sceneId: currentPluginScene()?.scene_id || '',
      townGeneration: townLive?.state.generation ?? 0,
    }),
    () => publishPluginEvent('workspace.changed'),
  );
  let pluginWindows: PluginWindows | undefined;
  const bundled = bundledPluginDirectories(
    isPackagedClient() ? process.resourcesPath : path.join(app.getAppPath(), 'plugins'),
  );
  const plugins = new PluginRegistry(
    path.join(directory, 'plugins'),
    createPluginServices({
      contextKey: pluginContextKey,
      openExternal: (url) => shell.openExternal(url, { activate: true }),
      fetcher: globalThis.fetch,
      workspace: (manifest) => pluginWorkspace.read(manifest),
      tasks: options.tasks,
      being: () => ({
        connected: Boolean(store.connection),
        name: store.settings.being,
        sceneId: currentPluginScene()?.scene_id || '',
        sceneLabel: currentPluginScene()?.scene_meta.scene_label || '',
      }),
      endpoint: () => store.connection?.endpoint || '',
      town: town && ((query, signal) => town.query(query, undefined, signal)),
      proxy,
      confirmChat: async (name, being, message, signal) => {
        const window = getWindow();
        if (!window || window.isDestroyed() || signal.aborted) return false;
        // A detached plugin can request a chat while the main window is hidden.
        windowPresentation(window).show();
        const { response } = await showConfirmation(
          window,
          {
            title: t('chatRequest'),
            message: t('confirmChat', { plugin: name, being: being.name }),
            detail: t('chatPreview', { sceneLabel: being.sceneLabel, message }),
            buttons: [t('cancel'), t('send')],
          },
          signal,
        );
        return response === 1;
      },
    }),
    (event) => {
      pluginWindows?.emit(event);
      const window = getWindow();
      if (window && !window.webContents.isDestroyed())
        sendDesktopEvent(window.webContents, 'beings:plugin-event', event);
    },
    bundled,
  );
  pluginWindows = new PluginWindows(plugins, shellURL, getWindow, options.appearance);
  const closePluginSessions = () => {
    pluginWindows?.close();
    plugins.invalidate();
  };
  app.once('will-quit', () => pluginWindows?.close());
  const publishPluginEvent = (topic: PluginEventTopic) => plugins.publish(topic);
  const installHost = {
    window: getWindow,
    registry: plugins,
    closeWindows: (id: string) => pluginWindows?.close(id),
  };
  return {
    registry: plugins,
    windows: pluginWindows,
    close: closePluginSessions,
    publish: publishPluginEvent,
    installOfficialPlugin: (id: string) => installOfficialPlugin(id, installHost),
    registerIpc(handle: RegisterHandler, exclusive: Exclusive) {
      registerPluginsIpc({ ...installHost, handle, exclusive, fetcher: downloadFetch });
      handle('beings:plugins-window-open', (id, view, command) =>
        pluginWindows!.open(id, view, command),
      );
      handle('beings:plugins-host-reply', (id, value, error) =>
        pluginWindows!.reply(id, value, error),
      );
      handle('beings:plugins-context', (context) => pluginWorkspace.update(context));
    },
  };
}
