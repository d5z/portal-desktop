import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorkItems } from '../desktop/main/portal/work-items';
import { WorkNetwork } from '../desktop/main/portal/work-network';
import type { WorkEventActor, WorkItemFields } from '../desktop/shared/work';

const endpoint = 'fixture';
const human: WorkEventActor = { kind: 'human' };
const being: WorkEventActor = { kind: 'being' };
const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true, maxRetries: 3 }))); });

const fields: WorkItemFields = { title: '归档改成按实际改动收', description: '', projectId: '', goalId: '', executor: '', priority: 'none', labels: [], dueDate: '', parentId: '' };
const options = [
  { id: 'diff', label: '按 git diff 收', consequence: '只对 git 项目有效' },
  { id: 'mtime', label: '按修改时间收', consequence: '会混进编辑器的临时文件' },
];
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'work-decisions-'));
  roots.push(root);
  const items = new WorkItems(root);
  return { items, work: await items.create(endpoint, fields) };
}

it('opens a decision with at least two options, each with a label and a consequence', async () => {
  const { items, work } = await fixture();
  const input = { workId: work.id, question: '用哪种方式收归档', options, recommendation: '按 git diff', rule: '默认按 git diff，除非不是 git 项目', actor: being };
  for (const few of [undefined, [], options.slice(0, 1)])
    await expect(items.addDecision(endpoint, { ...input, options: few as typeof options })).rejects.toMatchObject({ code: 'invalid_argument', status: 400, message: expect.stringContaining('options 至少要有 2 个选项') });
  await expect(items.addDecision(endpoint, { ...input, options: [options[0], { label: '按修改时间收' }] })).rejects.toMatchObject({ message: expect.stringContaining('缺少 options[1].consequence') });
  await expect(items.addDecision(endpoint, { ...input, options: [options[0], { ...options[1], id: 'diff' }] })).rejects.toMatchObject({ message: 'options 里的 id 不能重复。' });
  await expect(items.addDecision(endpoint, { ...input, question: '' })).rejects.toMatchObject({ message: expect.stringContaining('缺少 question') });
  await expect(items.addDecision(endpoint, { ...input, workId: 'work_missing' })).rejects.toMatchObject({ code: 'not_found', status: 404 });
  expect(await items.decisions(endpoint)).toEqual([]);

  const decision = await items.addDecision(endpoint, input);
  expect(decision).toMatchObject({ id: expect.stringMatching(/^decision_[0-9a-f-]{36}$/), workId: work.id, question: '用哪种方式收归档', options, recommendation: '按 git diff',
    status: 'open', rule: '默认按 git diff，除非不是 git 项目', createdBy: 'being', createdAt: expect.any(Number) });
  const generated = await items.addDecision(endpoint, { question: '不挂任务的决定', options: options.map(({ label, consequence }) => ({ label, consequence })), actor: human });
  expect(generated.workId).toBeUndefined();
  expect(new Set(generated.options.map(option => option.id)).size).toBe(2);
  expect((await items.events(endpoint)).events.slice(1)).toMatchObject([
    { type: 'decision_opened', workId: work.id, actor: being, source: 'self_report', cause: { kind: 'decision', ref: decision.id }, title: '待你决定：用哪种方式收归档', detail: '建议：按 git diff' },
    { type: 'decision_opened', actor: human, source: 'human_confirmed', cause: { kind: 'decision', ref: generated.id } },
  ]);
});

it('decides only with an option of the decision and a name, once', async () => {
  const { items, work } = await fixture();
  const decision = await items.addDecision(endpoint, { workId: work.id, question: '用哪种方式收归档', options, actor: being });
  for (const choice of ['rsync', '', undefined])
    await expect(items.decide(endpoint, decision.id, { choice: choice as string, decidedBy: '泽平', actor: human })).rejects.toMatchObject({
      code: 'invalid_argument', status: 400, message: expect.stringContaining('可选：diff（按 git diff 收）、mtime（按修改时间收）') });
  await expect(items.decide(endpoint, decision.id, { choice: 'rsync', decidedBy: '泽平', actor: human })).rejects.toMatchObject({ message: expect.stringContaining('choice 不在选项里：rsync') });
  await expect(items.decide(endpoint, decision.id, { choice: 'diff', decidedBy: ' ', actor: human })).rejects.toMatchObject({ message: expect.stringContaining('缺少 decidedBy') });
  await expect(items.decide(endpoint, 'decision_missing', { choice: 'diff', decidedBy: '泽平', actor: human })).rejects.toMatchObject({ code: 'not_found', status: 404 });
  expect((await items.decisions(endpoint))[0].status).toBe('open');

  const decided = await items.decide(endpoint, decision.id, { choice: 'diff', decidedBy: '泽平', note: '先只支持 git 项目', actor: human });
  expect(decided).toMatchObject({ status: 'decided', choice: 'diff', decidedBy: '泽平', decidedAt: expect.any(Number) });
  expect((await items.events(endpoint, { workId: work.id })).events.at(-1)).toMatchObject({
    type: 'decision_made', actor: { kind: 'human', display: '泽平' }, source: 'human_confirmed', cause: { kind: 'decision', ref: decision.id },
    title: '决定已下：用哪种方式收归档 → 按 git diff 收', detail: '先只支持 git 项目' });
  await expect(items.decide(endpoint, decision.id, { choice: 'mtime', decidedBy: 'judy', actor: being })).rejects.toMatchObject({ code: 'already_exists', status: 409, message: expect.stringContaining('已经由 泽平 定了：按 git diff 收') });
  await expect(items.deferDecision(endpoint, decision.id, { reason: '再想想', reviewAt: Date.now() + 60_000, actor: human })).rejects.toMatchObject({ code: 'already_exists', status: 409 });
});

