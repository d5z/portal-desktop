import { t } from '../locales/work';
import { codexDirectoryProjectId, directoryProject } from '../agent-bridge/project-identity';
import { createHash, randomUUID } from 'node:crypto';
import { access, constants, mkdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { Workspaces } from './workspaces';
import { writeWorkJson } from './persist';
import type { WorkProject } from '../../shared/work/types';
import { workDirectoryKey, type WorkProjectRules } from '../../shared/work/domain';
import { AgentError } from '../agent-bridge/protocol';
import type { WorkData } from './items';

export function codexProjectAliases(projects: WorkProject[]) {
  const aliases = new Map<string, string>();
  for (const project of projects) {
    if (project.executor === 'codex' && project.nativeId)
      aliases.set(codexDirectoryProjectId(project.directory), project.id);
  }
  return aliases;
}

/** Display metadata applies to both local registrations and native discoveries. */
export function namedWorkProject(project: WorkProject, names?: WorkData['projectNames']) {
  if (!names) return project;
  const name =
    names[project.id] ??
    (project.executor === 'codex' && project.nativeId
      ? names[codexDirectoryProjectId(project.directory)]
      : undefined);
  return typeof name === 'string' ? { ...project, name } : project;
}

export function workProjectName(value: unknown) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 200) throw new AgentError(t('projectNameLength'), 400);
  return name;
}

async function projectDirectory(value: unknown) {
  if (typeof value !== 'string' || !path.isAbsolute(value))
    throw new AgentError(t('selectTheProjectFolder'), 400);
  const directory = await realpath(value).catch(() => {
    throw new AgentError(t('projectFolderMissing'), 400);
  });
  if (!(await stat(directory)).isDirectory()) throw new AgentError(t('projectFolderRequired'), 400);
  return directory;
}

