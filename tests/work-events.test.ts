import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorkItems, type WorkEventInput } from '../desktop/main/portal/work-items';
import { WorkNetwork } from '../desktop/main/portal/work-network';
import type { WorkItemFields } from '../desktop/shared/work';

const endpoint = 'fixture';
const roots: string[] = [];
const directory = async () => { const root = await mkdtemp(path.join(os.tmpdir(), 'work-events-')); roots.push(root); return root; };
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true, maxRetries: 3 }))); });

const progress = (title: string, extra: Partial<WorkEventInput> = {}): WorkEventInput => ({ type: 'work_updated', actor: { kind: 'system' }, source: 'external_receipt', title, ...extra });
const fields: WorkItemFields = { title: '整理归档', description: '', projectId: '', goalId: '', executor: '', priority: 'none', labels: [], dueDate: '', parentId: '' };

it('numbers events from 1 without gaps and continues after a restart instead of reusing a seq', async () => {
  const root = await directory();
  const items = new WorkItems(root);
  const first = [await items.appendEvent(endpoint, progress('一')), await items.appendEvent(endpoint, progress('二')), await items.appendEvent(endpoint, progress('三'))];
  expect(first.map(event => event.seq)).toEqual([1, 2, 3]);
  expect(first.every(event => /^[0-9a-f-]{36}$/.test(event.id) && event.at > 0)).toBe(true);
  const [file] = await readdir(root);
  expect(JSON.parse(await readFile(path.join(root, file), 'utf8'))).toMatchObject({ eventSeq: 3, events: [{ seq: 1 }, { seq: 2 }, { seq: 3 }] });

  const restarted = new WorkItems(root);
  expect((await restarted.appendEvent(endpoint, progress('四'))).seq).toBe(4);
  expect((await restarted.events(endpoint)).events.map(event => [event.seq, event.title])).toEqual([[1, '一'], [2, '二'], [3, '三'], [4, '四']]);
  expect((await new WorkItems(root).appendEvent('another-being', progress('另一个 Being'))).seq).toBe(1);
});

it('keeps one event when the same id is appended again', async () => {
  const items = new WorkItems(await directory());
  const id = '6e1769d9-3a48-4b98-8c5d-87bc3e3fd279';
  const saved = await items.appendEvent(endpoint, progress('成果就绪', { id }));
  const repeated = await items.appendEvent(endpoint, progress('重复投递，标题不同', { id }));
  expect(repeated).toEqual(saved);
  expect((await items.appendEvent(endpoint, progress('下一条'))).seq).toBe(2);
  const page = await items.events(endpoint);
  expect(page.events.map(event => event.title)).toEqual(['成果就绪', '下一条']);
  expect(page.latest).toBe(2);
});

it('catches up from a seq: five written, since=2 returns three and the latest seq', async () => {
  const items = new WorkItems(await directory());
  const work = await items.create(endpoint, fields);
  for (const title of ['二', '三', '四']) await items.appendEvent(endpoint, progress(title));
  await items.appendEvent(endpoint, progress('五', { workId: work.id }));
  expect(await items.events(endpoint, { since: 2 })).toMatchObject({ events: [{ seq: 3, title: '三' }, { seq: 4, title: '四' }, { seq: 5, title: '五' }], latest: 5, hasMore: false });
  expect(await items.events(endpoint, { since: 5 })).toEqual({ events: [], latest: 5, hasMore: false });
  expect(await items.events(endpoint, { since: 1, limit: 2 })).toMatchObject({ events: [{ seq: 2 }, { seq: 3 }], latest: 5, hasMore: true });
  expect(await items.events(endpoint, { workId: work.id })).toMatchObject({ events: [{ seq: 1, type: 'work_created' }, { seq: 5 }], latest: 5, hasMore: false });
  expect(await items.events('never-written')).toEqual({ events: [], latest: 0, hasMore: false });
});

