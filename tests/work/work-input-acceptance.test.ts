import { expect, it } from 'vitest';
import {
  workAcceptedDelivery,
  workInputConfirmation,
  workLatestDelivery,
} from '../../desktop/shared/work/domain';
import { createDeliveryFixture } from './delivery-fixture';

async function chain(reviewer: 'internal' | 'being', mode?: 'resumed' | 'during-work') {
  const f = await createDeliveryFixture();
  const a = await f.make('A 数据');
  const b = await f.make('B 报告');
  const c = await f.make('C 发布');
  const source = 'work/items/' + a.id;
  const target = 'work/items/' + b.id;
  await f.api(target + '/automation', {
    scene_id: f.scene,
    dependsOn: [a.id],
    handoff: { executor: reviewer, instruction: '核对数据' },
  });
  await f.api('work/items/' + c.id + '/automation', {
    scene_id: f.scene,
    wakeup: { kind: 'task_done', itemId: b.id, executor: 'internal', instruction: '发布报告' },
  });
  await f.run(a);
  await f.finish('A=20');
  await f.accept(a);
  await f.run(b);
  expect(f.tasks.at(-1)?.brief).toContain('A=20');
  if (mode === 'resumed') {
    const original = f.tasks.at(-1)!;
    await f.deny();
    const [blocker] = await f.api('work/blockers');
    await f.api('work/blockers', { id: blocker.id, action: 'retry', note: '继续核对原始数据' });
    expect(f.tasks.at(-1)?.parentTaskId).toBe(original.id);
  }
  const change = async () => {
    await f.api(source, { stage: 'todo' }, 'PATCH');
    await f.run(a);
    await f.finish('A=99');
    await f.accept(a);
  };
  const running = f.tasks.at(-1)!;
  if (mode === 'during-work') await change();
  await f.finish('B=20', running);
  const review = f.tasks.at(-1)!;
  const worker = workLatestDelivery(await f.get(b))!;
  const claim = { resultId: worker.resultId, expectedVersion: 1 };
  const confirmation = async () =>
    workInputConfirmation(await f.get(b), worker.taskId, [await f.get(a)]);
  const accept = (
    acceptChangedInputs: unknown,
    headers: Record<string, string> = {},
    desktop = false,
  ) =>
    f.network.handle(
      new Request('beings://desktop/api/' + target + '/acceptance', {
        method: 'POST',
        headers: {
          'X-Being-Endpoint': 'fixture',
          ...headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ...claim, acceptChangedInputs }),
      }),
      desktop ? 'desktop' : undefined,
    );
  return { f, a, b, c, source, target, change, review, worker, claim, confirmation, accept };
}

it.each(['reopened', 'replaced', 'replanned', 'resumed', 'during-work', 'unchanged'])(
  'requires explicit acceptance after a late review and checks the original inputs (%s)',
  async (mode) => {
    const { f, a, b, c, source, target, change, review, worker, claim, confirmation } = await chain(
      'internal',
      mode === 'resumed' || mode === 'during-work' ? mode : undefined,
    );
    if (mode === 'reopened') await f.api(source, { stage: 'review' }, 'PATCH');
    if (mode === 'replaced' || mode === 'resumed') await change();
    if (mode === 'replanned') {
      const original = workAcceptedDelivery(await f.get(a))!;
      await f.api(source, { description: '变更数据口径' }, 'PATCH');
      await f.api(source + '/acceptance', {
        resultId: original.resultId,
        expectedVersion: 2,
        deliveryPlanVersion: 1,
      });
    }
    f.reopen();
    await f.finish('WORK_REVIEW_PASS ' + worker.resultId, review);
    await f.reopen().collectResults();
    const saved = await f.get(b);
    expect(saved.executions).toHaveLength(mode === 'resumed' ? 3 : 2);
    expect(workLatestDelivery(saved)).toEqual(worker);
    expect(saved.executions?.at(-1)?.taskId).toBe(review.id);
    if (mode === 'unchanged') {
      expect(await confirmation()).toBeUndefined();
      expect(saved.stage).toBe('review');
      expect(workAcceptedDelivery(saved)).toBeUndefined();
      expect((await f.get(c)).runIds).toHaveLength(0);
      await f.accept(b);
      await f.network.collectResults();
      expect(workAcceptedDelivery(await f.get(b))).toEqual(worker);
      expect((await f.get(c)).runIds).toHaveLength(1);
      expect(f.tasks.at(-1)?.brief).toContain('B=20');
      return;
    }
    expect(saved.stage).toBe('review');
    expect(workAcceptedDelivery(saved)).toBeUndefined();
    expect(await f.api(target + '?view=summary')).toMatchObject({
      inputs: { changed: 1 },
      attention: { kind: 'review_delivery' },
    });
    expect((await f.request(target + '/acceptance', claim)).status).toBe(409);
    expect((await f.request(target, { stage: 'done' }, 'PATCH')).status).toBe(409);
    expect(await f.get(c)).toMatchObject({ runIds: [], wakeup: { status: 'armed' } });
    if (mode === 'reopened') {
      await f.api(target, { stage: 'todo' }, 'PATCH');
      const start = await f.request(target + '/runs', {
        scene_id: f.scene,
        executor: 'internal',
        request_id: 'rework',
      });
      expect(start.status).toBe(409);
    }
  },
);

