import { t } from '../locales/chat';
import { sendDesktopEvent } from '../app/events';
import { app, type BrowserWindow } from 'electron';
import path from 'node:path';
import type { PluginEventTopic } from '../../../plugins/sdk';
import type { RegisterHandler } from '../app/ipc';
import { type SettingsStore } from '../app/settings';
import { readSubagentState, subagentHealth } from '../portal/status';
import { readSubagentConfig } from '../subagent/setup';
import { SceneTaskObserver } from '../subagent/tasks';
import { readSubagentActivity } from '../subagent/activity';
import { type PortalSupervisor } from '../portal/supervisor';
import { type ChatProxy } from './proxy';
import { RecentChatHistory } from './recent-history';
import { type ChatSessions } from './scene';
export function registerChatIpc(options: {
  handle: RegisterHandler;
  directory: string;
  store: SettingsStore;
  portal: PortalSupervisor;
  proxy: ChatProxy;
  chatSessions?: ChatSessions;
  window(): BrowserWindow | null;
  publishPluginEvent(topic: PluginEventTopic): void;
  onSubagentAvailable(): void;
  onSubagentFinished(endpoint: string, taskId: string): void;
}) {
  const {
    handle,
    directory,
    store,
    portal,
    proxy,
    chatSessions,
    window: getWindow,
    publishPluginEvent,
  } = options;
  const taskSnapshot = async () => {
    const connection = store.connection;
    const endpoint = connection?.endpoint || '';
    const settings = store.settings,
      phase = portal.state.phase,
      pid = portal.state.pid;
    const subagent = await readSubagentState(
      portal.state.runtimePath || directory,
      pid,
      settings.portalConfigPath || path.join(directory, 'desktop-portal.toml'),
      connection,
    );
    const tasks = await sceneTasks.configure(subagent?.state_dir);
    const current =
      connection === store.connection &&
      settings.portalConfigPath === store.settings.portalConfigPath &&
      phase === portal.state.phase &&
      pid === portal.state.pid;
    return {
      endpoint,
      tasks: current ? tasks : [],
      subagentReady: subagent?.ready === true && phase === 'connected' && current,
      ...(subagent && current
        ? {
            subagentConfigured: subagent.configured,
            subagentEnabled: subagent.enabled,
          }
        : {}),
    };
  };
  let taskPublishRevision = 0;
  let readyEndpoint: string | undefined;
  let finished = new Set<string>();
  const publishTasks = () => {
    const revision = ++taskPublishRevision;
    void taskSnapshot().then((snapshot) => {
      // Ledger and Portal state notifications can overlap. Only the newest
      // snapshot may reach the renderer, otherwise an older read can restore
      // a stale running/error badge after a newer done state was published.
      if (revision !== taskPublishRevision || snapshot.endpoint !== store.connection?.endpoint)
        return;
      // Portal releases the slot before publishing the terminal ledger record.
      // Tool output and callback updates also notify this watcher, but free no slots.
      const completed = snapshot.tasks.filter((task) => task.endedAt !== undefined);
      const ended = completed.filter((task) => !finished.has(task.id));
      for (const task of ended) options.onSubagentFinished(snapshot.endpoint, task.id);
      if (snapshot.subagentReady && (snapshot.endpoint !== readyEndpoint || ended.length))
        options.onSubagentAvailable();
      readyEndpoint = snapshot.subagentReady ? snapshot.endpoint : undefined;
      finished = new Set(completed.map((task) => task.id));
      const window = getWindow();
      if (window && !window.isDestroyed())
        sendDesktopEvent(window.webContents, 'beings:scene-tasks', snapshot);
    });
  };
  const sceneTasks = new SceneTaskObserver(
    () => {
      publishPluginEvent('tasks.changed');
      publishPluginEvent('work.changed');
      publishTasks();
    },
    () =>
      new Set(
        (chatSessions?.list(store.connection?.endpoint) || []).map((scene) => scene.scene_id),
      ),
    () => [store.connection?.token || '', store.connection?.relaySecret || ''],
  );
  // The existing runtime observer also sees installation completing while the
  // connection phase stays unchanged and no task ledger exists yet.
  portal.on('state', publishTasks);
  app.once('will-quit', () => {
    taskPublishRevision++;
    portal.off('state', publishTasks);
    sceneTasks.close();
  });
  handle('beings:scene-tasks', taskSnapshot);
  const taskDetails = async (endpoint: string, taskIds: string[]) => {
    const connection = store.connection;
    if (
      !connection ||
      endpoint !== connection.endpoint ||
      !Array.isArray(taskIds) ||
      taskIds.length > 200 ||
      !taskIds.every((id) => typeof id === 'string' && /^sub_[a-zA-Z0-9_-]{1,100}$/.test(id))
    )
      throw new Error(t('invalidSubagentTaskRequest'));
    const pid = portal.state.pid;
    const engine = await readSubagentState(
      portal.state.runtimePath || directory,
      pid,
      store.settings.portalConfigPath || path.join(directory, 'desktop-portal.toml'),
      connection,
    );
    if (!engine || connection !== store.connection || pid !== portal.state.pid) return [];
    const available = await sceneTasks.configure(engine.state_dir);
    const allowed = new Set(available.map((task) => task.id));
    const details = await Promise.all(
      taskIds
        .filter((id) => allowed.has(id))
        .map((id) =>
          readSubagentActivity(engine.state_dir, id, [connection.token, connection.relaySecret]),
        ),
    );
    return connection === store.connection && pid === portal.state.pid ? details : [];
  };
  handle('beings:subagent-task-details', taskDetails);
  const recentHistory = new RecentChatHistory(proxy, () => store.connection);
  handle('beings:recent-chat-history', (endpoint: string) => recentHistory.read(endpoint));
  const subagentConfig = () =>
    readSubagentConfig(directory, store.settings, store.savedConnection?.authMode);
  handle('beings:subagent-config', subagentConfig);
  handle('beings:subagent-status', async () => {
    const [config, snapshot] = await Promise.all([subagentConfig(), taskSnapshot()]);
    return subagentHealth(config, snapshot, portal.state.phase);
  });
  return { taskSnapshot, taskDetails };
}
