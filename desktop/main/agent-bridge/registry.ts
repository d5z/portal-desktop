import { gt, valid } from 'semver';
import { NativeRequests } from './native-requests';
import { probeWorkCLI } from './cli';
import { signInArgs, signedIn } from './catalog';
import { openAgentTerminal } from './terminal';
import { t } from '../locales/subagent';
import { readFile, rename, writeFile } from 'node:fs/promises';
import type { SceneTask } from '../../shared/subagent/tasks';
import type { WorkProject } from '../../shared/work/types';
import { workDirectoryKey, type WorkModelSelection } from '../../shared/work/domain';
import type {
  ExecutorPermission,
  WorkAgentConnection,
  WorkCLIUpdateMode,
  WorkRunPolicy,
} from '../../shared/work/executor';
import { AgentError, agentTaskId } from './protocol';
import type {
  AdmitTurn,
  AgentAdapter,
  AgentDescriptor,
  AgentFile,
  AgentSnapshot,
  AgentTurnTarget,
} from './types';
import type { CLIAction, CLIInstaller } from './managed-cli';
import { workExecutionDisabled } from './permissions';

function updateMode(value: unknown): WorkCLIUpdateMode {
  if (value === 'off' || value === 'remind' || value === 'auto') return value;
  throw new AgentError(t('invalidConnection'), 400);
}

export const agentSnapshotCacheMs = 1500;

// A live status is optional for Work summaries. Leave time for the caller to
// return the last committed receipt within the local command deadline.
export async function readLiveStatus<T>(operation: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation.catch(() => undefined),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), 2000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function selectedIds(adapter: AgentAdapter, taskIds: readonly string[]) {
  const prefix = `agent_${adapter.id}_`;
  return new Set(
    taskIds.filter((id) => id.startsWith(prefix)).map((id) => id.slice(prefix.length)),
  );
}

