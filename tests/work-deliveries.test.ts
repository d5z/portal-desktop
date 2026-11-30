import { afterEach, expect, it } from 'vitest';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorkItems, nextWorkDeliveryVersion } from '../desktop/main/portal/work-items';
import { WorkNetwork } from '../desktop/main/portal/work-network';
import { workItemState, type WorkEventActor, type WorkItem, type WorkItemFields } from '../desktop/shared/work';

const endpoint = 'fixture';
const human: WorkEventActor = { kind: 'human' };
const being: WorkEventActor = { kind: 'being' };
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true, maxRetries: 3 }))); });

/** The state as the task service derives it: from the item's finished runs, not from anything stored. */
const derived = (item: WorkItem) => workItemState(item, { runs: (item.executions || []).map(run => ({ status: run.status, at: run.at })) });
const fields: WorkItemFields = { title: '修好默认环境的测试', description: '', projectId: '', goalId: '', executor: 'codex', priority: 'none', labels: [], dueDate: '', parentId: '' };

it('registers a delivery after a failed run as the next version and keeps the run history untouched', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'work-deliveries-'));
  roots.push(root);
  const items = new WorkItems(root);
  const work = await items.create(endpoint, fields);
  const file = { source: '/project/notes.md', path: '/archive/notes.md', name: 'notes.md', sha256: 'abc', bytes: 3 };
  // A finished run delivered version 1; the run after it failed, so the latest execution has no delivery.
  await items.update(endpoint, data => {
    const item = data.items[0];
    item.executions = [
      { resultId: 'sub_1', taskId: 'sub_1', executor: 'codex', at: 10, status: 'done', deliveryVersion: 1 },
      { resultId: 'sub_2', taskId: 'sub_2', executor: 'codex', at: 20, status: 'failed' },
    ];
    item.latestDelivery = { version: 1, resultId: 'sub_1', runId: 'sub_1', at: 10 };
  });
  const before = (await items.read(endpoint)).items[0];
  expect(before.deliveries).toBeUndefined();
  expect(derived(before)).toMatchObject({ uiState: 'waiting_you', label: '等你', stateReason: '上一轮失败：执行器没有给出错误信息' });
  const delivery = await items.registerDelivery(endpoint, work.id, { summary: '在 Cursor Kit 里改完，Being 默认环境复验通过', files: [file], actor: being });
  expect(delivery).toMatchObject({ id: expect.stringMatching(/^delivery_[0-9a-f-]{36}$/), version: 2, summary: '在 Cursor Kit 里改完，Being 默认环境复验通过',
    files: [file], source: 'self_report', registeredBy: 'being' });

  const { item, events } = await items.read(endpoint).then(data => ({ item: data.items[0], events: data.events! }));
  // The delivery is newer than the failed run, so the item now waits for the check instead of for a retry.
  expect(derived(item)).toMatchObject({ uiState: 'waiting_check', label: '等你检查', nextActor: 'you', stateReason: '第 2 版成果已就绪，等你检查' });
  expect(item).toMatchObject({ deliveries: [delivery],
    latestDelivery: { version: 2, deliveryId: delivery.id, source: 'self_report', registeredBy: 'being', files: [file] } });
  // The registrant is recorded as such. No execution row is invented for it.
  expect(item.executions).toEqual([
    { resultId: 'sub_1', taskId: 'sub_1', executor: 'codex', at: 10, status: 'done', deliveryVersion: 1 },
    { resultId: 'sub_2', taskId: 'sub_2', executor: 'codex', at: 20, status: 'failed' },
  ]);
  const last = events.at(-1)!;
  expect(last).toMatchObject({ type: 'delivery_ready', source: 'self_report', deliveryVersion: 2, actor: being,
    cause: { kind: 'delivery', ref: delivery.id }, detail: '在 Cursor Kit 里改完，Being 默认环境复验通过' });
  expect(last.title).toContain('第 2 版（Being 自报）');
  expect(nextWorkDeliveryVersion(item)).toBe(3);

  const criterion = await items.addCriterion(endpoint, work.id, '默认环境 npm test 通过', human);
  const verdict = await items.addVerdict(endpoint, work.id, { criterionId: criterion.id, result: 'pass', evidence: 'npm test：184 通过', judgedBy: 'judy', source: 'verified', actor: human });
  expect(verdict).toMatchObject({ deliveryVersion: 2, result: 'pass' });
  const done = await items.completeWork(endpoint, work.id, { source: 'human_confirmed', by: human });
  expect(done).toMatchObject({ closed: { outcome: 'done', by: human }, acceptedDeliveryVersion: 2 });
  expect(derived(done)).toMatchObject({ uiState: 'done', label: '已做完', nextActor: 'nobody' });
});