it('records who read an event once and refuses unknown ids without marking any', async () => {
  const items = new WorkItems(await directory());
  const [first, second] = [await items.appendEvent(endpoint, progress('一')), await items.appendEvent(endpoint, progress('二'))];
  await expect(items.markEventsRead(endpoint, [first.id, 'missing'])).rejects.toMatchObject({ code: 'not_found', status: 404, message: '动态不存在：missing' });
  expect((await items.events(endpoint)).events.some(event => event.readAt)).toBe(false);
  const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
  expect((await items.markEventsRead(endpoint, [first.id])).map(event => event.readAt)).toEqual([1000]);
  now.mockReturnValue(2000);
  expect((await items.markEventsRead(endpoint, [second.id, first.id])).map(event => event.readAt)).toEqual([1000, 2000]);
  now.mockRestore();
  await expect(items.markEventsRead(endpoint, [])).rejects.toMatchObject({ code: 'invalid_argument', status: 400 });
});

it('serves the catch-up and read receipts over the events endpoints', async () => {
  const root = await directory();
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory: root, endpoint }));
  network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: false });
  const items = new WorkItems(path.join(root, 'work-projects', 'items'));
  const request = async (route: string, method = 'GET', body?: unknown) => {
    const response = await network.handle(new Request(`beings://desktop/api/work/${route}`, {
      method, headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }));
    return { status: response.status, body: await response.json() };
  };
  const work = (await request('items', 'POST', fields)).body;
  for (const title of ['二', '三', '四', '五']) await request(`items/${work.id}/notes`, 'POST', { value: title });
  const page = await request('events?since=2');
  expect(page).toMatchObject({ status: 200, body: { ok: true, data: { events: [{ seq: 3, detail: '三' }, { seq: 4, detail: '四' }, { seq: 5, detail: '五' }], latest: 5, hasMore: false } } });
  expect((await request('events?since=1&limit=2')).body.data).toMatchObject({ events: [{ seq: 2 }, { seq: 3 }], latest: 5, hasMore: true });
  expect((await request('events?workId=work_other')).body.data).toEqual({ events: [], latest: 5, hasMore: false });
  for (const query of ['since=-1', 'since=abc', 'since=', 'since=1.5', 'limit=0', 'limit=501'])
    expect(await request(`events?${query}`)).toMatchObject({ status: 400, body: { ok: false, error: { code: 'invalid_argument', message: expect.stringContaining(query.split('=')[0] + ' 必须是') } } });

  const ids = page.body.data.events.map((event: { id: string }) => event.id);
  expect(await request('events/read', 'POST', {})).toMatchObject({ status: 400, body: { ok: false, error: { code: 'invalid_argument', message: expect.stringContaining('缺少 ids') } } });
  expect(await request('events/read', 'POST', { ids: [ids[0], 'missing'] })).toMatchObject({ status: 404, body: { ok: false, error: { code: 'not_found', message: '动态不存在：missing' } } });
  const read = await request('events/read', 'POST', { ids: ids.slice(0, 2) });
  expect(read).toMatchObject({ status: 200, body: { ok: true, data: [{ id: ids[0], readAt: expect.any(Number) }, { id: ids[1], readAt: expect.any(Number) }] } });
  expect((await request('events')).body.data.events.map((event: { readAt?: number }) => !!event.readAt)).toEqual([false, false, true, true, false]);

  // A restarted client reads the same events and continues the numbering.
  expect(await items.events(endpoint, { since: 4 })).toMatchObject({ events: [{ seq: 5 }], latest: 5 });
  expect((await items.appendEvent(endpoint, progress('六'))).seq).toBe(6);
});

it('sets an item\'s last source from its events, except notes', async () => {
  const items = new WorkItems(await directory());
  const work = await items.create(endpoint, fields, 'being');
  expect(work.lastSource).toBe('self_report');
  await items.appendEvent(endpoint, progress('外部回执', { workId: work.id }));
  await items.appendEvent(endpoint, { type: 'note_added', workId: work.id, actor: { kind: 'human' }, source: 'human_confirmed', title: '留言' });
  expect((await items.read(endpoint)).items[0].lastSource).toBe('external_receipt');
});
