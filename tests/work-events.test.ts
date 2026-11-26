import { afterEach, expect, it } from 'vitest';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorkItems, type WorkEventInput } from '../desktop/main/portal/work-items';
import type { WorkItemFields } from '../desktop/shared/work';

const endpoint = 'fixture';
const roots: string[] = [];
const directory = async () => { const root = await mkdtemp(path.join(os.tmpdir(), 'work-events-')); roots.push(root); return root; };
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

const progress = (title: string, extra: Partial<WorkEventInput> = {}): WorkEventInput => ({ type: 'work_updated', actor: { kind: 'system' }, source: 'external_receipt', title, ...extra });
const fields: WorkItemFields = { title: '整理归档', description: '', projectId: '', executor: '', stage: 'todo', priority: 'none', labels: [], dueDate: '', parentId: '' };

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
  const [read] = await items.markEventsRead(endpoint, [first.id]);
  expect(read.readAt).toBeGreaterThan(0);
  expect((await items.markEventsRead(endpoint, [first.id, second.id])).map(event => event.readAt === read.readAt)).toEqual([true, false]);
  await expect(items.markEventsRead(endpoint, [])).rejects.toMatchObject({ code: 'invalid_argument', status: 400 });
});

it('sets an item\'s last source from its events, except notes', async () => {
  const items = new WorkItems(await directory());
  const work = await items.create(endpoint, fields, 'being');
  expect(work.lastSource).toBe('self_report');
  await items.appendEvent(endpoint, progress('外部回执', { workId: work.id }));
  await items.appendEvent(endpoint, { type: 'note_added', workId: work.id, actor: { kind: 'human' }, source: 'human_confirmed', title: '留言' });
  expect((await items.read(endpoint)).items[0].lastSource).toBe('external_receipt');
});
