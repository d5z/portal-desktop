import { mkdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkBoardView } from '../desktop/renderer/app/components/work-board';
import { WorkBoardModel, workStateWord, workTaskView } from '../desktop/renderer/app/models/work-board';
import { workHome, workParked } from '../desktop/renderer/app/models/work-home';
import { WorkModel } from '../desktop/renderer/app/models/work';
import { workSample } from '../desktop/renderer/app/models/work-view-fixtures';
import type { BrowserWindowConstructorOptions } from 'electron';
import { createProjectChooser } from '../desktop/main/app/project-chooser';
import { WorkNetwork } from '../desktop/main/portal/work-network';
import { workItemState } from '../desktop/shared/work';
import { taskGoalManual, taskManual, taskVerbs } from '../desktop/shared/work-task';
import { endpoint, scene, scheduleFixture } from './work-schedule-fixture';
import { workGroup, workRows } from './support/work-home';

// SPEC-UX11. Each test is named for the check it pins.

const NOW = Date.UTC(2026, 10, 27, 9, 0, 0);
const closers: (() => unknown)[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const close of closers.splice(0).reverse()) await close();
});

async function opened() {
  const fixture = await scheduleFixture();
  closers.push(fixture.close);
  return fixture;
}

/** What Portal was asked to tell the Being, with the fields the wake carries. */
type Told = { scene_id?: string; title?: string; summary?: string; event?: { type?: string; item_id?: string; run_id?: string; next_step?: string } };

describe('A1 a task nobody started is not shown as 在做', () => {
  it('1. workItemState stays 排队中, and the home puts it under 待认领', () => {
    const data = workSample(NOW);
    const tasks = data.items.map(row => workTaskView(data, row));
    const feedback = tasks.find(task => task.item.id === 'work_sample_feedback')!;
    expect(workParked(feedback)).toBe(true);
    expect(workItemState(feedback.item, { runs: [] })).toMatchObject({ uiState: 'queued', label: '待认领', nextActor: 'nobody', stateReason: '还没有人认领' });
    expect(workStateWord('queued', '排队中', feedback.item.owner)).toBe('待认领');
    const home = workHome(tasks, data);
    expect(home.unclaimed.map(row => row.task.item.id)).toEqual(['work_sample_feedback']);
    expect(home.doing.map(row => row.task.item.id)).not.toContain('work_sample_feedback');
    expect(home.unclaimed[0].rail).toBe('unclaimed');
  });

  it('2. a run, a delivery, a return, or an owner keeps the task out of 待认领', () => {
    const data = workSample(NOW);
    const tasks = data.items.map(row => workTaskView(data, row));
    const home = workHome(tasks, data);
    const parked = new Set(home.unclaimed.map(row => row.task.item.id));
    for (const task of tasks) {
      const owned = !!task.item.owner && task.item.owner.kind !== 'unclaimed';
      if (task.active || task.version || owned) expect(parked.has(task.item.id), task.item.title).toBe(false);
    }
    // The sample's owned, not-started task stays in 等你. The running one stays in 正在做.
    expect(home.waiting.map(row => row.task.item.id)).toContain('work_sample_notes');
    expect(home.doing.map(row => row.task.item.id)).toContain('work_sample_csv');
  });

  it('3. the home renders that task in the 待认领 group, not under 正在做', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    const work = new WorkModel();
    work.configure('https://being.test/willow');
    const board = new WorkBoardModel(work, () => NOW, workSample);
    await board.load();
    const html = renderToStaticMarkup(createElement(WorkBoardView, { board, host: {}, now: NOW }));
    const doing = workGroup(html, 'doing');
    const unclaimed = workGroup(html, 'unclaimed');
    expect(doing).not.toContain('整理上季度的客户反馈');
    expect(workRows(unclaimed).map(row => row.title)).toEqual(['整理上季度的客户反馈']);
    expect(unclaimed).toContain('待认领');
    expect(unclaimed).toContain('data-rail="unclaimed"');
  });
});

