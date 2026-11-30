import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { workHere, workHereCap, type WorkHere } from '../desktop/main/portal/work-here';
import { settingChange, workSettings, workThresholdKeywords } from '../desktop/main/portal/work-settings';
import type { WorkEvent, WorkItem, WorkItemState } from '../desktop/shared/work';
import { endpoint, scheduleFixture, type ScheduleFixture } from './work-schedule-fixture';

// S3 1.8: the three settings a person and their Being may tune. Tightening is free, loosening needs a reason, every
// change leaves an event, and a person can take back their own last change.

const fixtures: ScheduleFixture[] = [];
afterEach(async () => { await Promise.all(fixtures.splice(0).map(fixture => fixture.close())); });
async function service() {
  const fixture = await scheduleFixture();
  fixtures.push(fixture);
  const { person, being, command, events } = fixture;
  const put = (body: unknown, by = person) => by('settings', 'PUT', body);
  const settings = async () => (await person('settings')).body.data.settings as Record<string, number>;
  const changes = async () => (await events('settings_changed')).map(({ actor, setting, detail, title }) => ({ by: actor.kind, ...setting, reason: detail, title }));
  const here = (): Promise<WorkHere> => command('here');
  return { ...fixture, put, settings, changes, here, being };
}
const refused = (message: string) => ({ status: 400, body: { ok: false, error: { code: 'invalid_argument', message: expect.stringContaining(message) } } });
const defaults = { graceMinutes: 15, autoRunLimit: 10, autoRunHours: 8 };
/** What the same answer says about the threshold since S5b, while nobody has changed a keyword or made a rule. */
const threshold = { keywords: workThresholdKeywords, keywordChanges: [], rules: [] };
/** And since S6a: the label and the range of each setting, for the page, and the directories the Being registered by itself. */
const page = { meta: workSettings, projects: [] };

