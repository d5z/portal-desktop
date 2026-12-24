import { t } from '../locales/work';
import type { WorkImportSelection } from '../../shared/work/types';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type WorkData, WorkItems, newWorkItem, managedNativeSessions } from './items';
import { WorkProjects } from './projects';
import { WorkImports } from './imports';
import { workStorageKey, writeWorkJson } from './persist';
import type { WorkState } from './runtime';
import type { SceneTask } from '../../shared/subagent/tasks';

function append<T extends { id: string }>(target: T[], source: T[], removed: string[] = []) {
  const ids = new Set([...target.map((row) => row.id), ...removed]);
  for (const row of source)
    if (!ids.has(row.id)) {
      ids.add(row.id);
      target.push(row);
    }
}

export type ReviewHistoryLink = (
  kind: 'task' | 'project',
  id: string,
) => Promise<'keep' | 'archive' | 'cancel'>;

function archiveRuns(item: WorkData['items'][number], archive: (id: string) => boolean) {
  const ids = item.runIds?.filter(archive);
  if (ids?.length) {
    item.archivedRunIds = [...new Set([...(item.archivedRunIds ?? []), ...ids])];
    item.runIds = item.runIds.filter((id) => !archive(id));
  }
  for (const [id, root] of Object.entries(item.runRoots ?? {}))
    if (archive(id) || archive(root)) delete item.runRoots![id];
}

function archiveChoices(data: WorkData, selection: WorkImportSelection) {
  if (selection.taskIds.length)
    data.archivedTaskIds = [...new Set([...(data.archivedTaskIds ?? []), ...selection.taskIds])];
  if (selection.projectIds.length)
    data.archivedProjectIds = [
      ...new Set([...(data.archivedProjectIds ?? []), ...selection.projectIds]),
    ];
}

export function mergeHistory(data: WorkData, previous: WorkData) {
  const history = structuredClone(previous);
  archiveChoices(data, {
    taskIds: history.archivedTaskIds ?? [],
    projectIds: history.archivedProjectIds ?? [],
  });
  for (const item of history.items) {
    archiveRuns(item, (id) => id.startsWith('agent_'));
    delete item.workspace;
    delete item.executionDirectory;
    delete item.dispatch;
    delete item.activeRun;
    delete item.handoff;
    delete item.wakeup;
    delete item.workflow;
    delete item.launches;
    delete item.runGroups;
    item.projectHandoffDisabled = true;
    if (item.stage === 'in_progress') item.stage = 'blocked';
    for (const question of item.questions ?? []) delete question.resume;
  }
  for (const row of history.results) {
    if (row.taskId.startsWith('agent_')) row.archivedSession = true;
    row.archivedWorkdir ??= row.workdir;
    delete row.workdir;
    row.deferCallback = true;
    delete row.delivery;
  }
  append(data.items, history.items);
  append((data.goals ??= []), history.goals ?? [], data.removedGoalIds);
  append(data.results, history.results);
  append((data.splits ??= []), history.splits ?? []);
  data.projectNames = { ...history.projectNames, ...data.projectNames };
}

