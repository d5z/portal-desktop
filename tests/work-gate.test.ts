import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gateBlockLimit, gateDecisionDraft, gatePrompt, turnGate } from '../desktop/main/portal/work-gate';
import type { WorkItems } from '../desktop/main/portal/work-items';
import { WorkNetwork } from '../desktop/main/portal/work-network';
import type { WorkEvent, WorkItem } from '../desktop/shared/work';

// S1: the turn-end gate. A Being that has a task in its hands says where it goes before the turn ends. `turnGate` only
// reads; a block and an escalation are recorded by `WorkItems.recordGateBlock` and `WorkItems.escalateGate`.

const judy = { kind: 'being', id: 't_judy' } as const;
const item = (id: string, fields: Partial<WorkItem> = {}): WorkItem => ({
  id, title: id === 'work_a' ? '做活动报名页' : '整理活动照片', description: '', projectId: '', goalId: '', executor: '', priority: 'none',
  labels: [], dueDate: '', parentId: '', createdAt: 1, updatedAt: 1, runIds: [], artifacts: [], notes: [], owner: { ...judy, since: 1 }, ...fields,
});
/** Events in the order given, numbered from 1. */
const stream = (...rows: (Partial<WorkEvent> & Pick<WorkEvent, 'type'>)[]): WorkEvent[] => rows.map((row, index) => ({
  seq: index + 1, id: `event_${index + 1}`, at: index + 1, actor: { kind: 'being' }, source: 'self_report', title: row.type, workId: 'work_a', ...row }));
const claimed = { type: 'owner_changed', owner: judy } as const;
const blocked = { type: 'turn_blocked', actor: { kind: 'system' } } as const;
const ended = { type: 'turn_ended', outcome: 'putback' } as const;
const gate = (events: WorkEvent[], items: WorkItem[] = [item('work_a')], turnStartSeq = 0, townId?: string) => turnGate({ items, events, turnStartSeq, being: { townId } });
const a = { verdict: 'block', itemId: 'work_a', prompt: '你手上有『做活动报名页』在进行，这一轮结束前要交代：做完、在等、要问，还是放回？用 @task end。' };