describe('A2 add-project closes the chooser when the wait expires', () => {
  it('1 and 2. timeout closes the chooser and says nothing was registered; a late open is still an event', async () => {
    const { network, told, root } = await opened();
    const late = path.join(root, 'late');
    await mkdir(late);
    let closed = 0;
    const choices: ((directory: string | null) => void)[] = [];
    network.cancelProjectChoice = () => { closed += 1; };
    network.chooseProject = () => new Promise(resolve => { choices.push(resolve); });
    network.projectChoiceWait = 20;
    const reply = JSON.parse(await network.context('add-project', undefined, scene.scene_id));
    expect(closed).toBe(1);
    expect(reply).toMatchObject({ ok: false, error: 'timeout' });
    expect(reply.message).toContain('已关闭，没有登记');
    expect(reply.waiting_for_user).toBeUndefined();
    choices[0](late);
    const wakes = told as Told[];
    await vi.waitFor(() => expect(wakes.some(row => row.title?.includes('项目已添加'))).toBe(true));
    expect(wakes.find(row => row.title?.includes('项目已添加'))).toMatchObject({ scene_id: scene.scene_id });
    const before = told.length;
    const again = JSON.parse(await network.context('add-project', undefined, scene.scene_id));
    expect(again.message).toContain('已关闭，没有登记');
    choices[1](null);
    await Promise.resolve();
    expect(told).toHaveLength(before);
  });

  it('3. a choice made before the wait answers as it does now', async () => {
    const { network, root } = await opened();
    const directory = path.join(root, 'chosen');
    await mkdir(directory);
    network.projectChoiceWait = 500;
    network.chooseProject = async () => directory;
    const reply = JSON.parse(await network.context('add-project', undefined, scene.scene_id));
    expect(reply.project.directory).toBe(await realpath(directory));
    expect(reply.usage).toContain('project.id');
    expect(reply.waiting_for_user).toBeUndefined();
    expect(reply.error).toBeUndefined();
  });

  it('4. the chooser parent is shown, and the wait destroys it', async () => {
    const { network } = await opened();
    const windows: FakeChooser[] = [];
    const owner = { isDestroyed: () => false, getBounds: () => ({ x: 100, y: 40, width: 1280, height: 800 }) };
    class FakeChooser {
      destroyed = false;
      constructor(public options: BrowserWindowConstructorOptions) { windows.push(this); }
      isDestroyed() { return this.destroyed; }
      isVisible() { return this.options.show !== false && !this.destroyed; }
      show() { this.options.show = true; }
      focus() {}
      destroy() {
        if (this.destroyed) return;
        this.destroyed = true;
        this.onDestroy?.();
      }
      onDestroy?: () => void;
    }
    let dialogParent: FakeChooser | undefined;
    const logs: string[] = [];
    const chooser = createProjectChooser({
      BrowserWindow: FakeChooser,
      showOpenDialog: parent => new Promise(resolve => {
        dialogParent = parent;
        parent.onDestroy = () => resolve({ canceled: true, filePaths: [] });
      }),
      owner: () => owner,
      log: detail => logs.push(detail),
    });
    network.chooseProject = chooser.chooseProject;
    network.cancelProjectChoice = chooser.cancelProjectChoice;
    network.projectChoiceWait = 20;
    const reply = JSON.parse(await network.context('add-project', undefined, scene.scene_id));
    expect(windows[0].options.show).not.toBe(false);
    expect(windows[0].options.parent).toBe(owner);
    expect(dialogParent).toBe(windows[0]);
    expect(windows[0].destroyed).toBe(true);
    expect(reply).toMatchObject({ ok: false, error: 'timeout' });
    expect(reply.message).toContain('已关闭，没有登记');
    await Promise.resolve();
    const parsed = logs.map(line => JSON.parse(line) as { event: string; result: string | null });
    expect(parsed.map(row => `${row.event}:${row.result ?? ''}`)).toEqual(['opened:', 'closed:timeout']);
  });
});