describe('the three settings', () => {
  it('are graceMinutes, autoRunLimit and autoRunHours, with their defaults, until one is changed', async () => {
    const { person, root } = await service();
    expect(Object.fromEntries(Object.entries(workSettings).map(([key, row]) => [key, [row.initial, row.min, row.max]])))
      .toEqual({ graceMinutes: [15, 1, 1440], autoRunLimit: [10, 1, 100], autoRunHours: [8, 0.5, 72] });
    // A person is also told what the Being changed that they have not seen, and what taking back their last change would do.
    expect((await person('settings')).body).toEqual({ ok: true, data: { settings: defaults, changes: [], ...threshold, ...page, unseen: [], revert: null } });
    await expect(readFile(path.join(root, 'work-projects', 'settings', createHash('sha256').update(endpoint).digest('hex') + '.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('are kept in one file per Being under the work storage directory', async () => {
    const { put, root, network, settings } = await service();
    expect((await put({ key: 'graceMinutes', value: 5 })).status).toBe(200);
    const file = path.join(root, 'work-projects', 'settings', createHash('sha256').update(endpoint).digest('hex') + '.json');
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ ...defaults, graceMinutes: 5 });
    // Read from the file, not from memory: a second task service on the same directory answers the same.
    expect(await settings()).toEqual({ ...defaults, graceMinutes: 5 });
    expect(network.matches('/api/work/settings') && network.matches('/api/work/settings/revert')).toBe(true);
  });
});

describe('a change', () => {
  it('to a smaller value takes effect with no reason', async () => {
    const { put, settings } = await service();
    expect(await put({ key: 'autoRunLimit', value: 5 })).toMatchObject({ status: 200, body: { ok: true, data: { settings: { ...defaults, autoRunLimit: 5 } } } });
    expect((await put({ key: 'autoRunHours', value: 0.5 })).status).toBe(200);
    expect((await put({ key: 'graceMinutes', value: 1 })).status).toBe(200);
    expect(await settings()).toEqual({ graceMinutes: 1, autoRunLimit: 5, autoRunHours: 0.5 });
  });

  it('to a larger value is refused without a reason, and takes effect with one', async () => {
    const { put, settings, changes } = await service();
    expect(await put({ key: 'autoRunLimit', value: 20 })).toMatchObject(refused('把「连续做完几件没人看就停下」从 10 调大到 20 件是放宽，要写一句为什么。调小不用。'));
    for (const reason of ['', '   ', '\n']) expect(await put({ key: 'autoRunLimit', value: 20, reason })).toMatchObject(refused('要写一句为什么'));
    expect(await settings()).toEqual(defaults);
    expect(await changes()).toEqual([]);
    expect((await put({ key: 'autoRunLimit', value: 20, reason: '这周出差，白天看不了' })).status).toBe(200);
    expect(await settings()).toEqual({ ...defaults, autoRunLimit: 20 });
    // Larger is measured against the value now, not against the default.
    expect((await put({ key: 'autoRunLimit', value: 15 })).status).toBe(200);
    expect(await put({ key: 'autoRunLimit', value: 16 })).toMatchObject(refused('从 15 调大到 16 件是放宽'));
  });

  it('is refused when the value is out of range or not a finite number, whoever asks', async () => {
    const { put, settings, changes, being } = await service();
    for (const [key, { label, min, max, unit }] of Object.entries(workSettings)) {
      for (const value of [min - 0.01, max + 0.01, 0, -1, NaN, Infinity, -Infinity, '5', null, undefined, true, [5]])
        expect(() => settingChange(defaults, { key, value, reason: '有理由也不行' }), `${key} = ${String(value)}`).toThrow(`「${label}」只能填 ${min} 到 ${max} 之间的数（${unit}）。`);
      // Both ends of the range are in it.
      expect(settingChange(defaults, { key, value: min })).toMatchObject({ key, to: min });
      expect(settingChange(defaults, { key, value: max, reason: '试试上限' })).toMatchObject({ key, to: max });
    }
    for (const key of ['', 'gateMessageCap', 'autorunlimit', undefined, 7]) expect(() => settingChange(defaults, { key, value: 5 })).toThrow('key 无效：只能是 graceMinutes / autoRunLimit / autoRunHours');
    expect(() => settingChange(defaults, { key: 'autoRunLimit', value: 20, reason: 7 })).toThrow('reason 必须是');

    // The same through the route. JSON has no NaN and no Infinity: they arrive as null.
    for (const by of [undefined, being]) {
      for (const value of [0, 101, -3, null, '5', JSON.parse(JSON.stringify(NaN)), JSON.parse(JSON.stringify(Infinity))])
        expect(await put({ key: 'autoRunLimit', value, reason: '有理由也不行' }, by)).toMatchObject(refused('「连续做完几件没人看就停下」只能填 1 到 100 之间的数（件）。'));
      expect(await put({ key: 'autoRunHours', value: 0.4 }, by)).toMatchObject(refused('「没人看最多自己跑多久」只能填 0.5 到 72 之间的数（小时）。'));
      expect(await put({ key: 'graceMinutes', value: 1441, reason: '多等一会' }, by)).toMatchObject(refused('「执行器多久没动静算失联」只能填 1 到 1440 之间的数（分钟）。'));
      expect(await put({ key: 'somethingElse', value: 5 }, by)).toMatchObject(refused('key 无效'));
      expect(await put(null, by)).toMatchObject(refused('key 无效'));
    }
    expect(await settings()).toEqual(defaults);
    expect(await changes()).toEqual([]);
  });

  it('leaves one event each time: who, which setting, the value before and after, and the reason', async () => {
    const { put, changes, command, person } = await service();
    await put({ key: 'autoRunLimit', value: 5 });
    await put({ key: 'autoRunHours', value: 4, reason: '晚上不想被吵' });
    await command('config', { key: 'autoRunLimit', value: 3 });
    await put({ key: 'autoRunLimit', value: 6, reason: '3 件太碎了' });
    expect(await changes()).toEqual([
      { by: 'human', key: 'autoRunLimit', from: 10, to: 5, reason: undefined, title: '设置改动：连续做完几件没人看就停下 10→5 件' },
      { by: 'human', key: 'autoRunHours', from: 8, to: 4, reason: '晚上不想被吵', title: '设置改动：没人看最多自己跑多久 8→4 小时' },
      { by: 'being', key: 'autoRunLimit', from: 5, to: 3, reason: undefined, title: '设置改动：连续做完几件没人看就停下 5→3 件' },
      { by: 'human', key: 'autoRunLimit', from: 3, to: 6, reason: '3 件太碎了', title: '设置改动：连续做完几件没人看就停下 3→6 件' },
    ]);
    // Setting the value it already has is no change, and a refused one is none either.
    await put({ key: 'autoRunLimit', value: 6 });
    await put({ key: 'autoRunLimit', value: 60 });
    expect(await changes()).toHaveLength(4);
    // The events are on the same stream as every other event, in order.
    const { events } = (await person('events?limit=500')).body.data;
    expect(events.map((event: { type: string }) => event.type)).toEqual(['settings_changed', 'settings_changed', 'settings_changed', 'settings_changed']);
  });
});

describe('@work config', () => {
  it('reads the three values and the last five changes, the person\'s among them', async () => {
    const { put, command } = await service();
    expect(await command('config')).toEqual({ settings: defaults, changes: [], ...threshold, ...page });
    await put({ key: 'autoRunLimit', value: 5, reason: '先收紧看看' });
    expect(await command('config')).toEqual({ settings: { ...defaults, autoRunLimit: 5 },
      changes: [{ id: expect.any(String), at: expect.any(Number), by: 'human', key: 'autoRunLimit', from: 10, to: 5, reason: '先收紧看看' }], ...threshold, ...page });
    for (const value of [9, 8, 7, 6, 5]) await put({ key: 'graceMinutes', value });
    const { changes } = await command('config');
    expect(changes.map((row: { key: string; to: number }) => [row.key, row.to])).toEqual([['graceMinutes', 9], ['graceMinutes', 8], ['graceMinutes', 7], ['graceMinutes', 6], ['graceMinutes', 5]]);
    expect(changes[0].reason).toBeNull();
  });

  it('writes one setting by the same rules: tightening is free, loosening needs a reason', async () => {
    const { command, settings, changes } = await service();
    expect((await command('config', { key: 'autoRunHours', value: 2 })).settings).toEqual({ ...defaults, autoRunHours: 2 });
    // The refusal names the setting in the page's words for the person, and gives the Being the key and the field in `next_action`.
    expect(JSON.parse(await command('config', { key: 'autoRunHours', value: 6 }).catch(error => error.message))).toEqual({ ok: false,
      error: { code: 'invalid_argument', message: '把「没人看最多自己跑多久」从 2 调大到 6 小时是放宽，要写一句为什么。调小不用。' },
      next_action: '带上 reason 再发一次：@work config {"key":"autoRunHours","value":6,"reason":"为什么要放宽"}', retryable: false });
    expect(JSON.parse(await command('config', { key: 'autoRunHours', value: 100, reason: '想多跑会' }).catch(error => error.message))).toEqual({ ok: false,
      error: { code: 'invalid_argument', message: '「没人看最多自己跑多久」只能填 0.5 到 72 之间的数（小时）。' },
      next_action: 'key 是 autoRunHours，value 填 0.5 到 72 之间的数字', retryable: false });
    await expect(command('config', { value: 6 })).rejects.toThrow('key 无效');
    expect((await command('config', { key: 'autoRunHours', value: 6, reason: '这批任务都很长，2 小时做不完一件' })).settings.autoRunHours).toBe(6);
    expect(await settings()).toEqual({ ...defaults, autoRunHours: 6 });
    expect((await changes()).map(row => [row.by, row.from, row.to, row.reason])).toEqual([['being', 8, 2, undefined], ['being', 2, 6, '这批任务都很长，2 小时做不完一件']]);
  });

});

describe('taking a change back', () => {
  it('lets a person take back their own last change: the setting is what it was before it, and that is an event too', async () => {
    const { put, person, settings, changes } = await service();
    expect(await person('settings/revert', 'POST')).toMatchObject({ status: 404, body: { ok: false, error: { code: 'not_found', message: expect.stringContaining('没有可以撤回的改动') } } });
    await put({ key: 'autoRunLimit', value: 5 });
    await put({ key: 'autoRunHours', value: 4 });
    // Loosening back needs no reason: it is the person's own change that is undone.
    expect(await person('settings/revert', 'POST')).toMatchObject({ status: 200, body: { ok: true, data: { settings: { ...defaults, autoRunLimit: 5 } } } });
    expect(await settings()).toEqual({ ...defaults, autoRunLimit: 5 });
    expect((await changes()).at(-1)).toEqual({ by: 'human', key: 'autoRunHours', from: 4, to: 8, reason: '撤回上一次改动', title: '撤回设置改动：没人看最多自己跑多久 4→8 小时' });
    expect(await changes()).toHaveLength(3);
  });

  it('takes back the person\'s change and not what the Being changed after it', async () => {
    const { put, person, command, settings, changes } = await service();
    await put({ key: 'autoRunLimit', value: 5 });
    await command('config', { key: 'autoRunLimit', value: 3 });
    await command('config', { key: 'graceMinutes', value: 10 });
    expect((await person('settings/revert', 'POST')).status).toBe(200);
    // Back to the value before the person's change. The Being's change to another setting stands.
    expect(await settings()).toEqual({ ...defaults, graceMinutes: 10 });
    expect((await changes()).at(-1)).toMatchObject({ by: 'human', key: 'autoRunLimit', from: 3, to: 10 });
  });

  it('refuses a Being that tries to take back the person\'s change', async () => {
    const { put, being, settings, changes } = await service();
    await put({ key: 'autoRunLimit', value: 5 });
    expect(await being('settings/revert', 'POST')).toMatchObject({ status: 403, body: { ok: false, error: { code: 'forbidden_boundary', message: expect.stringContaining('撤回只能由人来做') } } });
    expect(await settings()).toEqual({ ...defaults, autoRunLimit: 5 });
    expect(await changes()).toHaveLength(1);
    // Nor can it loosen it back without saying why.
    expect(await put({ key: 'autoRunLimit', value: 10 }, being)).toMatchObject(refused('要写一句为什么'));
  });
});

describe('我在哪 after a person changed a setting', () => {
  const line = (text: string) => text.split('\n').at(-1);

  it('says so in a last line, until the Being has said where a task goes', async () => {
    const { put, here, inHand, command, person } = await service();
    const id = await inHand('做活动报名页');
    // UX4 §1b: the person made the task on the page, which the count line counts until the Being gives an account.
    expect(line((await here()).text)).toBe('另外：排队 0 件，在做 0 件，等人 0 件，等别人 0 件；人在页面上改了 1 处（@task events 看）');
    await put({ key: 'autoRunLimit', value: 5, reason: '先收紧看看' });
    const told = await here();
    expect(told.text.split('\n').slice(-2)).toEqual(['另外：排队 0 件，在做 0 件，等人 0 件，等别人 0 件；人在页面上改了 1 处（@task events 看）', '配置改过：autoRunLimit 10→5（人，理由：先收紧看看）']);
    expect(told.count).toBe('另外：排队 0 件，在做 0 件，等人 0 件，等别人 0 件；人在页面上改了 1 处（@task events 看）');

    // Several changes: one entry per setting, from the value before the first to the value after the last.
    await put({ key: 'autoRunLimit', value: 3 });
    await put({ key: 'autoRunHours', value: 4 });
    expect(line((await here()).text)).toBe('配置改过：autoRunLimit 10→3（人）；autoRunHours 8→4（人）');
    // A change that was taken back is no change.
    await person('settings/revert', 'POST');
    expect(line((await here()).text)).toBe('配置改过：autoRunLimit 10→3（人）');

    // The Being gives an account: it has read it, and the line is gone. With nothing in its hands the text is the count line alone.
    await command('end', { item_id: id, outcome: 'putback', reason: '先看配置' });
    expect((await here()).text).toBe('另外：排队 1 件，在做 0 件，等人 0 件，等别人 0 件');
    // A change after that account is told again, with nothing in its hands too.
    await put({ key: 'graceMinutes', value: 10 });
    expect((await here()).text).toBe('另外：排队 1 件，在做 0 件，等人 0 件，等别人 0 件\n配置改过：graceMinutes 15→10（人）');
  });

  it('does not tell the Being about its own changes', async () => {
    const { here, inHand, command } = await service();
    await inHand('做活动报名页');
    await command('config', { key: 'autoRunLimit', value: 5 });
    expect(line((await here()).text)).toBe('另外：排队 0 件，在做 0 件，等人 0 件，等别人 0 件；人在页面上改了 1 处（@task events 看）');
  });

  it('counts the line in the cap: the longest 我在哪 with all three settings changed still fits', async () => {
    const { put, here, task, command, being } = await service();
    const long = (text: string, length: number) => text.repeat(Math.ceil(length / text.length)).slice(0, length);
    let parentId = '';
    for (let layer = 0; layer < 6; layer++) parentId = await task(long(`第 ${layer} 层的任务标题很长`, 190), { parentId });
    const id = await task(long('手上这件事的标题也很长', 200), { parentId, goal: long('目标句子很长', 600),
      acceptanceCriteria: Array.from({ length: 20 }, (_, index) => long(`第 ${index + 1} 条检查项写得很细`, 120)), origin: { messageRef: long('m', 128), excerpt: long('原话很长', 200) } });
    await command('claim', { item_id: id, reason: '这件归我跟' });
    await being(`items/${id}/deliveries`, 'POST', { summary: '做好了' });
    await command('end', { item_id: id, outcome: 'waiting', at: Date.now() + 3_600_000, detail: long('等的事情说得很长', 900) });
    await command('claim', { item_id: id, reason: '接着做' });
    const reason = long('理由写得非常非常长', 1000);
    await put({ key: 'graceMinutes', value: 1439.5, reason });
    await put({ key: 'autoRunLimit', value: 99.5, reason });
    await put({ key: 'autoRunHours', value: 71.5, reason });
    const { text } = await here();
    expect(text.length).toBeLessThanOrEqual(workHereCap);
    expect(line(text)).toMatch(/^配置改过：graceMinutes 15→1439.5（人，理由：.{29}…）；autoRunLimit 10→99.5（人，理由：.{29}…）；autoRunHours 8→71.5（人，理由：.{29}…）$/);
    expect(text.split('\n')[0]).toContain(id);
  });

  it('fits with every other line at its longest too, and still has room to list a check', () => {
    const long = (text: string, length: number) => text.repeat(Math.ceil(length / text.length)).slice(0, length);
    const row = (id: string, fields: Partial<WorkItem>): WorkItem & WorkItemState => ({ id, title: long('标题很长', 200), description: '', projectId: '', goalId: '', executor: '', priority: 'none', labels: [], dueDate: '',
      parentId: '', createdAt: 1, updatedAt: 1, runIds: [], artifacts: [], notes: [], owner: { kind: 'being', since: 1 },
      uiState: 'waiting_you', label: '等你检查', nextActor: 'you', stateReason: long('等你决定的事说得很长', 700), ...fields });
    const held = 'work_' + long('0123456789abcdef-', 36);
    const items = [...Array.from({ length: 8 }, (_, index) => row(`work_layer_${index}`, { parentId: index ? `work_layer_${index - 1}` : '' })),
      row(held, { parentId: 'work_layer_7', goal: long('目标很长', 2000), origin: { sceneId: long('scene', 128), messageRef: long('msg', 128), excerpt: long('原话很长', 200) },
        latestDelivery: { version: 123456, at: 5 }, criteria: Array.from({ length: 200 }, (_, index) => ({ id: `crit_${index}`, text: long('要验的事', 400), addedAt: 1, addedBy: 'human' })),
        lastEnd: { outcome: 'waiting', at: 6, by: { kind: 'being' }, reason: long('理由很长', 900), handle: { kind: 'decision', ref: long('decision_', 200) } } })];
    const changed = (seq: number, key: string, from: number, to: number): WorkEvent => ({ seq, id: `event_${seq}`, at: seq, type: 'settings_changed', actor: { kind: 'human' }, source: 'human_confirmed',
      title: '配置改动', detail: long('理由很长', 1000), setting: { key, from, to } });
    const events: WorkEvent[] = [{ seq: 1, id: 'event_1', at: 1, type: 'owner_changed', workId: held, owner: { kind: 'being' }, actor: { kind: 'being' }, source: 'self_report', title: '认领' },
      changed(2, 'graceMinutes', 1.25, 1439.75), changed(3, 'autoRunLimit', 1.25, 99.75), changed(4, 'autoRunHours', 0.75, 71.75)];
    const { text } = workHere({ items, events, verdicts: [], being: {} });
    expect(text.length).toBeLessThanOrEqual(workHereCap);
    expect(text.split('\n').filter(row => /^\d+\. 要验的事/.test(row)).length).toBeGreaterThan(0);
    expect(line(text)).toMatch(/^配置改过：graceMinutes 1.25→1439.75（人，理由：.{29}…）；autoRunLimit 1.25→99.75（人，理由：.{29}…）；autoRunHours 0.75→71.75（人，理由：.{29}…）$/);
  });
});