describe('turnGate', () => {
  it('passes when the Being has no task in its hands', () => {
    expect(gate([])).toEqual({ verdict: 'pass', why: 'no_active_item' });
    expect(gate([], [])).toEqual({ verdict: 'pass', why: 'no_active_item' });
    // Owning a task on paper is not having it in hand: nothing made the Being its owner in the events, and no run was started for it.
    expect(gate(stream({ type: 'work_created' }, { type: 'work_updated' }))).toEqual({ verdict: 'pass', why: 'no_active_item' });
  });

  it('passes a turn that only talked: chat, notes, reading and judging never put a task in its hands', () => {
    const unowned = [item('work_a', { owner: undefined })];
    const chat = stream({ type: 'note_added', workId: undefined }, { type: 'work_created' }, { type: 'work_updated' }, { type: 'note_added' },
      { type: 'verdict_recorded' }, { type: 'decision_opened' }, { type: 'waiting_set' }, { type: 'delivery_ready' });
    expect(gate(chat, unowned)).toEqual({ verdict: 'pass', why: 'no_active_item' });
    // A run nobody on the Being's side asked for (an automatic rule, a person at the desktop) is not the Being's either.
    expect(gate(stream({ type: 'run_started', actor: { kind: 'system' } }), unowned)).toEqual({ verdict: 'pass', why: 'no_active_item' });
    expect(gate(stream({ type: 'run_started', actor: { kind: 'system' }, requestedBy: { kind: 'human' } }), unowned)).toEqual({ verdict: 'pass', why: 'no_active_item' });
  });

  it('blocks when the Being became the owner, or started a run, and has not said where the task goes', () => {
    expect(gate(stream(claimed))).toEqual({ ...a, blocksSoFar: 0 });
    // A run of a task it owns puts the task back in its hands, whoever pressed the button.
    expect(gate(stream(claimed, ended, { type: 'run_started', actor: { kind: 'system' } }))).toEqual({ ...a, blocksSoFar: 0 });
    // A run it asked for on a task nobody owns counts too.
    expect(gate(stream({ type: 'run_started', actor: { kind: 'system' }, requestedBy: { kind: 'being' } }), [item('work_a', { owner: undefined })])).toEqual({ ...a, blocksSoFar: 0 });
    // The question does not depend on where the turn began.
    expect(gate(stream(claimed), undefined, 1)).toEqual({ ...a, blocksSoFar: 0 });
  });

  it('passes once the task was accounted for in this turn', () => {
    expect(gate(stream(claimed, ended))).toEqual({ verdict: 'pass', why: 'ended' });
    expect(gate(stream(claimed, { type: 'note_added' }, ended), undefined, 1)).toEqual({ verdict: 'pass', why: 'ended' });
    for (const outcome of ['done', 'waiting', 'ask', 'putback'] as const) expect(gate(stream(claimed, { type: 'turn_ended', outcome }))).toEqual({ verdict: 'pass', why: 'ended' });
    // Accounted for in an earlier turn, there is simply nothing in its hands now.
    expect(gate(stream(claimed, ended), undefined, 2)).toEqual({ verdict: 'pass', why: 'no_active_item' });
  });

  it('counts the blocks since the last account, and after two asks a person instead of blocking a third time', () => {
    expect(gate(stream(claimed, blocked))).toEqual({ ...a, blocksSoFar: 1 });
    const twice = stream(claimed, blocked, blocked);
    expect(gateBlockLimit).toBe(2);
    expect(gate(twice)).toEqual({ verdict: 'escalate', itemId: 'work_a', decision: { question: '『做活动报名页』还没交代去向，怎么处理？', options: [
      { id: 'continue', label: '继续由它做', consequence: expect.any(String) }, { id: 'putback', label: '放回排队', consequence: expect.any(String) },
      { id: 'takeover', label: '我来接手', consequence: expect.any(String) }, { id: 'cancel', label: '取消', consequence: expect.any(String) }] } });
    // It never goes back to blocking on its own, however many more times it is asked.
    expect(gate(stream(claimed, blocked, blocked, blocked)).verdict).toBe('escalate');
    expect(gate(twice)).toEqual(gate(twice));
    expect(gate(twice)).toMatchObject({ decision: gateDecisionDraft('做活动报名页') });
    expect(a.prompt).toBe(gatePrompt('做活动报名页'));
  });

  it('starts the count again after an account', () => {
    const again = stream(claimed, blocked, blocked, ended, { type: 'run_started', actor: { kind: 'system' } });
    expect(gate(again)).toEqual({ ...a, blocksSoFar: 0 });
    expect(gate([...again, ...stream(blocked).map(event => ({ ...event, seq: 6, id: 'event_6' }))])).toEqual({ ...a, blocksSoFar: 1 });
    // A block that came before the task was last accounted for is not counted after it was picked up again.
    expect(gate(stream(claimed, blocked, ended, claimed, blocked))).toEqual({ ...a, blocksSoFar: 1 });
  });

  it('does not count a closed task, a deleted one, or one that went to someone else as in its hands', () => {
    const closed = { outcome: 'done', at: 5, by: { kind: 'human' } } as const;
    expect(gate(stream(claimed), [item('work_a', { closed })])).toEqual({ verdict: 'pass', why: 'no_active_item' });
    expect(gate(stream(claimed), [item('work_a', { closed: { ...closed, outcome: 'cancelled' } })])).toEqual({ verdict: 'pass', why: 'no_active_item' });
    expect(gate(stream(claimed, blocked, blocked), [item('work_a', { closed })])).toEqual({ verdict: 'pass', why: 'no_active_item' });
    expect(gate(stream(claimed), [])).toEqual({ verdict: 'pass', why: 'no_active_item' });
    const handed = stream(claimed, { type: 'owner_changed', owner: { kind: 'human' } });
    expect(gate(handed, [item('work_a', { owner: { kind: 'human', since: 2 } })])).toEqual({ verdict: 'pass', why: 'no_active_item' });
    // Another Being's task is not this Being's.
    expect(gate(stream({ type: 'owner_changed', owner: { kind: 'being', id: 't_other' } }), [item('work_a', { owner: { kind: 'being', id: 't_other', since: 1 } })], 0, 't_judy'))
      .toEqual({ verdict: 'pass', why: 'no_active_item' });
    expect(gate(stream(claimed), undefined, 0, 't_judy')).toEqual({ ...a, blocksSoFar: 0 });
  });

  it('asks about the task that came into its hands last, and then about the one before it', () => {
    const items = [item('work_a'), item('work_b')];
    const both = stream(claimed, { ...claimed, workId: 'work_b' });
    expect(gate(both, items)).toMatchObject({ verdict: 'block', itemId: 'work_b', prompt: gatePrompt('整理活动照片') });
    expect(gate([...both, ...stream({ ...ended, workId: 'work_b' }).map(event => ({ ...event, seq: 3, id: 'event_3' }))], items)).toMatchObject({ verdict: 'block', itemId: 'work_a', blocksSoFar: 0 });
    // Blocks are counted per task.
    expect(gate(stream(claimed, blocked, blocked, { ...claimed, workId: 'work_b' }), items)).toMatchObject({ verdict: 'block', itemId: 'work_b', blocksSoFar: 0 });
  });

  it('changes nothing it is given', () => {
    const events = stream(claimed, blocked, ended, claimed);
    const items = [item('work_a')];
    const before = JSON.stringify({ events, items });
    expect(gate(events, items)).toEqual({ ...a, blocksSoFar: 0 });
    expect(gate(stream(claimed, blocked, blocked), items).verdict).toBe('escalate');
    expect(JSON.stringify({ events, items })).toBe(before);
  });
});