describe('B1 @task update rewrites the checks', () => {
  it('1, 2 and 3. the new text is what verify numbers, an old verdict does not move onto it, and the reply names the checks', async () => {
    const { atTask, stored } = await opened();
    const noted = await atTask('note', { title: '改检查项', checks: ['旧的第一条', '旧的第二条'] });
    await atTask('dispatch', { item_id: noted.item_id, executor: 'self' });
    expect(await atTask('verify', { item_id: noted.item_id, check: 1, result: 'pass', evidence: 'exit 0' })).toMatchObject({ ok: true, check: 1 });
    expect(await atTask('verify', { item_id: noted.item_id, check: 2, result: 'pass', evidence: 'exit 0' })).toMatchObject({ ok: true, check: 2 });
    const before = (await stored()).items.find(row => row.id === noted.item_id)!.criteria!;
    const updated = await atTask('update', { item_id: noted.item_id, acceptanceCriteria: ['新的第一条', '旧的第二条'] });
    expect(updated.criteriaChanged).toEqual([{ check: 1, from: '旧的第一条', to: '新的第一条', voided: true }]);
    expect(updated.criteria_note).toContain('作废');
    const item = (await stored()).items.find(row => row.id === noted.item_id)!;
    expect(item.criteria?.map(row => row.text)).toEqual(['新的第一条', '旧的第二条']);
    expect(item.criteria![0].id).not.toBe(before[0].id);
    expect(item.criteria![1].id).toBe(before[1].id);
    const verdicts = (await stored()).verdicts || [];
    expect(verdicts.some(row => row.criterionId === item.criteria![0].id)).toBe(false);
    expect(verdicts.some(row => row.criterionId === item.criteria![1].id && row.result === 'pass')).toBe(true);
    const shown = await atTask('show', { item_id: noted.item_id });
    expect(shown.checks.map((row: { check: number; text: string; result: string }) => [row.check, row.text, row.result])).toEqual([
      [1, '新的第一条', 'pending'], [2, '旧的第二条', 'pass'],
    ]);
  });
});

describe('B2 @task show', () => {
  it('1, 2 and 3. help lists show, the reply has the task, and it stays under 8KB with the last 10 events', async () => {
    expect(taskVerbs.show).toEqual(['item_id']);
    expect(taskManual).toMatch(/@task show \{"item_id":"…"}/);
    expect([...taskManual].length).toBeLessThanOrEqual(800);
    const fixture = await opened();
    const noted = await fixture.atTask('note', { title: '看一件', checks: ['能看'] });
    for (let seq = 0; seq < 12; seq++) await fixture.items.appendEvent(endpoint, { type: 'note_added', workId: noted.item_id, actor: { kind: 'being' }, source: 'self_report', title: `动态 ${seq} ${'名'.repeat(800)}` });
    const shown = await fixture.atTask('show', { item_id: noted.item_id });
    expect(shown).toMatchObject({ ok: true, item_id: noted.item_id, title: '看一件', label: expect.any(String), stateReason: expect.any(String), run_id: null, project: null, goal: null });
    expect(shown.checks).toEqual([expect.objectContaining({ check: 1, text: '能看', result: 'pending' })]);
    expect(shown.decisions).toEqual([]);
    expect(shown.events.length).toBeLessThanOrEqual(10);
    expect(shown.events_total).toBeGreaterThan(10);
    expect(shown.events_more).toContain('@work events');
    expect(shown.events_more).toContain('回包太长');
    expect(Buffer.byteLength(JSON.stringify(shown))).toBeLessThanOrEqual(8192);
    expect(await fixture.network.task('help')).toBe(taskManual);
  });
});

describe('B3 a decision that starts a self run', () => {
  it('1 and 2. the wake names the item and the run, and dispatching self again reuses it', async () => {
    const { atTask, person, network, told, stored } = await opened();
    const noted = await atTask('note', { title: '发布说明', checks: ['写完了'], touches: ['outward'] });
    const asked = await atTask('dispatch', { item_id: noted.item_id, executor: 'self', touches: ['outward'] });
    expect(asked).toMatchObject({ ok: false, error: { code: 'threshold_ask' } });
    expect((await person(`decisions/${asked.decision_id}/decide`, 'POST', { choice: 'always', decidedBy: '景明' })).status).toBe(200);
    await network.collectResults();
    const wake = (told as Told[]).find(row => row.event?.type === 'decision_made');
    expect(wake?.event).toMatchObject({ item_id: noted.item_id, run_id: expect.stringMatching(/^self_/), next_step: '直接 @task verify 再 @task end，不用再派发' });
    expect(wake?.summary).toContain(noted.item_id);
    expect(wake?.summary).toContain('不用再');
    const runId = wake!.event!.run_id as string;
    const again = await atTask('dispatch', { item_id: noted.item_id, executor: 'self' });
    expect(again).toMatchObject({ ok: true, reused: true, run_id: runId, executor: 'self' });
    expect(again.next_step).toContain('不用再派发');
    expect((await stored()).items.find(row => row.id === noted.item_id)!.runIds).toEqual([runId]);
  });
});