// One owner per original source. An interrupted import can resume for that
// owner only. Each destination merges by stable ID before marking completion.
export async function claimHistory(
  ctx: WorkState,
  endpoint: string,
  source: string,
  confirm: () => Promise<boolean>,
  current: () => void,
  ledger?: SceneTask[],
  previousSubject?: string,
  reviewLink?: ReviewHistoryLink,
) {
  const subject = ctx.subject;
  if (!subject) return;
  const root = ctx.projectDirectory;
  const folder = path.join(root, 'history-claims');
  if (previousSubject === subject) return;
  const key = previousSubject
    ? workStorageKey(JSON.stringify(['rotation', previousSubject, subject, source]))
    : workStorageKey(source);
  const file = path.join(folder, key + '.json');
  const claim = await readFile(file, 'utf8').then(
    (raw) => JSON.parse(raw),
    (err) => {
      if (err.code !== 'ENOENT') throw err;
    },
  );
  if (
    claim &&
    (claim.subject !== subject ||
      (claim.complete && (ledger || claim.linksReviewed || !reviewLink)))
  )
    return;
  const data: WorkData = ledger
    ? { items: [], results: [], pending: [], since: Date.now() }
    : await new WorkItems(path.join(root, 'items'), undefined, previousSubject).read(endpoint);
  const projects = ledger
    ? []
    : await new WorkProjects(root, undefined, undefined, undefined, previousSubject).list(
        endpoint,
        data,
      );
  const selection = ledger
    ? undefined
    : await new WorkImports(
        path.join(root, 'imports'),
        async () => new Map(),
        async () => {},
        previousSubject,
      ).read(endpoint);
  // Older imports merged external IDs into the live lists. An overlap is
  // ambiguous: the current user may have selected the same session separately.
  if (claim?.complete && selection && reviewLink) {
    const active = await ctx.items.readAfterWrites(endpoint);
    const chosen = await ctx.imports.read(endpoint);
    const live = managedNativeSessions(active);
    const archive: WorkImportSelection = { taskIds: [], projectIds: [] };
    const priorRuns = new Set(data.items.flatMap((item) => item.runIds ?? []));
    const owned = (d: WorkData, id: string) =>
      d.nativeSessionIds?.includes(id) ||
      d.pending.some((turn) => turn.taskId === id) ||
      d.items.some((item) => item.activeRun?.taskId === id);
    const candidates = new Set([...selection.taskIds, ...priorRuns]);
    for (const id of candidates) {
      if (
        !id.startsWith('agent_') ||
        (!live.has(id) && !chosen.taskIds.includes(id)) ||
        owned(active, id)
      )
        continue;
      current();
      const answer = await reviewLink('task', id);
      if (answer === 'cancel') return;
      if (answer === 'archive') archive.taskIds.push(id);
    }
    for (const id of selection.projectIds) {
      if (!chosen.projectIds.includes(id)) continue;
      current();
      const answer = await reviewLink('project', id);
      if (answer === 'cancel') return;
      if (answer === 'archive') archive.projectIds.push(id);
    }
    current();
    if (archive.taskIds.length || archive.projectIds.length) {
      await ctx.items.update(
        endpoint,
        (target) => {
          current();
          if (archive.taskIds.some((id) => owned(target, id)))
            throw new Error(t('connectionChanged'));
          archiveChoices(target, archive);
          const removing = new Set(archive.taskIds);
          for (const item of target.items) archiveRuns(item, (id) => removing.has(id));
          target.removedItemRunIds = target.removedItemRunIds?.filter((id) => !removing.has(id));
          for (const row of target.results)
            if (removing.has(row.taskId)) row.archivedSession = true;
        },
        current,
      );
      await ctx.imports.archiveHistory(endpoint, archive, current);
    }
    await writeWorkJson(file, { subject, complete: true, linksReviewed: true }, current);
    return;
  }
  if (
    !ledger?.length &&
    !data.items.length &&
    !data.results.length &&
    !data.goals?.length &&
    !projects.length &&
    !selection?.taskIds.length &&
    !selection?.projectIds.length
  )
    return;
  current();
  if (!claim) {
    if (!(await confirm())) return;
    await mkdir(folder, { recursive: true });
    current();
    await writeFile(file, JSON.stringify({ subject }), { flag: 'wx', mode: 0o600 });
  }
  current();
  if (projects.length) await ctx.projects.importHistory(endpoint, projects, current);
  await ctx.items.update(
    endpoint,
    (target) => {
      mergeHistory(target, data);
      if (selection) archiveChoices(target, selection);
      for (const task of ledger ?? []) {
        // No live task ID, file capability, session handle or resumable launch.
        const digest = workStorageKey(JSON.stringify([key, task.id]));
        const id =
          'work_' +
          [
            digest.slice(0, 8),
            digest.slice(8, 12),
            digest.slice(12, 16),
            digest.slice(16, 20),
            digest.slice(20, 32),
          ].join('-');
        if (target.items.some((i) => i.id === id || i.runIds.includes(task.id))) continue;
        const item = newWorkItem(
          id,
          {
            title: task.brief || task.userMessage?.slice(0, 200) || task.id,
            description: [task.userMessage, task.resultPreview, task.error]
              .filter(Boolean)
              .join('\n'),
            executor: 'internal',
            projectId: '',
            priority: 'none',
            labels: [],
            dueDate: '',
            parentId: '',
            stage:
              task.status === 'done'
                ? 'done'
                : task.status === 'cancelled'
                  ? 'cancelled'
                  : 'blocked',
          },
          task.createdAt,
          'user',
          task.sceneId,
        );
        target.items.push(item);
      }
    },
    current,
  );
  await writeWorkJson(file, { subject, complete: true, linksReviewed: true }, current);
}
