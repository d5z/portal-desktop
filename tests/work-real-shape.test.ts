// Air's items file was written before a goal had an owner. Reading it must fill the current shape and must not rewrite the file.
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { WorkItems } from '../desktop/main/portal/work-items';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

const endpoint = 'http://127.0.0.1:9/user';
// Cut from air-real/items.json. Both goals (goal_44ad42e0, goal_d94bfd98) and every history row lack owner.
// The machine account in a path is user. Titles and the outcome are the real ones.
const fixture = {
  items: [{
    title: '项目列表只返回项目',
    description: '目录在 /Users/user/portal-desktop。',
    projectId: 'proj_92cb88a5-3286-45c0-b4fd-eb115c060842',
    goalId: 'goal_44ad42e0-7fa8-46d7-9037-dce8d07398a2',
    executor: 'codex', priority: 'none', labels: [], dueDate: '', parentId: '',
    id: 'work_9e04596f-eec1-4b71-85bc-9ce74cf8220d',
    createdAt: 1795752794703, updatedAt: 1795752794703, runIds: [], artifacts: [], notes: [],
  }],
  results: [], pending: [], since: 1795751804411,
  goals: [
    {
      title: '用 Task 系统优化 Being Client 的 Task 系统',
      outcome: '用这套任务系统把自己用顺。',
      acceptanceCriteria: ['使用中发现的摩擦都登记成任务'],
      status: 'active', id: 'goal_44ad42e0-7fa8-46d7-9037-dce8d07398a2', version: 1,
      createdAt: 1795751804411, updatedAt: 1795751804411,
      history: [{ title: '用 Task 系统优化 Being Client 的 Task 系统', outcome: '用这套任务系统把自己用顺。', acceptanceCriteria: ['使用中发现的摩擦都登记成任务'], version: 1, at: 1795751804411 }],
    },
    {
      title: '做一个D5渲染器的官网',
      outcome: '希望用户一眼能够get到在这个时代下的AI渲染设计工作流',
      acceptanceCriteria: ['首屏不滚动就能看懂它是做什么的'],
      status: 'active', id: 'goal_d94bfd98-3360-4af3-9d7a-57ecc761aa6e', version: 2,
      createdAt: 1795755936826, updatedAt: 1795756152289,
      history: [
        { title: '做一个D5渲染器的官网', outcome: '第一版', acceptanceCriteria: [], version: 1, at: 1795755936826 },
        { title: '做一个D5渲染器的官网', outcome: '希望用户一眼能够get到在这个时代下的AI渲染设计工作流', acceptanceCriteria: ['首屏不滚动就能看懂它是做什么的'], version: 2, at: 1795756152289 },
      ],
    },
  ],
};

it('reads an Air-shaped file as goals that have an owner, and leaves the file as it was', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'work-real-shape-'));
  roots.push(root);
  const text = JSON.stringify(fixture);
  expect(text).not.toContain('d5-nj-lt-0354');
  expect(text).toContain('/Users/user/portal-desktop');
  const file = path.join(root, createHash('sha256').update(endpoint).digest('hex') + '.json');
  await writeFile(file, text);
  const before = await readFile(file);
  const data = await new WorkItems(root).read(endpoint);
  expect(await readFile(file)).toEqual(before);
  expect(data.goals?.map(goal => goal.owner)).toEqual([
    { kind: 'unclaimed', since: 1795751804411 },
    { kind: 'unclaimed', since: 1795755936826 },
  ]);
  expect(data.goals?.flatMap(goal => goal.history.map(version => version.owner))).toEqual([
    { kind: 'unclaimed' }, { kind: 'unclaimed' }, { kind: 'unclaimed' },
  ]);
  expect(data.goals?.every(goal => goal.owner.kind === 'unclaimed')).toBe(true);
});