export async function prepareWorkProjectDirectory(value: unknown, create: boolean) {
  if (typeof value !== 'string' || !path.isAbsolute(value))
    throw new AgentError(t('absoluteProjectPath'), 400);
  if (!create) return { directory: await projectDirectory(value), create: false };
  const target = path.resolve(value);
  const existing = await realpath(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (existing) {
    if (!(await stat(existing)).isDirectory())
      throw new AgentError(t('projectFolderRequired'), 400);
    return { directory: existing, create: false };
  }
  const parent = await projectDirectory(path.dirname(target));
  return { directory: path.join(parent, path.basename(target)), create: true };
}

export async function resolveExecutionDirectory(value: string) {
  if (!path.isAbsolute(value)) throw new AgentError(t('absoluteWorkdir'), 400);
  try {
    const directory = await realpath(value);
    if (!(await stat(directory)).isDirectory()) throw new AgentError(t('workdirNotFolder'), 400);
    await access(directory, constants.R_OK | constants.W_OK | constants.X_OK);
    return directory;
  } catch (error) {
    if (error instanceof AgentError) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR')
      throw new AgentError(t('workingFolderMissing'), 404);
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS')
      throw new AgentError(t('workingFolderPermissions'), 403);
    throw new AgentError(t('workdirAccessFailed', { message: (error as Error).message }), 500);
  }
}

type PreparedProjectDirectory = Awaited<ReturnType<typeof prepareWorkProjectDirectory>>;

/** Work projects belong to one Being. Imported project metadata carries no directory permission. */
export class WorkProjects {
  private readonly folders: Workspaces;
  private writing: Promise<unknown> = Promise.resolve();
  constructor(
    private directory: string,
    private onSaved?: (endpoint: string) => void,
    private workData?: (endpoint: string) => Promise<WorkData>,
    private workspace: () => string = () => path.dirname(directory),
    owner?: () => string | undefined,
  ) {
    this.folders = new Workspaces(path.join(directory, 'workspaces.json'), workspace, owner);
  }
  private profile(endpoint: string) {
    return createHash('sha256').update(endpoint).digest('hex');
  }
  private file(endpoint: string) {
    return path.join(this.directory, `${this.profile(endpoint)}.json`);
  }
  private get legacyRoot() {
    return path.join(this.directory, 'execution');
  }
  workspaceSetting(endpoint: string) {
    return this.folders.current(this.profile(endpoint));
  }
  managedRoot(endpoint: string, workspace = this.workspaceSetting(endpoint).directory) {
    return path.join(workspace, 'Work', this.profile(endpoint));
  }
  async rememberMigration(endpoint: string, from: string, to: string) {
    await this.folders.save(this.profile(endpoint), [from, to]);
  }
  async changeWorkspace(endpoint: string, selected: string | null, check: () => void) {
    const directory = await resolveExecutionDirectory(selected ?? this.workspace());
    this.requireProjectDirectory(directory);
    check();
    await this.prepareManagedDirectory(directory, this.profile(endpoint));
    await this.folders.save(this.profile(endpoint), [directory], {
      selected: selected !== null ? directory : undefined,
      check,
    });
    this.onSaved?.(endpoint);
  }
  isManagedDirectory(directory: string) {
    return (
      !!directory &&
      (!!directoryProject([{ directory: this.legacyRoot }], directory) ||
        this.folders.contains(directory))
    );
  }
  ownsExecutionDirectory(endpoint: string, directory: string) {
    if (!/^(?:work|session|proj)_[0-9a-f-]{36}$/.test(path.basename(directory))) return false;
    const profile = this.profile(endpoint);
    const parent = workDirectoryKey(path.dirname(directory));
    if (parent === workDirectoryKey(path.join(this.legacyRoot, profile))) return true;
    for (const root of this.folders.roots(profile)) {
      if (parent === workDirectoryKey(path.join(root, 'Work', profile))) return true;
    }
    return false;
  }
  // A Portal process can start outside its workspace only in this Being's
  // managed directory or under a project explicitly registered on this device.
  async permitsWorkdir(endpoint: string, directory: unknown) {
    if (typeof directory !== 'string' || !path.isAbsolute(directory))
      throw new Error(t('invalidProjectFolder'));
    const resolved = await realpath(directory);
    if (this.isManagedDirectory(directory) || this.isManagedDirectory(resolved))
      return (
        this.ownsExecutionDirectory(endpoint, resolved) &&
        workDirectoryKey(directory) === workDirectoryKey(resolved)
      );
    return !!directoryProject(await this.registered(endpoint), resolved);
  }
  async allocateExecutionDirectory(endpoint: string, id = 'session_' + randomUUID()) {
    const workspace = this.workspaceSetting(endpoint).directory;
    const profile = this.profile(endpoint);
    const directory = await this.prepareManagedDirectory(workspace, profile, id);
    await this.folders.save(profile, [workspace]);
    return directory;
  }
  private async prepareManagedDirectory(workspace: string, profile: string, id?: string) {
    let directory = workspace;
    // Check each component before descending so a replaced directory cannot redirect creation.
    try {
      if (workDirectoryKey(await realpath(workspace)) !== workDirectoryKey(workspace))
        throw new AgentError(t('defaultDirectoryMoved'), 403);
      for (const part of id ? ['Work', profile, id] : ['Work', profile]) {
        directory = path.join(directory, part);
        await mkdir(directory, { recursive: true, mode: 0o700 });
        if (workDirectoryKey(await realpath(directory)) !== workDirectoryKey(directory))
          throw new AgentError(t('defaultDirectoryMoved'), 403);
      }
    } catch (error) {
      if (error instanceof AgentError) throw error;
      throw new AgentError(
        t('defaultFolderCreationFailed', { message: (error as Error).message }),
        500,
      );
    }
    return directory;
  }
  private requireProjectDirectory(directory: string) {
    if (this.isManagedDirectory(directory)) throw new AgentError(t('managedFolder'), 403);
  }
  async list(endpoint: string, data?: WorkData): Promise<WorkProject[]> {
    try {
      const value: unknown = JSON.parse(await readFile(this.file(endpoint), 'utf8'));
      if (
        !Array.isArray(value) ||
        !value.every(
          (p) =>
            p &&
            typeof p.id === 'string' &&
            typeof p.name === 'string' &&
            typeof p.directory === 'string' &&
            (p.directory === '' || path.isAbsolute(p.directory)) &&
            Number.isFinite(p.createdAt),
        )
      )
        throw new Error(t('invalidProjectRecord'));
      data ??= await this.workData?.(endpoint);
      const removed = new Set(data?.removedProjects?.map((project) => project.id));
      const removedGoals = new Set(data?.removedGoalIds);
      return (value as WorkProject[])
        .filter((project) => !removed.has(project.id))
        .map((project) =>
          namedWorkProject(
            project.goalId && removedGoals.has(project.goalId)
              ? { ...project, goalId: undefined }
              : project,
            data?.projectNames,
          ),
        );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }
  async registered(endpoint: string) {
    return (await this.list(endpoint)).filter((project) => !project.executor);
  }
  async add(
    endpoint: string,
    input: unknown,
    goalId?: string,
    existingId?: string,
    prepared?: PreparedProjectDirectory,
  ) {
    const value = input as { name?: unknown; directory?: unknown } | null;
    const name =
      value?.name === undefined && value?.directory !== undefined
        ? ''
        : workProjectName(value?.name);
    const directory =
      prepared?.directory ??
      (value?.directory === undefined ? '' : await projectDirectory(value.directory));
    this.requireProjectDirectory(directory);
    return this.update(endpoint, async (projects, data) => {
      if (goalId && data?.removedGoalIds?.includes(goalId))
        throw new AgentError(t('goalNotFound'), 404);
      const existing =
        directory &&
        projects.find(
          (project) =>
            project.directory &&
            workDirectoryKey(project.directory) === workDirectoryKey(directory),
        );
      if (existing) {
        if (goalId && existing.goalId && existing.goalId !== goalId)
          throw new AgentError(t('projectAlreadyLinked'), 409);
        if (goalId) existing.goalId = goalId;
        delete existing.executor;
        delete existing.nativeId;
        return existing;
      }
      if (prepared?.create) await mkdir(directory);
      const project = {
        id: existingId || `proj_${randomUUID()}`,
        name: name || path.basename(directory) || directory,
        directory,
        createdAt: Date.now(),
        goalId,
      };
      projects.push(project);
      return project;
    });
  }
  async attachDirectory(
    endpoint: string,
    id: string,
    input: unknown,
    prepared?: PreparedProjectDirectory,
  ) {
    const directory = prepared?.directory ?? (await projectDirectory(input));
    this.requireProjectDirectory(directory);
    return this.update(endpoint, async (projects) => {
      const project = projects.find((row) => row.id === id);
      if (!project) throw new AgentError(t('projectNotSynced'), 404);
      const key = workDirectoryKey(directory);
      if (project.directory && workDirectoryKey(project.directory) !== key)
        throw new AgentError(t('projectAlreadyHasFolder'), 409);
      if (
        projects.some(
          (row) => row.id !== id && row.directory && workDirectoryKey(row.directory) === key,
        )
      )
        throw new AgentError(t('folderAlreadyLinked'), 409);
      if (prepared?.create && !project.directory) await mkdir(directory);
      project.directory = directory;
      return project;
    });
  }
  setGoal(endpoint: string, project: WorkProject, goalId: string, expectedGoalId?: string) {
    return this.update(endpoint, (projects, data) => {
      if (goalId && data?.removedGoalIds?.includes(goalId))
        throw new AgentError(t('goalNotFound'), 404);
      if (data?.removedProjects?.some((removed) => removed.id === project.id))
        throw new AgentError(t('projectNotSynced'), 404);
      const existing = projects.find(
        (row) =>
          row.id === project.id ||
          (row.directory &&
            project.directory &&
            workDirectoryKey(row.directory) === workDirectoryKey(project.directory)),
      );
      const currentGoalId = existing?.goalId || '';
      if (
        currentGoalId !== goalId &&
        (expectedGoalId !== undefined ? currentGoalId !== expectedGoalId : !!currentGoalId)
      )
        throw new AgentError(t('projectGoalChanged'), 409);
      if (existing) {
        existing.goalId = goalId || undefined;
        return existing;
      }
      if (!path.isAbsolute(project.directory) || !Number.isFinite(project.createdAt))
        throw new AgentError(t('invalidSyncedFolder'), 400);
      const linked = { ...project, goalId: goalId || undefined };
      if (goalId) projects.push(linked);
      return linked;
    });
  }
  setRules(
    endpoint: string,
    project: WorkProject,
    apply: (current?: WorkProjectRules) => WorkProjectRules,
  ) {
    return this.update(endpoint, (projects, data) => {
      if (data?.removedProjects?.some((removed) => removed.id === project.id))
        throw new AgentError(t('projectNotSynced'), 404);
      const existing = projects.find(
        (row) =>
          row.id === project.id ||
          (row.directory &&
            project.directory &&
            workDirectoryKey(row.directory) === workDirectoryKey(project.directory)),
      );
      const rules = apply(existing?.rules ?? project.rules);
      if (existing) {
        existing.rules = rules;
        return existing;
      }
      const saved = { ...project, rules };
      projects.push(saved);
      return saved;
    });
  }
  pruneRemoved(endpoint: string) {
    return this.update(endpoint, () => {});
  }
  withProjects<T>(
    endpoint: string,
    operation: (projects: WorkProject[], data?: WorkData) => T | Promise<T>,
  ) {
    const saved = this.writing.then(async () => {
      const data = await this.workData?.(endpoint);
      return operation(await this.list(endpoint, data), data);
    });
    this.writing = saved.catch(() => {});
    return saved;
  }
  private update<T>(
    endpoint: string,
    change: (projects: WorkProject[], data?: WorkData) => T | Promise<T>,
  ) {
    return this.withProjects(endpoint, async (projects, data) => {
      const project = await change(projects, data);
      await writeWorkJson(this.file(endpoint), projects);
      this.onSaved?.(endpoint);
      return project;
    });
  }
}
