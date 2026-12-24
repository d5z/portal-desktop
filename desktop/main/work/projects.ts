import { t } from '../locales/work';
import { codexDirectoryProjectId, directoryProject } from '../agent-bridge/project-identity';
import { randomUUID } from 'node:crypto';
import { access, constants, mkdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { Workspaces } from './workspaces';
import { workStorageKey, writeWorkJson } from './persist';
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

async function projectTarget(value: unknown, create: boolean) {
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

export async function prepareWorkProjectDirectory(
  value: unknown,
  create: boolean,
  current: () => void,
) {
  const target = await projectTarget(value, create);
  const identity = async (folder: string) => {
    const info = await stat(folder, { bigint: true });
    if (!info.isDirectory() || !info.ino) throw new AgentError(t('projectDirectoryChanged'), 409);
    return [info.dev, info.ino, info.birthtimeNs].join(':');
  };
  const folder = target.create ? path.dirname(target.directory) : target.directory;
  const object = await identity(folder);
  return {
    ...target,
    current,
    review: undefined as RegistrationReview | undefined,
    object,
    createdObject: () => identity(target.directory),
    async check() {
      const next = await projectTarget(value, create);
      if (
        next.directory !== target.directory ||
        next.create !== target.create ||
        (await identity(folder)) !== object
      )
        throw new AgentError(t('projectDirectoryChanged'), 409);
      current();
    },
  };
}

export async function resolveExecutionDirectory(value: string, write = false) {
  if (!path.isAbsolute(value)) throw new AgentError(t('absoluteWorkdir'), 400);
  try {
    const directory = await realpath(value);
    if (!(await stat(directory)).isDirectory()) throw new AgentError(t('workdirNotFolder'), 400);
    await access(directory, constants.R_OK | constants.X_OK | (write ? constants.W_OK : 0));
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

type Registration = { id: string; attach: boolean; scope: string; project: string };
type RegistrationReview = {
  submission: object;
  attach: boolean;
  request: string;
  previous: string;
  remember: boolean;
};
type PreparedProjectDirectory = Awaited<ReturnType<typeof prepareWorkProjectDirectory>>;

function projectVersion(project?: WorkProject) {
  return JSON.stringify(
    (project && [
      project.id,
      project.createdAt,
      project.directory,
      project.name,
      project.goalId,
      project.executor,
      project.nativeId,
    ]) ||
      null,
  );
}

function checkProject(prepared: PreparedProjectDirectory | undefined, project?: WorkProject) {
  if (prepared?.review && prepared.review.previous !== projectVersion(project))
    throw new AgentError(t('projectDirectoryChanged'), 409);
}

/** Work projects belong to one Being. Imported project metadata carries no directory permission. */
export class WorkProjects {
  private readonly folders: Workspaces;
  private writing: Promise<unknown> = Promise.resolve();
  // A submission can retrieve its completed registration, never repeat a write.
  private receipts = new WeakMap<object, Set<string>>();
  constructor(
    private directory: string,
    private onSaved?: (endpoint: string) => void,
    private workData?: (endpoint: string) => Promise<WorkData>,
    readonly workspace: () => string = () => path.dirname(directory),
    private readonly subject?: string,
  ) {
    this.folders = new Workspaces(path.join(directory, 'workspaces.json'), workspace);
  }
  private profile(endpoint: string) {
    return workStorageKey(endpoint, this.subject);
  }
  private file(endpoint: string) {
    return path.join(this.directory, `${this.profile(endpoint)}.json`);
  }
  private get legacyRoot() {
    return path.join(this.directory, 'execution');
  }
  managedRoot(endpoint: string, workspace = this.workspace()) {
    return path.join(workspace, 'Work', this.profile(endpoint));
  }
  async rememberMigration(endpoint: string, from: string, to: string) {
    await this.folders.save(this.profile(endpoint), [from, to]);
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
    const workspace = this.workspace();
    const profile = this.profile(endpoint);
    let directory = workspace;
    // Check each component before descending so a replaced directory cannot redirect creation.
    try {
      if (workDirectoryKey(await realpath(workspace)) !== workDirectoryKey(workspace))
        throw new AgentError(t('defaultDirectoryMoved'), 403);
      for (const part of ['Work', profile, id]) {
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
    await this.folders.save(profile, [workspace]);
    return directory;
  }
  private requireProjectDirectory(directory: string) {
    if (this.isManagedDirectory(directory)) throw new AgentError(t('managedFolder'), 403);
  }
  list(endpoint: string, data?: WorkData) {
    return this.read(endpoint, data);
  }
  private async read(
    endpoint: string,
    data?: WorkData,
    grants?: Map<string, Registration>,
  ): Promise<WorkProject[]> {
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
      const rows = value as (WorkProject & { registration?: Registration })[];
      // Earlier built-in launches appended a directory row beside the same
      // historical ID. Preserve its local organization, never transplant a grant.
      const folders = new Map(rows.filter((row) => row.directory).map((row) => [row.id, row]));
      const placeholders = new Set(rows.filter((row) => !row.directory).map((row) => row.id));
      return rows
        .filter((row) => !row.directory || !placeholders.has(row.id))
        .map(({ registration, ...project }) => {
          const folder = !project.directory && folders.get(project.id);
          if (folder)
            return {
              ...project,
              directory: folder.directory,
              goalId: project.goalId ?? folder.goalId,
              rules: project.rules ?? folder.rules,
            };
          if (grants && registration?.id && registration.project === projectVersion(project))
            grants.set(project.id, registration);
          return project;
        })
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
  async registration(
    endpoint: string,
    prepared: PreparedProjectDirectory,
    submission: object,
    projectId: string,
    name: string,
    goalId: string | undefined,
    workspace?: string,
  ) {
    const attach = !!projectId;
    const request = JSON.stringify([
      endpoint,
      this.subject,
      workspace,
      attach,
      projectId,
      name,
      goalId,
      prepared.directory,
    ]);
    return this.transaction(endpoint, async (projects, _data, grants) => {
      const project = projects.find((p) =>
        attach
          ? p.id === projectId
          : p.directory && workDirectoryKey(p.directory) === workDirectoryKey(prepared.directory),
      );
      if (attach && !project) throw new AgentError(t('projectNotSynced'), 404);
      const previous = projectVersion(project);
      prepared.review = { submission, attach, request, previous, remember: false };
      const scope = workStorageKey(JSON.stringify([request, previous, prepared.object]));
      const reused =
        !prepared.create &&
        project &&
        (this.receipts.get(submission)?.has(scope) || grants.get(project.id)?.scope === scope);
      if (reused) await prepared.check();
      return { project, reused };
    });
  }
  projectGrants(endpoint: string) {
    return this.transaction(endpoint, (projects, _data, grants) =>
      projects.flatMap((project) => {
        const grant = grants.get(project.id);
        return grant && grant.project === projectVersion(project)
          ? [
              {
                id: grant.id,
                name: project.name,
                directory: project.directory,
                goalId: project.goalId,
                attach: grant.attach,
              },
            ]
          : [];
      }),
    );
  }
  revokeProjectGrant(endpoint: string, id: string, current: () => void) {
    return this.transaction(endpoint, async (projects, _data, grants) => {
      const entry = Array.from(grants).find(([, grant]) => grant.id === id);
      if (!entry) throw new AgentError(t('projectDirectoryChanged'), 409);
      grants.delete(entry[0]);
      await this.save(endpoint, projects, grants, current);
    });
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
    return this.update(
      endpoint,
      async (projects, data) => {
        await prepared?.check();
        if (goalId && data?.removedGoalIds?.includes(goalId))
          throw new AgentError(t('goalNotFound'), 404);
        const existing =
          directory &&
          projects.find(
            (project) =>
              project.directory &&
              workDirectoryKey(project.directory) === workDirectoryKey(directory),
          );
        checkProject(prepared, existing || undefined);
        const local = existingId && projects.find((row) => row.id === existingId);
        if (local && local !== existing) {
          if (local.directory || existing) throw new AgentError(t('projectDirectoryChanged'), 409);
          local.directory = directory;
          return local;
        }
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
      },
      prepared,
    );
  }
  async attachDirectory(
    endpoint: string,
    id: string,
    input: unknown,
    prepared?: PreparedProjectDirectory,
  ) {
    const directory = prepared?.directory ?? (await projectDirectory(input));
    this.requireProjectDirectory(directory);
    return this.update(
      endpoint,
      async (projects) => {
        await prepared?.check();
        const project = projects.find((row) => row.id === id);
        checkProject(prepared, project);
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
      },
      prepared,
    );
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
    return this.transaction(endpoint, operation);
  }
  importHistory(endpoint: string, history: WorkProject[], current: () => void) {
    return this.transaction(endpoint, async (projects, data, grants) => {
      const known = new Set([
        ...projects.map((p) => p.id),
        ...(data?.removedProjects ?? []).map((p) => p.id),
      ]);
      for (const { id, name, createdAt, goalId } of history) {
        if (known.has(id)) continue;
        known.add(id);
        // A registered directory is itself an execution boundary. Import
        // organization only until this account chooses a folder.
        projects.push({ id, name, directory: '', createdAt, goalId });
      }
      await this.save(endpoint, projects, grants, current);
    });
  }
  private transaction<T>(
    endpoint: string,
    operation: (
      projects: WorkProject[],
      data: WorkData | undefined,
      grants: Map<string, Registration>,
    ) => T | Promise<T>,
  ) {
    const saved = this.writing.then(async () => {
      const data = await this.workData?.(endpoint);
      const grants = new Map<string, Registration>();
      return operation(await this.read(endpoint, data, grants), data, grants);
    });
    this.writing = saved.catch(() => {});
    return saved;
  }
  private save(
    endpoint: string,
    projects: WorkProject[],
    grants: Map<string, Registration>,
    current?: () => void,
  ) {
    return writeWorkJson(
      this.file(endpoint),
      projects.map((project) => {
        const grant = grants.get(project.id);
        return {
          ...project,
          registration: grant?.project === projectVersion(project) ? grant : undefined,
        };
      }),
      current,
    );
  }
  private update<T extends WorkProject | void>(
    endpoint: string,
    change: (projects: WorkProject[], data?: WorkData) => T | Promise<T>,
    prepared?: PreparedProjectDirectory,
  ) {
    return this.transaction(endpoint, async (projects, data, grants) => {
      const project = await change(projects, data);
      const review = prepared?.review;
      let scope: string | undefined;
      if (prepared && review && project) {
        const version = projectVersion(project);
        const object = prepared.create ? await prepared.createdObject() : prepared.object;
        scope = workStorageKey(JSON.stringify([review.request, version, object]));
        if (review.remember)
          grants.set(project.id, {
            id: randomUUID(),
            attach: review.attach,
            project: version,
            scope,
          });
      }
      await this.save(endpoint, projects, grants, prepared?.current);
      if (review && scope) {
        const receipts = this.receipts.get(review.submission) ?? new Set<string>();
        receipts.add(scope);
        this.receipts.set(review.submission, receipts);
      }
      this.onSaved?.(endpoint);
      return project;
    });
  }
}
