import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type WorkData, WorkItems, newWorkItem } from './items';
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

export function mergeHistory(data: WorkData, previous: WorkData, selectedTasks: string[] = []) {
  const history = structuredClone(previous);
  const archived = [...(history.archivedTaskIds ?? []), ...selectedTasks];
  if (archived.length)
    data.archivedTaskIds = [...new Set([...(data.archivedTaskIds ?? []), ...archived])];
  for (const item of history.items) {
    // Live run membership lets the host read and control the native executor session.
    const native = item.runIds?.filter((id) => id.startsWith('agent_'));
    if (native?.length) {
      item.archivedRunIds = [...new Set([...(item.archivedRunIds ?? []), ...native])];
      item.runIds = item.runIds.filter((id) => !id.startsWith('agent_'));
    }
    for (const [id, root] of Object.entries(item.runRoots ?? {}))
      if (id.startsWith('agent_') || root.startsWith('agent_')) delete item.runRoots![id];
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
  if (claim && (claim.subject !== subject || claim.complete)) return;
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
  if (selection?.projectIds.length)
    await ctx.imports.importProjects(endpoint, selection.projectIds, current);
  await ctx.items.update(
    endpoint,
    (target) => {
      mergeHistory(target, data, selection?.taskIds);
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
  await writeWorkJson(file, { subject, complete: true }, current);
}