it('defers only with a reason and a future review time, and can still be decided later', async () => {
  const { items, work } = await fixture();
  const decision = await items.addDecision(endpoint, { workId: work.id, question: '用哪种方式收归档', options, actor: being });
  const reviewAt = Date.now() + 86_400_000;
  for (const missing of [undefined, null, '2026-12-01', Number.NaN])
    await expect(items.deferDecision(endpoint, decision.id, { reason: '等 P0-A 合进去再定', reviewAt: missing as number, actor: human })).rejects.toMatchObject({
      code: 'invalid_argument', status: 400, message: expect.stringContaining('缺少 reviewAt') });
  await expect(items.deferDecision(endpoint, decision.id, { reason: '等 P0-A 合进去再定', reviewAt: Date.now() - 1, actor: human })).rejects.toMatchObject({ message: 'reviewAt 必须是将来的时间。' });
  await expect(items.deferDecision(endpoint, decision.id, { reason: '', reviewAt, actor: human })).rejects.toMatchObject({ message: expect.stringContaining('缺少 reason') });
  expect((await items.decisions(endpoint))[0].status).toBe('open');

  expect(await items.deferDecision(endpoint, decision.id, { reason: '等 P0-A 合进去再定', reviewAt, actor: human })).toMatchObject({ status: 'deferred', deferReason: '等 P0-A 合进去再定', reviewAt });
  expect((await items.events(endpoint)).events.at(-1)).toMatchObject({ type: 'decision_deferred', workId: work.id, cause: { kind: 'decision', ref: decision.id }, title: '决定暂缓：用哪种方式收归档', detail: '等 P0-A 合进去再定' });
  const decided = await items.decide(endpoint, decision.id, { choice: 'mtime', decidedBy: '泽平', actor: human });
  expect(decided).toMatchObject({ status: 'decided', choice: 'mtime' });
  expect(decided.deferReason).toBeUndefined();
  expect(decided.reviewAt).toBeUndefined();
});