it('returns a claimed Being review to attention and binds the desktop decision to that snapshot', async () => {
  const { f, b, c, source, target, claim, change, confirmation, accept } = await chain('being');
  await f.api(target + '/review-start', claim);
  await f.api(source, { stage: 'review' }, 'PATCH');
  const before = await confirmation();
  expect(before).toBeTruthy();
  expect(await f.api(target + '?view=summary')).toMatchObject({
    attention: { kind: 'review_delivery', id: claim.resultId },
  });
  expect(await f.api('work/attention')).toContainEqual(expect.objectContaining({ id: b.id }));
  expect((await f.request(target + '/review-start', claim)).status).toBe(409);
  expect((await f.request(target + '/acceptance', claim)).status).toBe(409);
  const body = { ...claim, acceptChangedInputs: before };
  const shell = { Origin: 'beings://desktop' };
  expect((await f.request(target + '/acceptance', body)).status).toBe(403);
  expect((await accept(before, { ...shell, 'X-Work-Scene': '' }, true)).status).toBe(403);
  expect((await accept(before)).status).toBe(403);
  expect((await accept(true, shell)).status).toBe(400);
  await change();
  expect((await accept(before, shell)).status).toBe(409);
  const fresh = await confirmation();
  expect(fresh).not.toEqual(before);
  expect((await f.get(c)).runIds).toHaveLength(0);
  const responses = await Promise.all([accept(fresh, shell), accept(fresh, undefined, true)]);
  expect(responses.map((row) => row.status)).toEqual([200, 200]);
  await f.reopen().collectResults();
  await f.network.collectResults();
  const saved = await f.get(b);
  expect(workAcceptedDelivery(saved)?.resultId).toBe(claim.resultId);
  expect(saved.stageHistory?.filter((row) => row.to === 'done')).toHaveLength(1);
  expect(saved.stageHistory?.at(-1)).toMatchObject({ to: 'done', usedEarlierInputs: true });
  expect((await f.get(c)).runIds).toHaveLength(1);
});

it('takes a fresh input snapshot for a separate rework run', async () => {
  const { f, b, c, target, change, review, worker } = await chain('internal');
  await change();
  await f.finish('WORK_REVIEW_PASS ' + worker.resultId, review);
  await f.api(target, { stage: 'todo' }, 'PATCH');
  await f.run(b);
  expect(f.tasks.at(-1)?.brief).toContain('A=99');
  await f.finish('B=99');
  expect((await f.api(target + '?view=summary')).inputs).toEqual({ count: 1, changed: 0 });
  const next = workLatestDelivery(await f.get(b))!;
  expect(next.deliveryVersion).toBe(2);
  await f.finish('WORK_REVIEW_PASS ' + next.resultId);
  expect((await f.get(c)).runIds).toHaveLength(0);
  await f.accept(b);
  await f.network.collectResults();
  expect((await f.get(c)).runIds).toHaveLength(1);
  expect(f.tasks.at(-1)?.brief).toContain('B=99');
});