it('refuses a delivery with no summary or a delivery of another item', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'work-deliveries-'));
  roots.push(root);
  const items = new WorkItems(root);
  const work = await items.create(endpoint, fields);
  await expect(items.registerDelivery(endpoint, work.id, { summary: '  ', files: [], actor: being }))
    .rejects.toMatchObject({ code: 'invalid_argument', status: 400, message: expect.stringContaining('缺少 summary') });
  await expect(items.registerDelivery(endpoint, 'work_missing', { summary: '改好了', files: [], actor: being }))
    .rejects.toMatchObject({ code: 'not_found', status: 404 });
});

it('archives the files and records who registered them, then judges the new version end to end', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-deliveries-http-')));
  roots.push(root);
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory: root, pid: 7, endpoint }));
  let current = network;
  const readTasks = async () => ({ endpoint, tasks: [], subagentReady: true });
  network.readTasks = readTasks;
  const request = async (route: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) => {
    const response = await current.handle(new Request(`beings://desktop/api/${route}`, {
      method, headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body) }));
    return { status: response.status, body: await response.json() };
  };
  try {
    const project = (await request('subagent/projects', 'POST', { directory: root })).body;
    const created = (await request('work/items', 'POST', { ...fields, executor: 'internal', projectId: project.id })).body;
    // The last run failed before this delivery was made outside Work.
    const stored = new WorkItems(path.join(root, 'work-projects', 'items'));
    await stored.update(endpoint, data => {
      const item = data.items[0];
      item.runIds = ['sub_failed'];
      item.executions = [{ resultId: 'sub_failed', taskId: 'sub_failed', executor: 'codex', at: 10, status: 'failed' }];
    });
    // A new network reads the seeded item instead of the copy the project request already loaded.
    current = new WorkNetwork(() => 'beings://desktop/', () => ({ directory: root, pid: 7, endpoint }));
    current.readTasks = readTasks;
    const criterion = (await request(`work/items/${created.id}/criteria`, 'POST', { text: '默认环境测试通过' })).body.data.criterion;
    expect((await request(`work/items/${created.id}`)).body).toMatchObject({ uiState: 'waiting_you', label: '等你', stateReason: expect.stringContaining('上一轮失败') });
    await writeFile(path.join(root, 'report.md'), '# 修好了');
    await writeFile(path.join(root, 'notes.txt'), 'from the worktree');

    const registered = await request(`work/items/${created.id}/deliveries`, 'POST',
      { summary: '扫描件和说明都改好了', files: ['report.md', path.join(root, 'notes.txt')] });
    expect(registered.status).toBe(201);
    expect(registered.body.data.delivery).toMatchObject({ version: 1, source: 'human_confirmed', registeredBy: 'human',
      files: [{ source: path.join(root, 'report.md'), name: 'report.md' }, { source: path.join(root, 'notes.txt'), name: 'notes.txt' }] });
    expect(await readFile(registered.body.data.delivery.files[0].path, 'utf8')).toBe('# 修好了');
    expect(registered.body.data.item).toMatchObject({ uiState: 'waiting_check', label: '等你检查', nextActor: 'you',
      latestDelivery: { version: 1, source: 'human_confirmed', registeredBy: 'human' }, verdictSummary: { pending: 1, total: 1 } });
    expect(registered.body.data.item.executions).toEqual([{ resultId: 'sub_failed', taskId: 'sub_failed', executor: 'codex', at: 10, status: 'failed' }]);

    const judged = await request(`work/items/${created.id}/verdicts`, 'POST', { criterionId: criterion.id, result: 'pass', evidence: 'npm test：184 通过', source: 'verified' });
    expect(judged.body.data.verdict).toMatchObject({ deliveryVersion: 1, result: 'pass' });
    const completed = await request(`work/items/${created.id}/complete`, 'POST', { source: 'human_confirmed' });
    expect(completed.body.data.item).toMatchObject({ closed: { outcome: 'done', by: human }, uiState: 'done', label: '已做完', acceptedDeliveryVersion: 1 });
    const events = (await request(`work/events?workId=${created.id}`)).body.data.events;
    expect(events.filter((event: { type: string }) => event.type === 'delivery_ready')).toMatchObject([
      { deliveryVersion: 1, source: 'human_confirmed', actor: human, title: expect.stringContaining('第 1 版（人确认）'), detail: '扫描件和说明都改好了' },
    ]);

    // A Being registering its own work with @work deliver says so; it is not dressed up as an executor receipt.
    const other = (await request('work/items', 'POST', { ...fields, executor: 'internal', title: '另一件事', projectId: project.id })).body;
    const selfReported = JSON.parse(await current.context(`deliver ${JSON.stringify({ item_id: other.id, summary: '修好了', files: [] })}`, undefined, 'scene'));
    expect(selfReported.data.delivery).toMatchObject({ version: 1, source: 'self_report', registeredBy: 'being', files: [] });
    expect(selfReported.data.item).toMatchObject({ uiState: 'waiting_check', latestDelivery: { source: 'self_report', registeredBy: 'being' } });
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
});