it('answers the decision endpoints with the reason a request is refused', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'work-decisions-'));
  roots.push(root);
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory: root, endpoint }));
  network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: false });
  const request = async (route: string, method = 'GET', body?: unknown, being = false) => {
    const response = await network.handle(new Request(`beings://desktop/api/work/${route}`, {
      method, headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json', ...(being ? { 'X-Work-Scene': 'scene' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }));
    return { status: response.status, body: await response.json() };
  };
  const refused = (status: number, code: string, message: string) => ({ status, body: { ok: false, error: { code, message: expect.stringContaining(message) } } });
  const work = (await request('items', 'POST', fields)).body;

  expect(await request('decisions', 'POST', { question: '用哪种方式收归档', options: options.slice(0, 1) })).toMatchObject(refused(400, 'invalid_argument', 'options 至少要有 2 个选项'));
  expect(await request('decisions', 'POST', { question: '用哪种方式收归档' })).toMatchObject(refused(400, 'invalid_argument', 'options 至少要有 2 个选项'));
  expect(await request('decisions', 'POST', { workId: 'work_00000000-0000-4000-8000-000000000000', question: '用哪种方式收归档', options })).toMatchObject(refused(404, 'not_found', '任务不存在'));
  const opened = await request('decisions', 'POST', { workId: work.id, question: '用哪种方式收归档', options, recommendation: '按 git diff' }, true);
  expect(opened).toMatchObject({ status: 201, body: { ok: true, data: { id: expect.stringMatching(/^decision_/), workId: work.id, status: 'open', options, createdBy: 'being' } } });
  const id: string = opened.body.data.id;
  const later = (await request('decisions', 'POST', { question: '要不要补多语言', options })).body.data;

  expect(await request(`decisions/${id}/decide`, 'POST', { choice: 'rsync', decidedBy: '泽平' })).toMatchObject(refused(400, 'invalid_argument', 'choice 不在选项里：rsync。可选：diff（按 git diff 收）、mtime（按修改时间收）'));
  expect(await request(`decisions/${id}/decide`, 'POST', { choice: 'diff' })).toMatchObject(refused(400, 'invalid_argument', '缺少 decidedBy'));
  expect(await request(`decisions/${id}/defer`, 'POST', { reason: '下周再看' })).toMatchObject(refused(400, 'invalid_argument', '缺少 reviewAt：暂缓必须写明什么时候再看'));
  expect(await request(`decisions/${id}/defer`, 'POST', { reviewAt: Date.now() + 60_000 })).toMatchObject(refused(400, 'invalid_argument', '缺少 reason：暂缓必须写明原因。'));
  expect(await request('decisions/decision_00000000-0000-4000-8000-000000000000/decide', 'POST', { choice: 'diff', decidedBy: '泽平' })).toMatchObject(refused(404, 'not_found', '决定不存在'));
  expect((await request('decisions')).body.data.map((row: { id: string; status: string }) => [row.id, row.status])).toEqual([[later.id, 'open'], [id, 'open']]);

  const reviewAt = Date.now() + 60_000;
  expect(await request(`decisions/${later.id}/defer`, 'POST', { reason: '等界面那批', reviewAt })).toMatchObject({ status: 200, body: { ok: true, data: { status: 'deferred', deferReason: '等界面那批', reviewAt } } });
  expect(await request(`decisions/${id}/decide`, 'POST', { choice: 'diff', decidedBy: '泽平', note: '先只支持 git 项目' })).toMatchObject({ status: 200, body: { ok: true, data: { status: 'decided', choice: 'diff', decidedBy: '泽平' } } });
  expect(await request(`decisions/${id}/decide`, 'POST', { choice: 'mtime', decidedBy: '泽平' })).toMatchObject(refused(409, 'already_exists', '已经由 泽平 定了'));
  expect((await request('decisions')).body.data.map((row: { id: string }) => row.id)).toEqual([later.id, id]);
  expect((await request(`decisions?workId=${work.id}`)).body.data.map((row: { id: string }) => row.id)).toEqual([id]);
  expect((await request('events')).body.data.events.map((event: { type: string }) => event.type)).toEqual(['work_created', 'decision_opened', 'decision_opened', 'decision_deferred', 'decision_made']);
});

it('lists open decisions first, then deferred, then decided, and filters by item', async () => {
  const { items, work } = await fixture();
  const now = vi.spyOn(Date, 'now');
  const open = async (question: string, at: number, workId?: string) => { now.mockReturnValue(at); return items.addDecision(endpoint, { workId, question, options, actor: being }); };
  const [decided, deferred, older, newer] = [await open('已定的', 1000, work.id), await open('暂缓的', 2000), await open('较早待定', 3000, work.id), await open('较新待定', 4000)];
  await items.decide(endpoint, decided.id, { choice: 'diff', decidedBy: '泽平', actor: human });
  await items.deferDecision(endpoint, deferred.id, { reason: '下周再看', reviewAt: 9000, actor: human });
  expect((await items.decisions(endpoint)).map(row => row.id)).toEqual([newer.id, older.id, deferred.id, decided.id]);
  expect((await items.decisions(endpoint, work.id)).map(row => row.id)).toEqual([older.id, decided.id]);
});

it('keeps decisions opened in the same millisecond in one order: the one saved later comes first', async () => {
  const { items, work } = await fixture();
  vi.spyOn(Date, 'now').mockReturnValue(5000);
  const opened = [];
  for (const question of ['第一个', '第二个', '第三个', '第四个']) opened.push(await items.addDecision(endpoint, { workId: question === '第三个' ? undefined : work.id, question, options, actor: being }));
  const [first, second, third, fourth] = opened.map(row => row.id);
  expect(new Set(opened.map(row => row.createdAt))).toEqual(new Set([5000]));
  // Read any number of times, the order is the same.
  for (let read = 0; read < 5; read++) expect((await items.decisions(endpoint)).map(row => row.id)).toEqual([fourth, third, second, first]);
  expect((await items.decisions(endpoint, work.id)).map(row => row.id)).toEqual([fourth, second, first]);
  // The status still comes first; within one status the later one still leads.
  await items.decide(endpoint, fourth, { choice: 'diff', decidedBy: '泽平', actor: human });
  await items.decide(endpoint, second, { choice: 'diff', decidedBy: '泽平', actor: human });
  expect((await items.decisions(endpoint)).map(row => row.id)).toEqual([third, first, fourth, second]);
});