describe('B4 verify and end on a task that is only queued', () => {
  it('1 and 3. verify opens a self run and says so, and a threshold still stops it', async () => {
    const fixture = await opened();
    const { atTask, stored } = fixture;
    const noted = await atTask('note', { title: '排队里的一件', checks: ['做完能看'] });
    const judged = await atTask('verify', { item_id: noted.item_id, check: 1, result: 'pass', evidence: 'exit 0' });
    expect(judged).toMatchObject({ ok: true, opened_self: true, run_id: expect.stringMatching(/^self_/), result: 'pass' });
    expect(judged.note).toContain('已自动开了一次 self');
    expect((await stored()).items.find(row => row.id === noted.item_id)!.runIds).toEqual([judged.run_id]);

    const held = await atTask('note', { title: '发布到线上', checks: ['发了'] });
    const refused = await atTask('verify', { item_id: held.item_id, check: 1, result: 'pass', evidence: 'exit 0' });
    expect(refused.ok).toBe(false);
    expect(refused.error.code === 'threshold_unconfirmed' || refused.error.code === 'threshold_ask').toBe(true);
    const heldItem = (await stored()).items.find(row => row.id === held.item_id)!;
    expect(heldItem.activeRun).toBeUndefined();
    expect((await stored()).verdicts?.some(row => heldItem.criteria?.some(criterion => criterion.id === row.criterionId))).toBe(false);

    const busy = await atTask('note', { title: '执行器还在跑', checks: ['有成果再判'] });
    await fixture.items.update(endpoint, data => {
      const item = data.items.find(row => row.id === busy.item_id)!;
      item.runIds.push('sub_busy');
      item.activeRun = { taskId: 'sub_busy' };
    });
    const waiting = await atTask('verify', { item_id: busy.item_id, check: 1, result: 'pass', evidence: 'exit 0' });
    expect(waiting).toMatchObject({ ok: false, error: { code: 'version_conflict' } });
    expect(waiting.next_action).toContain('等它交回成果再判');
    expect((await stored()).items.find(row => row.id === busy.item_id)!.runIds).toEqual(['sub_busy']);
  });

  it('2. end with no run out says what to do next', async () => {
    const { atTask } = await opened();
    const noted = await atTask('note', { title: '还没派', checks: ['有'] });
    const ended = await atTask('end', { item_id: noted.item_id, outcome: 'waiting', run_id: 'sub_missing' });
    expect(ended).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(ended.next_action).toContain('dispatch');
    expect(ended.next_action).toContain('external');
  });
});

