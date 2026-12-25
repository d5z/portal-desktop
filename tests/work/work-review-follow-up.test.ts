import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkItems } from '../../desktop/main/work/items';
import * as portal from '../../desktop/main/work/portal';
import { workLatestDelivery } from '../../desktop/shared/work/domain';
import { createDeliveryFixture } from './delivery-fixture';

afterEach(() => {
  vi.restoreAllMocks();
});

async function claimedReview() {
  const f = await createDeliveryFixture();
  const item = await f.make('核对验收结果');
  const base = 'work/items/' + item.id;
  await f.api(base + '/automation', {
    scene_id: f.scene,
    handoff: { executor: 'being', instruction: '核对文件' },
  });
  await f.run(item);
  await f.finish('已完成交付');
  const delivery = workLatestDelivery(await f.get(item))!;
  const claim = { resultId: delivery.resultId, expectedVersion: 1 };
  const { startedAt } = await f.api(base + '/review-start', claim);
  const dueAt = startedAt + 15 * 60_000;
  const clock = vi.spyOn(Date, 'now').mockReturnValue(dueAt - 1);
  const summary = () => f.api(base + '?view=summary');
  return { f, item, base, delivery, claim, startedAt, dueAt, clock, summary };
}

it('restores a due Being review to attention once, even during unrelated chat and after restart', async () => {
  const { f, item, base, delivery, claim, startedAt, dueAt, clock, summary } =
    await claimedReview();
  const check = vi
    .spyOn(portal, 'portalRequest')
    .mockResolvedValue(Response.json({ delivered: true }));
  await f.reopen().collectResults();
  expect(await summary()).toMatchObject({
    being_review: { status: 'started', started_at: startedAt, follow_up_at: dueAt },
    attention: null,
  });
  expect(check).not.toHaveBeenCalled();
  expect(await f.api(base + '/review-start', claim)).toMatchObject({ startedAt });
  clock.mockReturnValue(dueAt);
  f.network.chatSending = () => true;
  await Promise.all([f.network.collectResults(), f.network.collectResults()]);
  expect(check).toHaveBeenCalledTimes(1);
  const [, , route, payload] = check.mock.calls[0];
  expect(route).toBe('/api/work/checks');
  expect(payload).toEqual({
    item_id: item.id,
    event_id: expect.stringMatching(new RegExp('^' + item.id + ':check:[a-f0-9]{64}$')),
    kind: 'review',
    scene_id: f.scene,
    task_id: delivery.taskId,
    result_id: delivery.resultId,
    plan_version: 1,
  });
  expect(f.callbacks).toHaveLength(1);
  clock.mockReturnValue(dueAt + 7 * 86400_000);
  await f.reopen().collectResults();
  expect(await summary()).toMatchObject({
    being_review: { status: 'due', started_at: startedAt, reminder_delivered_at: dueAt },
    attention: { kind: 'review_delivery', id: delivery.resultId },
  });
  expect(await f.api('work/attention')).toContainEqual(expect.objectContaining({ id: item.id }));
  expect(await f.api(base + '/review-start', claim)).toMatchObject({ startedAt });
  await f.network.collectResults();
  expect(check).toHaveBeenCalledTimes(1);
  await f.accept(item);
  await f.reopen().collectResults();
  expect(await f.api('work/attention')).toEqual([]);
  expect(await summary()).not.toHaveProperty('being_review');
});

it('keeps the decision visible with an old Portal and retries the same event after a lost receipt', async () => {
  const { f, item, dueAt, clock, summary } = await claimedReview();
  clock.mockReturnValue(dueAt);
  await f.network.collectResults();
  expect(await summary()).toMatchObject({
    being_review: { status: 'due' },
    attention: { kind: 'review_delivery' },
  });
  expect((await f.get(item)).handoff?.callback?.followUp?.receipt).toMatchObject({
    delivered: false,
    retryAt: dueAt + 30_000,
  });
  const check = vi
    .spyOn(portal, 'portalRequest')
    .mockRejectedValueOnce(new Error('lost'))
    .mockResolvedValue(Response.json({ delivered: true }));
  await f.reopen().collectResults();
  expect(check).not.toHaveBeenCalled();
  clock.mockReturnValue(dueAt + 30_000);
  await f.network.collectResults();
  clock.mockReturnValue(dueAt + 60_000);
  await f.reopen().collectResults();
  clock.mockReturnValue(dueAt + 90_000);
  await f.network.collectResults();
  expect(check).toHaveBeenCalledTimes(2);
  expect(check.mock.calls[0][3]).toEqual(check.mock.calls[1][3]);
  expect(await summary()).toMatchObject({
    being_review: { reminder_delivered_at: dueAt + 60_000 },
  });
});