/** Add an adapter here; Work and Being need no executor-specific branches. */
export class AgentBridge {
  readonly nativeRequests = new NativeRequests(() => this.invalidate());
  private adapters = new Map<string, AgentAdapter>();
  private readonly historyProjects = new Map<string, WorkProject[]>();
  private cached?: Promise<AgentSnapshot & { agents: AgentDescriptor[] }>;
  private refreshedAt = 0;
  private selectionKey = '';
  private selecting = new Map<string, Promise<SceneTask[]>>();
  private permissions = new Map<string, ExecutorPermission>();
  private disabled = new Set<string>();
  private signedOut = new Set<string>();
  private diagnosticsRevision = 0;
  private defaultAgent?: string;
  // Preserve older clients’ settings on disk only. They never reach login or Work.
  private legacyTerminalOptions?: unknown;
  private installing = new Map<string, { action: CLIAction; job: Promise<{ changed: boolean }> }>();
  private mode: WorkCLIUpdateMode = 'off';
  private updates = new Map<string, string>();
  private checking?: Promise<void>;
  private closed = false;
  private opening = new Set<string>();
  private saving: Promise<unknown> = Promise.resolve();
  constructor(
    adapters: AgentAdapter[],
    private settingsFile?: string,
    private installers: Partial<Record<string, CLIInstaller>> = {},
    private latest?: (id: string) => Promise<string | undefined>,
  ) {
    for (const adapter of adapters) this.register(adapter);
  }
  register(adapter: AgentAdapter) {
    if (this.adapters.has(adapter.id)) throw new Error(t('duplicateExecutor', { id: adapter.id }));
    adapter.permission = () => this.permissions.get(adapter.id) ?? 'follow';
    adapter.nativeRequests = this.nativeRequests;
    this.adapters.set(adapter.id, adapter);
    this.invalidate();
  }
  adapter(id: string) {
    const adapter = this.adapters.get(id);
    if (!adapter) throw new AgentError(t('unknownExecutor'), 400);
    return adapter;
  }
  executorIds() {
    return [...this.adapters.keys()];
  }
  hasNative(id: string) {
    return !!this.adapters.get(id)?.native;
  }
  invalidate() {
    this.cached = undefined;
    this.selecting.clear();
  }
  async loadSettings() {
    if (!this.settingsFile) return;
    // Until the file is validated, do not run an executor with an unknown override.
    this.disabled = new Set(this.adapters.keys());
    this.permissions.set('internal', 'supervised');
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
    if (settings.defaultAgent !== undefined && typeof settings.defaultAgent !== 'string')
      throw new Error(t('invalidConnection'));
    this.mode = updateMode(settings.updateMode ?? 'off');
    this.defaultAgent = settings.defaultAgent;
    this.legacyTerminalOptions = settings.terminalOptions;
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
  newSessionSettings(id: string): Pick<AgentDescriptor, 'defaultAgent'> {
    return this.defaultAgent === id ? { defaultAgent: true } : {};
  }
  setDefaultAgent(value: unknown) {
    if (
      value !== null &&
      (typeof value !== 'string' || (value !== 'internal' && !this.adapters.has(value)))
    )
      throw new AgentError(t('invalidConnection'), 400);
    return this.save('internal', { defaultAgent: value });
  }
  get updateMode() {
    return this.mode;
  }
  get checkingUpdates() {
    return this.mode !== 'off' && !!this.checking;
  }
  setUpdateMode(value: unknown) {
    return this.save('internal', { updateMode: updateMode(value) });
  }
  private save(
    id: string,
    change:
      | { enabled: boolean }
      | { permission: ExecutorPermission }
      | { updateMode: WorkCLIUpdateMode }
      | { defaultAgent: string | null },
  ) {
    const save = this.saving.then(async () => {
      const disabled = new Set(this.disabled);
      let defaultAgent = this.defaultAgent;
      const permissions = new Map(this.permissions);
      const mode = 'updateMode' in change ? change.updateMode : this.mode;
      if ('enabled' in change) {
        if (change.enabled) disabled.delete(id);
        else {
          disabled.add(id);
          if (defaultAgent === id) defaultAgent = undefined;
        }
      } else if ('defaultAgent' in change) {
        if (change.defaultAgent && disabled.has(change.defaultAgent))
          throw new AgentError(workExecutionDisabled(), 403);
        defaultAgent = change.defaultAgent ?? undefined;
      } else if ('permission' in change) {
        if (change.permission === 'follow') permissions.delete(id);
        else permissions.set(id, change.permission);
      }
      if (this.settingsFile) {
        const data = {
          updateMode: mode,
          defaultAgent,
          terminalOptions: this.legacyTerminalOptions,
          disabled: [...disabled],
          permissions: Object.fromEntries(permissions),
        };
        await writeFile(this.settingsFile + '.tmp', JSON.stringify(data), { mode: 0o600 });
        await rename(this.settingsFile + '.tmp', this.settingsFile);
      }
      this.mode = mode;
      this.defaultAgent = defaultAgent;
      if (mode === 'off') this.updates.clear();
      this.permissions = permissions;
      this.disabled = disabled;
      this.invalidate();
      return { id, ...change };
    });
    this.saving = save.catch(() => {});
    return save;
  }
  private executionStatus(
    descriptor: AgentDescriptor,
    signedOut = this.signedOut.has(descriptor.id),
  ) {
    if (!this.executionEnabled(descriptor.id))
      return { ...descriptor, canExecute: false, message: workExecutionDisabled() };
    if (descriptor.available && signedOut)
      return {
        ...descriptor,
        canExecute: false,
        message: t('agentSignInRequired', { name: descriptor.name }),
      };
    return descriptor;
  }
  async descriptor(id: string): Promise<AgentDescriptor | undefined> {
    const adapter = this.adapters.get(id);
    if (!adapter) return;
    try {
      return this.executionStatus(await adapter.status());
    } catch (error) {
      return { id, name: adapter.name, available: false, message: (error as Error).message };
    }
  }
  async configureExecutable(
    id: string,
    choose: ((name: string) => Promise<string | null>) | null,
    check: () => void,
  ) {
    const agent = this.adapters.get(id);
    if (!agent?.cli || !signInArgs.has(id)) throw new AgentError(t('invalidConnection'), 400);
    const { cli } = agent;
    if (this.closed || this.installing.has(id) || this.opening.has(id) || cli.busy())
      throw new AgentError(t('cliBusy'), 409);
    this.opening.add(id);
    try {
      const file = choose ? await choose(agent.name) : null;
      if (choose && !file) return { changed: false };
      check();
      const result = await cli.setExecutable(file, () => {
        check();
        return !this.closed;
      });
      if (result.changed) {
        this.signedOut.delete(id);
        this.diagnosticsRevision++;
        this.invalidate();
      }
      return result;
    } finally {
      this.opening.delete(id);
    }
  }
  async login(id: string) {
    const cli = this.adapters.get(id)?.cli;
    const login = signInArgs.get(id);
    if (!cli || !login) throw new AgentError(t('invalidConnection'), 400);
    if (this.installing.has(id) || this.opening.has(id) || cli.busy())
      throw new AgentError(t('cliBusy'), 409);
    this.opening.add(id);
    try {
      const { command, source } = await cli.lookup();
      if (!command) throw new AgentError(t('cliSourceMissing'), 409);
      if (this.closed || cli.busy()) throw new AgentError(t('cliBusy'), 409);
      if (!this.executionEnabled(id)) throw new AgentError(workExecutionDisabled(), 403);
      await openAgentTerminal(command, login);
      if (source === 'managed') cli.retainRelease();
    } finally {
      this.opening.delete(id);
    }
  }
  async connections(onAvailabilityChanged?: () => void): Promise<WorkAgentConnection[]> {
    const revision = ++this.diagnosticsRevision;
    const rows = await Promise.all(
      [...this.adapters.values()].map(async (adapter): Promise<WorkAgentConnection> => {
        const { id, name, cli } = adapter;
        let status: AgentDescriptor = { id, name, available: false };
        const controls: Partial<WorkAgentConnection> = {
          ...this.permissionSettings(id),
          ...this.newSessionSettings(id),
          enabled: this.executionEnabled(id),
        };
        try {
          status = await adapter.status();
          let runtime: WorkAgentConnection['runtime'] | void = undefined;
          if (cli) {
            const { source, managed, external, command, executable } = await cli.lookup();
            const login = signInArgs.get(id);
            if (login) {
              controls.executable = executable;
              controls.command = id === 'agv' ? 'agy' : id;
            }
            controls.source = source;
            controls.canSwitchSource = !!(
              managed &&
              (external || (source === 'external' && executable))
            );
            controls.canInstall = !!this.installers[id] && !managed;
            controls.canUpgrade = !!this.installers[id] && source === 'managed';
            controls.cliBusy = cli.busy() || this.opening.has(id);
            controls.installing = this.installing.has(id);
            controls.canLogin = !!command && !!login;
            if (command) controls.signedIn = await signedIn(id, command);
          }
          if (status.available) runtime = await adapter.probe?.();
          const latest = this.updates.get(id);
          if (
            controls.canUpgrade &&
            latest &&
            runtime?.version &&
            valid(runtime.version) &&
            gt(latest, runtime.version)
          )
            controls.latestVersion = latest;
          return {
            ...this.executionStatus(status, controls.signedIn === false),
            ...controls,
            ...(runtime && { runtime }),
            diagnostic: status.available ? undefined : 'unavailable',
          };
        } catch (error) {
          return {
            ...status,
            ...controls,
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
    // Reuse explicit sign-out evidence in Work snapshots without probing on each poll.
    // Keep history readable and discard a slow response from an earlier refresh.
    if (
      revision === this.diagnosticsRevision &&
      !this.closed &&
      rows.some((row) => this.signedOut.has(row.id) !== (row.signedIn === false))
    ) {
      this.signedOut = new Set(rows.filter((row) => row.signedIn === false).map((row) => row.id));
      this.invalidate();
      onAvailabilityChanged?.();
    }
    return rows;
  }

  // A sign-in terminal can keep the current release in use after launch.
  checkUpdates() {
    if (!this.latest || this.mode === 'off' || this.closed) return Promise.resolve();
    return (this.checking ??= this.checkManaged(this.latest).finally(() => {
      this.checking = undefined;
    }));
  }
  private async checkManaged(latest: (id: string) => Promise<string | undefined>) {
    for (const { id, cli } of this.adapters.values()) {
      if (
        !cli ||
        !this.installers[id] ||
        this.installing.has(id) ||
        this.opening.has(id) ||
        cli.busy()
      )
        continue;
      if (this.closed || this.mode === 'off') return;
      try {
        const { source, command } = await cli.lookup();
        if (source !== 'managed' || !command) continue;
        const version = valid(await latest(id));
        if (!version || this.closed || this.updateMode === 'off') continue;
        this.updates.set(id, version);
        if (this.mode !== 'auto' || !this.executionEnabled(id) || cli.retained) continue;
        const current = await probeWorkCLI(command.program, command.args, command.env);
        if (
          current &&
          valid(current) &&
          gt(version, current) &&
          this.updateMode === 'auto' &&
          !this.closed &&
          !cli.retained &&
          !cli.busy() &&
          !this.installing.has(id)
        )
          await this.install(id, 'upgrade', true);
      } catch {
        // An offline registry or a failed candidate must not disable other agents.
        // Explicit upgrades return their diagnostics through the normal Work route.
      }
    }
  }
  install(id: string, action: CLIAction = 'install', automatic = false) {
    const cli = this.adapters.get(id)?.cli;
    if (this.opening.has(id)) throw new AgentError(t('cliBusy'), 409);
    if (!cli) throw new AgentError(t('installGuide'), 400);
    const pending = this.installing.get(id);
    if (pending) {
      if (pending.action !== action) throw new AgentError(t('cliChangePending'), 409);
      return pending.job;
    }
    const job = cli
      .change(
        action,
        this.installers[id],
        () =>
          !this.closed &&
          (!automatic || (this.mode === 'auto' && this.executionEnabled(id) && !cli.retained)),
      )
      .then((result) => {
        if (result.changed) {
          this.signedOut.delete(id);
          this.diagnosticsRevision++;
        }
        return result;
      })
      .finally(() => {
        this.installing.delete(id);
        this.invalidate();
      });
    this.installing.set(id, { action, job });
    return job;
  }
  async selectedTasks(taskIds: readonly string[], { strict = false } = {}) {
    const wanted = new Set(taskIds);
    const groups = await Promise.all(
      [...this.adapters.values()].map(async (adapter) => {
        const ids = selectedIds(adapter, taskIds);
        if (!ids.size) return [];
        const key = JSON.stringify([adapter.id, ...[...ids].sort()]);
        let pending = this.selecting.get(key);
        if (!pending) {
          pending = this.descriptor(adapter.id)
            .then(async (agent) => {
              if (!agent?.available && !adapter.localHistory)
                throw new AgentError(t('connectionFailed'), 503);
              return adapter.selectedTasks
                ? adapter.selectedTasks(ids)
                : (await adapter.list(ids)).tasks;
            })
            .finally(() => {
              if (this.selecting.get(key) === pending) this.selecting.delete(key);
            });
          this.selecting.set(key, pending);
        }
        const tasks = await readLiveStatus(pending);
        const selected = tasks?.filter((task) => wanted.has(task.id)) ?? [];
        // A failed direct lookup cannot establish that a session is absent.
        if (strict && (!tasks || (adapter.selectedTasks && selected.length !== ids.size)))
          throw new AgentError(t('connectionFailed'), 503);
        return selected;
      }),
    );
    return groups.flat();
  }
  snapshot(
    taskIds: string[] = [],
    { discover = false, projectIds = [] }: { discover?: boolean; projectIds?: string[] } = {},
  ) {
    const key = JSON.stringify([taskIds, projectIds, discover]);
    if (key !== this.selectionKey) {
      this.selectionKey = key;
      this.cached = undefined;
    }
    if (this.cached && Date.now() - this.refreshedAt < agentSnapshotCacheMs) return this.cached;
    this.refreshedAt = Date.now();
    return (this.cached = (async () => {
      const rows = await Promise.all(
        [...this.adapters.values()].map(async (adapter) => {
          const descriptor = (await this.descriptor(adapter.id))!;
          if (!descriptor.available && !adapter.localHistory)
            return { descriptor, projects: [], tasks: [] };
          try {
            if (discover && adapter.discover) {
              const inventory = await adapter.discover();
              this.historyProjects.set(adapter.id, inventory.projects);
              // An unselected transcript stays in the main process.
              const tasks: SceneTask[] = inventory.tasks.map(
                ({ userMessage: _prompt, resultPreview: _answer, ...row }) => row,
              );
              return {
                descriptor: { ...descriptor, historyAvailable: true as const },
                projects: inventory.projects,
                tasks,
              };
            }
            const selected = await adapter.list(selectedIds(adapter, taskIds));
            // A project with no selected sessions needs a lookup only on cold start.
            const extra = projectIds.filter(
              (id) =>
                id.startsWith(adapter.id + '_project_') &&
                !selected.projects.some((row) => row.id === id),
            );
            if (adapter.discover && extra.length) {
              let inventory = this.historyProjects.get(adapter.id);
              if (!inventory) {
                inventory = (await adapter.discover()).projects;
                this.historyProjects.set(adapter.id, inventory);
              }
              const projects = [
                ...selected.projects,
                ...inventory.filter((row) => extra.includes(row.id)),
              ];
              return { descriptor, projects, tasks: selected.tasks };
            }
            return { descriptor, ...selected };
          } catch (error) {
            return {
              descriptor: {
                ...descriptor,
                available: false,
                message:
                  discover && adapter.discover ? t('historyReadFailed') : (error as Error).message,
              },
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
    files?: AgentFile[],
  ) {
    const adapter = this.adapter(executor);
    if (!this.executionEnabled(executor)) throw new AgentError(workExecutionDisabled(), 403);
    const nativeId =
      onCreated || managedWorkspace || files
        ? await adapter.start(
            directory,
            message,
            modelSelection,
            onCreated,
            managedWorkspace,
            ...(files ? [files] : []),
          )
        : await adapter.start(directory, message, modelSelection);
    this.invalidate();
    return { task_id: agentTaskId(executor, nativeId) };
  }
  async read(task: Pick<SceneTask, 'executor' | 'nativeId'>) {
    return this.adapter(task.executor!).read(task.nativeId!);
  }
  async send(
    task: SceneTask,
    message: string,
    target?: AgentTurnTarget,
    files?: AgentFile[],
    admit?: AdmitTurn,
  ) {
    const adapter = this.adapter(task.executor!);
    if (!adapter.admitsTurn && admit) await admit();
    if (task.historyOnly) throw new AgentError(t('historyOnly'), 409);
    if (
      !this.executionEnabled(task.executor!) ||
      (task.runtimeExecutor && !this.executionEnabled(task.runtimeExecutor))
    )
      throw new AgentError(workExecutionDisabled(), 403);
    const turn = adapter.admitsTurn
      ? await adapter.send(task.nativeId!, message, target, files, admit)
      : await adapter.send(task.nativeId!, message, target, ...(files ? [files] : []));
    this.invalidate();
    return turn;
  }
  async steer(task: SceneTask, message: string, expectedTurnId: string) {
    if (!this.executionEnabled(task.executor!)) throw new AgentError(workExecutionDisabled(), 403);
    const adapter = this.adapter(task.executor!);
    if (!adapter.steer) throw new AgentError(t('steerUnsupported'), 409);
    await adapter.steer(task.nativeId!, message, expectedTurnId);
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
    this.closed = true;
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
