import { deliveryScope } from '../portal/service-record';
import { t } from '../locales/chat';
import { app, net } from 'electron';
import type { ChatScene } from '../../shared/chat/scenes';
import type { ClientErrorLog } from '../app/error-log';
import type { RegisterHandler } from '../app/ipc';
import type { Exclusive } from '../app/mutations';
import type { SettingsStore } from '../app/settings';
import type { BackgroundPortal } from '../portal/background';
import type { PortalSupervisor } from '../portal/supervisor';
import { postChatStream } from './chat-post';
import { supportsSkydive } from './connection';
import { ChatProxy } from './proxy';
import { ChatSessions, loadDesktopScene } from './scene';
import { withScenePortal } from './scene-portal';

export async function createDesktopChat(options: {
  directory: string;
  store: SettingsStore;
  portal: PortalSupervisor;
  background: BackgroundPortal;
  errorLog: ClientErrorLog;
}) {
  const { directory, store, portal, background, errorLog } = options;
  let chatScene: ChatScene | undefined;
  let chatSceneNotice: string | undefined;
  let chatSessions: ChatSessions | undefined;
  try {
    chatScene = await loadDesktopScene(directory, app.getVersion());
    const sessions = new ChatSessions(directory, chatScene, () => store.connection);
    await sessions.load();
    chatSessions = sessions;
  } catch {
    chatSceneNotice = t('sceneStorageFailure');
  }
  const sceneWithPortal = (scene: ChatScene | undefined) =>
    withScenePortal(scene, portal.state, store.connection?.endpoint);
  const proxy = new ChatProxy(
    () => store.connection,
    (url, init) => {
      if (
        typeof url === 'string' &&
        init?.method === 'POST' &&
        typeof init.body === 'string' &&
        new URL(url).pathname.endsWith('/api/chat/stream')
      )
        return postChatStream(url, init.body, init);
      return init?.body instanceof ReadableStream
        ? fetch(url, init)
        : net.fetch(url as string, init);
    },
    () => sceneWithPortal(chatSessions?.current(store.connection?.endpoint) || chatScene),
    (id) =>
      sceneWithPortal(
        chatSessions?.list(store.connection?.endpoint).find((scene) => scene.scene_id === id),
      ),
    true,
    (details) => errorLog.info('chat-proxy', JSON.stringify(details)),
  );
  const currentPluginScene = () => chatSessions?.current(store.connection?.endpoint) || chatScene;
  return {
    proxy,
    sessions: chatSessions,
    currentScene: currentPluginScene,
    registerSessions(
      handle: RegisterHandler,
      exclusive: Exclusive,
      notice: () => string | undefined,
      closePluginSessions: () => void,
    ) {
      const snapshot = () => ({
        settings: store.snapshotSettings,
        deliveryScope: store.connection ? deliveryScope(store.connection) : undefined,
        skydiveAvailable: supportsSkydive(store.connection),
        portal: store.connectionAllowed
          ? portal.state
          : { phase: 'stopped' as const, message: '', logs: [] },
        background: store.connectionAllowed ? background.state : undefined,
        chatScene: store.connectionAllowed
          ? sceneWithPortal(chatSessions?.current(store.connection?.endpoint) || chatScene)
          : undefined,
        chatSessions: store.connectionAllowed
          ? chatSessions?.list(store.connection?.endpoint).map((scene) => sceneWithPortal(scene)!)
          : [],
        notice:
          [notice() && errorLog.report('startup-notice', notice()), chatSceneNotice]
            .filter(Boolean)
            .join('\n') || undefined,
      });
      handle('beings:chat-session', (operation: string, value: string, endpoint: string) =>
        exclusive(async () => {
          if (!chatSessions || !store.connection) throw new Error(t('connectToABeingOrCheck'));
          if (endpoint !== store.connection.endpoint)
            throw new Error(t('theBeingConnectionChangedTryAgain'));
          const previousPluginScene = JSON.stringify(currentPluginScene());
          if (operation === 'select') chatSessions.select(endpoint, value);
          else if (operation === 'create') await chatSessions.create(endpoint, value);
          else if (operation === 'delete') await chatSessions.remove(endpoint, value);
          else throw new Error(t('invalidConversationAction'));
          if (JSON.stringify(currentPluginScene()) !== previousPluginScene) closePluginSessions();
          return snapshot();
        }),
      );
      // Initial reads wait for configuration validation and upgrade recovery.
      handle('beings:snapshot', () => exclusive(async () => snapshot()));
      return snapshot;
    },
  };
}