it.each(['accepted', 'cancelled', 'replaced', 'edited'])(
  'closes a pending review check when the task is %s',
  async (mode) => {
    const { f, item, base, delivery, dueAt, clock, summary } = await claimedReview();
    if (mode === 'accepted') await f.accept(item);
    if (mode === 'cancelled') await f.api(base, { stage: 'cancelled' }, 'PATCH');
    if (mode === 'edited') await f.api(base, { description: '更改验收要求' }, 'PATCH');
    if (mode === 'replaced') {
      const extra = path.join(f.project, 'extra.txt');
      await writeFile(extra, '补充');
      await f.api(base + '/artifacts', { value: extra, result_id: delivery.resultId });
    }
    const check = vi.spyOn(portal, 'portalRequest');
    clock.mockReturnValue(dueAt);
    await f.reopen().collectResults();
    expect(check).not.toHaveBeenCalled();
    expect(await summary()).not.toHaveProperty('being_review');
    expect(f.callbacks).toHaveLength(1);
  },
);

it('does not transfer a late check acknowledgement to a task cancelled during publication', async () => {
  const { f, item, base, dueAt, clock } = await claimedReview();
  const check = vi.spyOn(portal, 'portalRequest').mockImplementationOnce(async () => {
    await f.api(base, { stage: 'cancelled' }, 'PATCH');
    return Response.json({ delivered: true });
  });
  clock.mockReturnValue(dueAt);
  await f.network.collectResults();
  const saved = await f.get(item);
  expect(saved.stage).toBe('cancelled');
  expect(saved.handoff?.callback?.followUp).toMatchObject({ closedAt: dueAt });
  expect(saved.handoff?.callback?.followUp?.receipt).toBeUndefined();
  await f.reopen().collectResults();
  expect(check).toHaveBeenCalledTimes(1);
});

it('restores old claims from startedAt and never redirects a missing scene', async () => {
  const { f, item, dueAt, clock, summary } = await claimedReview();
  const ledger = new WorkItems(path.join(f.root, 'work-projects', 'items'));
  await ledger.update('fixture', ({ items }) => {
    delete items.find((row) => row.id === item.id)!.handoff!.callback!.followUp;
  });
  const check = vi
    .spyOn(portal, 'portalRequest')
    .mockResolvedValue(Response.json({ delivered: true }));
  f.reopen().sceneIds = () => ['other'];
  clock.mockReturnValue(dueAt);
  await f.network.collectResults();
  expect(check).not.toHaveBeenCalled();
  expect(await summary()).toMatchObject({ being_review: { status: 'due', follow_up_at: dueAt } });
  await f.reopen().collectResults();
  expect(check).toHaveBeenCalledTimes(1);
  expect(check.mock.calls[0][3]).toMatchObject({ scene_id: f.scene });
});

it('honors an explicit future check on the same task', async () => {
  const { f, base, dueAt, clock, summary } = await claimedReview();
  const at = dueAt + 60_000;
  await f.api(base + '/automation', {
    scene_id: f.scene,
    wakeup: { kind: 'at', at, executor: 'internal', instruction: '复查验收结论' },
  });
  const check = vi
    .spyOn(portal, 'portalRequest')
    .mockResolvedValue(Response.json({ delivered: true }));
  clock.mockReturnValue(dueAt);
  await f.reopen().collectResults();
  expect(check).not.toHaveBeenCalled();
  expect(await summary()).toMatchObject({
    being_review: { status: 'started', follow_up_at: at },
    attention: null,
  });
  clock.mockReturnValue(at);
  await f.network.collectResults();
  expect(check).toHaveBeenCalledTimes(1);
  expect(await summary()).toMatchObject({
    being_review: { status: 'due', reminder_delivered_at: at },
    attention: { kind: 'review_delivery' },
  });
});