describe('B5 an executor outside Work', () => {
  it('1. notify-external wakes the Being in the chat the wait was set from', async () => {
    const { atTask, told, stored } = await opened();
    const noted = await atTask('note', { title: '等一个线程', checks: ['线程结束'] });
    expect(await atTask('end', { item_id: noted.item_id, outcome: 'waiting', external: { kind: 'external', ref: 'cursor:job-9' } })).toMatchObject({
      ok: true, handle: { kind: 'external', ref: 'cursor:job-9' }, label: '等别人',
    });
    const back = await atTask('notify-external', { ref: 'cursor:job-9' });
    expect(back).toMatchObject({ ok: true, woken: [{ item_id: noted.item_id, scene_id: scene.scene_id }] });
    expect((told as Told[]).some(row => row.scene_id === scene.scene_id && row.event?.type === 'waiting_cleared')).toBe(true);
    expect((await stored()).items.find(row => row.id === noted.item_id)!.waiting).toBeUndefined();
  });

  it('1. a Codex thread that is no longer running wakes the Being; a read that fails does not', async () => {
    const fixture = await opened();
    const noted = await fixture.atTask('note', { title: '等 Codex', checks: ['线程结束'] });
    await fixture.atTask('end', { item_id: noted.item_id, outcome: 'waiting', external: { kind: 'external', ref: 'codex:thread-7' } });
    fixture.network.bridge = { read: async () => { throw new Error('codex 没开'); }, close: () => {} } as unknown as WorkNetwork['bridge'];
    await fixture.network.wakeDue();
    expect((await fixture.stored()).items.find(row => row.id === noted.item_id)!.waiting?.handle?.ref).toBe('codex:thread-7');
    fixture.network.bridge = { read: async () => ({ taskId: 'agent_codex_thread-7', steps: [], turns: [{ task: { id: 't', sceneId: scene.scene_id, status: 'done' as const, createdAt: 1 }, steps: [] }] }), close: () => {} } as unknown as WorkNetwork['bridge'];
    await fixture.network.wakeDue();
    expect((await fixture.stored()).items.find(row => row.id === noted.item_id)!.waiting).toBeUndefined();
    expect((fixture.told as Told[]).some(row => row.event?.type === 'waiting_cleared' && row.title?.includes('外部执行器结束了'))).toBe(true);
  });

  it('2. a fallback time wakes only after it comes, and a pure external wait does not', async () => {
    const fixture = await opened();
    const quiet = await fixture.atTask('note', { title: '只等句柄', checks: ['有'] });
    await fixture.atTask('end', { item_id: quiet.item_id, outcome: 'waiting', external: { kind: 'external', ref: 'cursor:quiet' } });
    fixture.advance(60_000);
    await fixture.network.wakeDue();
    expect((await fixture.stored()).items.find(row => row.id === quiet.item_id)!.waiting?.handle?.kind).toBe('external');

    const noted = await fixture.atTask('note', { title: '等句柄带兜底', checks: ['有'] });
    const at = fixture.network.now() + 2_000;
    await fixture.atTask('end', { item_id: noted.item_id, outcome: 'waiting', external: { kind: 'external', ref: 'cursor:later' }, at });
    await fixture.network.wakeDue();
    expect((await fixture.stored()).items.find(row => row.id === noted.item_id)!.waiting?.handle?.kind).toBe('external');
    fixture.advance(5_000);
    await fixture.network.wakeDue();
    const cleared = (await fixture.stored()).events?.filter(event => event.workId === noted.item_id && event.type === 'waiting_cleared').at(-1);
    expect(cleared?.title).toContain('兜底');
    expect((await fixture.stored()).items.find(row => row.id === noted.item_id)!.waiting).toBeUndefined();
    // The due wake also speaks in the chat. Wait until that turn has finished writing before the fixture directory goes away.
    await fixture.settled();
  });

  it('3. create-goal without a project says so, help goal shows a project, and a new task inherits the goal project', async () => {
    const { atTask, network, root, stored } = await opened();
    expect(taskGoalManual).toMatch(/"projectId":"proj_…"/);
    expect(await network.task('help goal')).toBe(taskGoalManual);
    const bare = await atTask('create-goal', { title: '先不放目录', outcome: '有个结论', acceptanceCriteria: [], status: 'active' });
    expect(bare.project_hint).toContain('项目');
    const directory = path.join(root, 'site');
    await mkdir(directory);
    const project = await (await network.handle(new Request('beings://desktop/api/subagent/projects', {
      method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: JSON.stringify({ directory }),
    }))).json() as { id: string };
    const goal = await atTask('create-goal', { title: '放在这个目录', outcome: '有个结论', acceptanceCriteria: [], status: 'active', projectId: project.id });
    expect(goal.project_hint).toBeUndefined();
    expect(goal.projectId).toBe(project.id);
    const noted = await atTask('note', { title: '跟着目标的任务', goal_id: goal.id, checks: ['在目录里'] });
    expect((await stored()).items.find(row => row.id === noted.item_id)!.projectId).toBe(project.id);
  });
});
