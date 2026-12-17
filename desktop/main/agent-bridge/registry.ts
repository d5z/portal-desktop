import { t } from '../locales/subagent';
import { readFile, rename, writeFile } from 'node:fs/promises';
import type { SceneTask } from '../../shared/subagent/tasks';
import type { WorkProject } from '../../shared/work/types';
import { workDirectoryKey, type WorkModelSelection } from '../../shared/work/domain';
import type {
  ExecutorPermission,
  WorkAgentConnection,
  WorkRunPolicy,
} from '../../shared/work/executor';
import { AgentError, agentTaskId } from './protocol';
import type { AgentAdapter, AgentDescriptor, AgentSnapshot } from './types';
import { workExecutionDisabled } from './permissions';

/** Add an adapter here; Work and Being need no executor-specific branches. */
export class AgentBridge {
  private adapters = new Map<string, AgentAdapter>();
  private cached?: Promise<AgentSnapshot & { agents: AgentDescriptor[] }>;
  private refreshedAt = 0;
  private selectionKey = '';
  private permissions = new Map<string, ExecutorPermission>();
  private disabled = new Set<string>();
  private installing = new Map<string, Promise<void>>();
  private saving: Promise<unknown> = Promise.resolve();
  constructor(
    adapters: AgentAdapter[],
    private settingsFile?: string,
    private installers: Partial<Record<string, () => Promise<void>>> = {},
  ) {
    for (const adapter of adapters) this.register(adapter);
  }
  register(adapter: AgentAdapter) {
    if (this.adapters.has(adapter.id)) throw new Error(t('duplicateExecutor', { id: adapter.id }));
    adapter.permission = () => this.permissions.get(adapter.id) ?? 'follow';
    this.adapters.set(adapter.id, adapter);
    this.invalidate();
  }
  adapter(id: string) {
    const adapter = this.adapters.get(id);
    if (!adapter) throw new AgentError(t('unknownExecutor'), 400);
    return adapter;
  }
  hasNative(id: string) {
    return !!this.adapters.get(id)?.native;
  }
  invalidate() {
    this.cached = undefined;
  }
  async loadSettings() {
    if (!this.settingsFile) return;
    // Until the file is validated, do not run an executor with an unknown override.
    this.disabled = new Set(this.adapters.keys());
    const raw = await readFile(this.settingsFile, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    const settings = raw === undefined ? [] : JSON.parse(raw);
    const disabled = Array.isArray(settings) ? settings : settings?.disabled;
    if (!Array.isArray(disabled) || disabled.some((id) => typeof id !== 'string'))
      throw new Error(t('invalidConnection'));
    const permissions = settings.permissions === undefined ? {} : settings.permissions;
    if (!permissions || typeof permissions !== 'object' || Array.isArray(permissions))
      throw new Error(t('invalidConnection'));
    const choices = new Map<string, ExecutorPermission>();
    for (const [id, choice] of Object.entries(permissions)) {
      if (id !== 'internal' && !this.adapters.has(id)) {
        // Retain preferences for temporarily absent executors across other edits.
        if (typeof choice === 'string') choices.set(id, choice as ExecutorPermission);
        continue;
      }
      const selected = this.options(id).find((option) => option === choice);
      if (!selected) throw new Error(t('invalidConnection'));
      choices.set(id, selected);
    }
    this.permissions = choices;
    this.disabled = new Set(disabled);
    this.invalidate();
  }
  executionEnabled(id: string) {
    return !this.disabled.has(id);
  }
  private options(id: string): readonly ExecutorPermission[] {
    return id === 'internal'
      ? ['follow', 'supervised', 'full-access']
      : (this.adapter(id).permissionOptions ?? []);
  }
  permissionSettings(id: string) {
    const permissionOptions = this.options(id);
    return permissionOptions.length
      ? { permissionOptions, permission: this.permissions.get(id) ?? ('follow' as const) }
      : {};
  }
  setPermission(id: string, value: unknown) {
    const permission = this.options(id).find((option) => option === value);
    if (!permission) throw new AgentError(t('invalidConnection'), 400);
    return this.save(id, { permission });
  }
  setExecutionEnabled(id: string, enabled: boolean) {
    this.adapter(id);
    return this.save(id, { enabled });
  }
  private save(id: string, change: { enabled: boolean } | { permission: ExecutorPermission }) {
    const save = this.saving.then(async () => {
      const disabled = new Set(this.disabled);
      const permissions = new Map(this.permissions);
      if ('enabled' in change) {
        if (change.enabled) disabled.delete(id);
        else disabled.add(id);
      } else if (change.permission === 'follow') permissions.delete(id);
      else permissions.set(id, change.permission);
      if (this.settingsFile) {
        const data = { disabled: [...disabled], permissions: Object.fromEntries(permissions) };
        await writeFile(this.settingsFile + '.tmp', JSON.stringify(data), { mode: 0o600 });
        await rename(this.settingsFile + '.tmp', this.settingsFile);
      }
      this.permissions = permissions;
      this.disabled = disabled;
      this.invalidate();
      return { id, ...change };
    });
    this.saving = save.catch(() => {});
    return save;
  }
  private executionStatus(descriptor: AgentDescriptor) {
    return this.executionEnabled(descriptor.id)
      ? descriptor
      : { ...descriptor, canExecute: false, message: workExecutionDisabled() };
  }
  async connections(): Promise<WorkAgentConnection[]> {
    return Promise.all(
      [...this.adapters.values()].map(async (adapter) => {
        let status: AgentDescriptor = { id: adapter.id, name: adapter.name, available: false };
        try {
          status = await adapter.status();
          const runtime = status.available ? await adapter.probe?.() : undefined;
          return {
            ...this.executionStatus(status),
            ...this.permissionSettings(adapter.id),
            enabled: this.executionEnabled(adapter.id),
            ...(runtime && { runtime }),
            ...(this.installers[adapter.id] && {
              canInstall: !status.available,
              installing: this.installing.has(adapter.id),
            }),
            diagnostic: status.available ? undefined : 'unavailable',
          };
        } catch (error) {
          return {
            ...status,
            ...this.permissionSettings(adapter.id),
            enabled: this.executionEnabled(adapter.id),
            available: false,
            canExecute: false,
            diagnostic: 'error',
            message:
              error instanceof AgentError
                ? t('connectionError', { status: error.status })
                : t('connectionFailed'),
          };
        }
      }),
    );
  }
  install(id: string) {
    const adapter = this.adapter(id);
    const install = this.installers[id];
    if (!install) throw new AgentError(t('installGuide'), 400);
    const pending = this.installing.get(id);
    if (pending) return pending;
    const operation = (async () => {
      if ((await adapter.status()).available) throw new AgentError(t('alreadyInstalled'), 409);
      await install();
      if (!(await adapter.status()).available) throw new AgentError(t('detectionFailed'), 502);
    })().finally(() => {
      this.installing.delete(id);
      this.invalidate();
    });
    this.installing.set(id, operation);
    return operation;
  }
  snapshot(taskIds: string[] = []) {
    const key = JSON.stringify(taskIds);
    if (key !== this.selectionKey) {
      this.selectionKey = key;
      this.invalidate();
    }
    if (this.cached && Date.now() - this.refreshedAt < 1500) return this.cached;
    this.refreshedAt = Date.now();
    return (this.cached = (async () => {
      const rows = await Promise.all(
        [...this.adapters.values()].map(async (adapter) => {
          let descriptor: AgentDescriptor = {
            id: adapter.id,
            name: adapter.name,
            available: false,
          };
          try {
            descriptor = this.executionStatus(await adapter.status());
            if (!descriptor.available) return { descriptor, projects: [], tasks: [] };
            const prefix = `agent_${adapter.id}_`;
            return {
              descriptor,
              ...(await adapter.list(
                new Set(
                  taskIds
                    .filter((id) => id.startsWith(prefix))
                    .map((id) => id.slice(prefix.length)),
                ),
              )),
            };
          } catch (error) {
            return {
              descriptor: { ...descriptor, available: false, message: (error as Error).message },
              projects: [],
              tasks: [],
            };
          }
        }),
      );
      return {
        agents: rows.map((row) => row.descriptor),
        projects: rows.flatMap((row) => row.projects),
        tasks: rows.flatMap((row) => row.tasks),
      };
    })());
  }
  async start(
    executor: string,
    directory: string,
    message: string,
    modelSelection?: WorkModelSelection,
    onCreated?: (nativeId: string, policy?: WorkRunPolicy) => Promise<void>,
    managedWorkspace?: boolean,
  ) {
    const adapter = this.adapter(executor);
    if (!this.executionEnabled(executor)) throw new AgentError(workExecutionDisabled(), 403);
    const nativeId =
      onCreated || managedWorkspace
        ? await adapter.start(directory, message, modelSelection, onCreated, managedWorkspace)
        : await adapter.start(directory, message, modelSelection);
    this.invalidate();
    return { task_id: agentTaskId(executor, nativeId) };
  }
  async read(task: Pick<SceneTask, 'executor' | 'nativeId'>) {
    return this.adapter(task.executor!).read(task.nativeId!);
  }
  async send(task: SceneTask, message: string, replayTurnId?: string) {
    if (!this.executionEnabled(task.executor!)) throw new AgentError(workExecutionDisabled(), 403);
    const turn = await this.adapter(task.executor!).send(task.nativeId!, message, replayTurnId);
    this.invalidate();
    return turn;
  }
  async steer(task: SceneTask, message: string) {
    if (!this.executionEnabled(task.executor!)) throw new AgentError(workExecutionDisabled(), 403);
    const adapter = this.adapter(task.executor!);
    if (!adapter.steer) throw new AgentError(t('steerUnsupported'), 409);
    await adapter.steer(task.nativeId!, message);
  }
  async cancel(task: SceneTask) {
    await this.adapter(task.executor!).cancel(task.nativeId!);
    this.invalidate();
  }
  async connect(id: string) {
    const adapter = this.adapter(id);
    if (!adapter.connect) throw new AgentError(t('pluginUnnecessary'), 400);
    await adapter.connect();
    this.invalidate();
  }
  close() {
    for (const adapter of this.adapters.values()) adapter.close();
  }
}
/** Local registrations win. Native projects with the same canonical directory share one group. */
export function mergeProjects(local: WorkProject[], imported: WorkProject[]) {
  const projects = new Map<string, WorkProject>();
  for (const project of [...local, ...imported]) {
    const key = project.directory ? workDirectoryKey(project.directory) : project.id;
    if (!projects.has(key)) projects.set(key, project);
  }
  return [...projects.values()];
}