describe('the gate on the task service', () => {
  const endpoint = 'fixture-being';
  const roots: string[] = [];
  afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true, maxRetries: 3 }))); });
  const fields = { title: '做活动报名页', description: '', projectId: '', executor: '', priority: 'none', labels: [], dueDate: '', parentId: '', acceptanceCriteria: '报名页能打开' };

  async function service() {
    const root = await mkdtemp(path.join(os.tmpdir(), 'work-gate-'));
    roots.push(root);
    const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory: root, endpoint }));
    network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: false });
    const person = async (route: string, method = 'GET', body?: unknown) => {
      const response = await network.handle(new Request(`beings://desktop/api/work/${route}`, {
        method, headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }));
      return { status: response.status, body: await response.json().catch(() => null) };
    };
    const command = async (verb: string, input: object) => JSON.parse(await network.context(`${verb} ${JSON.stringify(input)}`, undefined, 'scene'));
    const latest = async () => (await person('events?limit=1')).body.data.latest as number;
    const id: string = (await person('items', 'POST', fields)).body.id;
    // Nothing calls the two writers yet: the chat forwarder that enforces the gate comes in the next slice. Until then the
    // test stands in for it, on the store the service itself writes to.
    const { items } = network as unknown as { items: WorkItems };
    return { network, items, person, command, latest, id };
  }

  it('answers the same on the route and on the command, reads only, and refuses a turn_start_seq that is not a seq', async () => {
    const { network, person, command, latest, id } = await service();
    const start = await latest();
    expect(await person(`gate?turn_start_seq=${start}`)).toEqual({ status: 200, body: { ok: true, data: { verdict: 'pass', why: 'no_active_item' } } });
    expect(await command('gate', { turn_start_seq: start })).toEqual({ verdict: 'pass', why: 'no_active_item' });

    await command('claim', { item_id: id, reason: '报名页归我跟' });
    const block = { verdict: 'block', itemId: id, prompt: gatePrompt('做活动报名页'), blocksSoFar: 0 };
    const seq = await latest();
    expect(await person(`gate?turn_start_seq=${start}`)).toEqual({ status: 200, body: { ok: true, data: block } });
    expect(await command('gate', { turn_start_seq: start })).toEqual(block);
    // Asking is not recorded: no event, no block counted.
    expect(await latest()).toBe(seq);
    expect(await command('gate', { turn_start_seq: start })).toEqual(block);

    for (const raw of ['', '-1', '1.5', 'abc', '1e99']) expect(await person(`gate?turn_start_seq=${raw}`))
      .toMatchObject({ status: 400, body: { ok: false, error: { code: 'invalid_argument', message: expect.stringContaining('turn_start_seq 必须是不小于 0 的整数') } } });
    expect(await person('gate')).toMatchObject({ status: 400, body: { ok: false, error: { code: 'invalid_argument' } } });
    for (const value of [undefined, '3', -1, 1.5]) await expect(network.context(`gate ${JSON.stringify({ turn_start_seq: value })}`)).rejects.toMatchObject({ code: 'invalid_argument', status: 400 });
    expect((await person('gate?turn_start_seq=0', 'POST', {})).status).toBe(405);
  });

  it('records each block, turns the third into a decision for the person, and then lets the turn end', async () => {
    const { items, person, command, latest, id } = await service();
    await command('claim', { item_id: id, reason: '报名页归我跟' });
    const start = await latest();
    const source = (await person(`items/${id}`)).body.lastSource;

    // Two turns end without an account. The caller that enforces the gate records each one.
    for (const blocksSoFar of [0, 1]) {
      expect(await command('gate', { turn_start_seq: start })).toMatchObject({ verdict: 'block', itemId: id, blocksSoFar });
      expect(await items.recordGateBlock(endpoint, id)).toMatchObject({ type: 'turn_blocked', workId: id, actor: { kind: 'system' }, title: '没交代被拦：做活动报名页', detail: gatePrompt('做活动报名页') });
    }
    // A block is not a change to the task.
    expect((await person(`items/${id}`)).body).toMatchObject({ lastSource: source, uiState: 'queued', owner: { kind: 'being' } });

    // The third time the gate does not block: the question goes to a person.
    const escalate = await command('gate', { turn_start_seq: start });
    expect(escalate).toEqual({ verdict: 'escalate', itemId: id, decision: gateDecisionDraft('做活动报名页') });
    const { decision } = await items.escalateGate(endpoint, id);
    expect(decision).toMatchObject({ workId: id, status: 'open', question: '『做活动报名页』还没交代去向，怎么处理？', createdBy: '回合结束闸', sceneId: 'scene',
      options: [{ id: 'continue', label: '继续由它做' }, { id: 'putback', label: '放回排队' }, { id: 'takeover', label: '我来接手' }, { id: 'cancel', label: '取消' }] });
    // 等你决定, with the person named as the one it is stuck on. The owner did not change.
    expect((await person(`items/${id}`)).body).toMatchObject({ uiState: 'waiting_you', label: '等你', nextActor: 'you', stateReason: '等你决定：人 · 受阻：连续两轮没交代去向',
      owner: { kind: 'being' }, waiting: { kind: 'human_decision', detail: '人 · 受阻：连续两轮没交代去向', handle: { kind: 'decision', ref: decision.id } },
      lastEnd: { outcome: 'ask', by: { kind: 'system' }, handle: { kind: 'decision', ref: decision.id } } });
    const events = (await person(`events?workId=${id}&limit=500`)).body.data.events as { type: string; outcome?: string }[];
    expect(events.map(event => event.type).slice(-4)).toEqual(['turn_blocked', 'turn_blocked', 'decision_opened', 'turn_ended']);
    expect(events.at(-1)).toMatchObject({ type: 'turn_ended', actor: { kind: 'system' }, outcome: 'ask', handle: { kind: 'decision', ref: decision.id } });

    // Asked once: the gate passes from here on, and asking again opens no second decision.
    expect(await command('gate', { turn_start_seq: start })).toEqual({ verdict: 'pass', why: 'ended' });
    expect((await items.escalateGate(endpoint, id)).decision.id).toBe(decision.id);
    expect((await person(`decisions?workId=${id}`)).body.data).toHaveLength(1);

    // The person's answer ends the wait, and the count starts over when the Being picks the task up again.
    expect((await person(`decisions/${decision.id}/decide`, 'POST', { choice: 'continue', decidedBy: '泽平' })).status).toBe(200);
    expect((await person(`items/${id}`)).body).not.toHaveProperty('waiting');
    await command('claim', { item_id: id, reason: '泽平说继续由我做' });
    expect(await command('gate', { turn_start_seq: await latest() })).toMatchObject({ verdict: 'block', itemId: id, blocksSoFar: 0 });
  });

  it('passes after @work end and counts from zero the next time', async () => {
    const { items, command, latest, id } = await service();
    await command('claim', { item_id: id, reason: '报名页归我跟' });
    const start = await latest();
    await items.recordGateBlock(endpoint, id);
    expect(await command('gate', { turn_start_seq: start })).toMatchObject({ verdict: 'block', blocksSoFar: 1 });
    await command('end', { item_id: id, outcome: 'putback', reason: '先做更急的' });
    expect(await command('gate', { turn_start_seq: start })).toEqual({ verdict: 'pass', why: 'ended' });
    // The next turn starts after that account: nothing is in its hands until it picks the task up again.
    const next = await latest();
    expect(await command('gate', { turn_start_seq: next })).toEqual({ verdict: 'pass', why: 'no_active_item' });
    await command('claim', { item_id: id, reason: '现在接着做' });
    expect(await command('gate', { turn_start_seq: next })).toMatchObject({ verdict: 'block', itemId: id, blocksSoFar: 0 });
  });

  it('refuses to record a block or an escalation for a task that does not exist or has ended', async () => {
    const { items, person, id } = await service();
    await expect(items.recordGateBlock(endpoint, 'work_00000000-0000-4000-8000-000000000000')).rejects.toMatchObject({ code: 'not_found', status: 404 });
    await person(`items/${id}/cancel`, 'POST', { reason: '活动取消了' });
    await expect(items.escalateGate(endpoint, id)).rejects.toMatchObject({ code: 'already_exists', status: 409 });
  });
});
