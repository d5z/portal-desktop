import { permissionSubject } from '../portal/service-record';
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
  // Listing and detail reads share the same authorization, including credential
  // changes at an unchanged endpoint during asynchronous ledger or log reads.
  const readTaskScope = async () => {
    const revision = store.connectionRevision;
    const connection = store.connection;
    const subject = connection && permissionSubject(connection);
    const endpoint = connection?.endpoint || '';
    const settings = store.settings,
      phase = portal.state.phase,
      pid = portal.state.pid;
    const current = () =>
      revision === store.connectionRevision &&
      endpoint === store.connection?.endpoint &&
      subject === (store.connection && permissionSubject(store.connection)) &&
      settings.portalConfigPath === store.settings.portalConfigPath &&
      phase === portal.state.phase &&
      pid === portal.state.pid;
    const subagent = await readSubagentState(
      portal.state.runtimePath || directory,
      pid,
      settings.portalConfigPath || path.join(directory, 'desktop-portal.toml'),
      endpoint,
    );
    const tasks = current()
      ? await sceneTasks.configure(subagent?.state_dir, subject ?? undefined)
      : [];
    return { endpoint, current, tasks, subagent, phase, connection };
  };
  const taskSnapshot = async () => {
    const { endpoint, current: isCurrent, tasks, subagent, phase } = await readTaskScope();
    const current = isCurrent();
    return {
      endpoint,
      tasks: current ? tasks : [],
      subagentReady: subagent?.ready === true && phase === 'connected' && current,
      ...(subagent && current
        ? {
            subagentConfigured: subagent.configured,
            subagentEnabled: subagent.enabled,
            ...(subagent.disabledAt && { subagentDisabledAt: subagent.disabledAt }),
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
    if (
      endpoint !== store.connection?.endpoint ||
      !Array.isArray(taskIds) ||
      taskIds.length > 200 ||
      !taskIds.every((id) => typeof id === 'string' && /^sub_[a-zA-Z0-9_-]{1,100}$/.test(id))
    )
      throw new Error(t('invalidSubagentTaskRequest'));
    const { subagent, tasks, connection, current } = await readTaskScope();
    if (!subagent || !current()) return [];
    const allowed = new Set(tasks.map((task) => task.id));
    const details = await Promise.all(
      taskIds
        .filter((id) => allowed.has(id))
        .map((id) =>
          readSubagentActivity(subagent.state_dir, id, [
            connection?.token || '',
            connection?.relaySecret || '',
          ]),
        ),
    );
    return current() ? details : [];
  };
  handle('beings:subagent-task-details', taskDetails);
  const recentHistory = new RecentChatHistory(proxy, () => store.connection);
  handle('beings:recent-chat-history', (endpoint: string) => recentHistory.read(endpoint));
  handle('beings:subagent-config', () => readSubagentConfig(directory, store.settings));
  handle('beings:subagent-status', async () => {
    const [config, snapshot] = await Promise.all([
      readSubagentConfig(directory, store.settings),
      taskSnapshot(),
    ]);
    return subagentHealth(config, snapshot, portal.state.phase);
  });
  async function legacyTasks(subject?: string) {
    const { current, subagent, connection } = await readTaskScope();
    if (!connection || !current() || !subagent?.state_dir) return;
    const tasks = await sceneTasks.read(subject, true);
    if (current()) return { directory: subagent.state_dir, tasks };
  }
  return { taskSnapshot, taskDetails, legacyTasks };
}
