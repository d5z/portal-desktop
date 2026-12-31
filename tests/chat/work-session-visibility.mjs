import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

export async function checkSessionVisibility(application, page, restart) {
  const output = path.resolve('test-results/work-session-visibility');
  await mkdir(output, { recursive: true });
  const sceneId = await page.evaluate(() => window.fixtureApp.snapshot.chatScene.scene_id);
  const at = Date.parse('2026-01-01T00:01:00Z');
  const a = { id: 'sub_old', sceneId, brief: 'A 核对材料', createdAt: at, status: 'failed', endedAt: at + 1, callback: 'sent', error: '材料不全' };
  const b = { id: 'sub_new', sceneId, brief: 'B 生成图表', createdAt: at + 2, status: 'running' };
  const other = { id: 'sub_other', sceneId: 'feishu-shared', brief: '另一对话的执行', createdAt: at + 3, status: 'running' };
  const publish = tasks => application.evaluate((_, rows) => globalThis.fixture.publishTasks(rows), tasks);
  const dock = () => page.locator('#chat-frame').getByRole('complementary', { name: '正在跟进的任务' });
  const panel = () => dock().getByRole('dialog', { name: '任务进度详情' });
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const progress = (id, status = 200) => page.waitForResponse(r => r.url().endsWith('/api/work/progress') &&
    r.request().headers()['x-work-scene'] === id && r.status() === status);
  const inspect = async (name, title) => {
    if (!await panel().isVisible()) await dock().getByRole('button', { name: /^任务进度，/ }).click();
    await panel().getByRole('button', { name: title, exact: true }).waitFor();
    const rows = await panel().locator('article').evaluateAll(entries => entries.map(el => ({
      title: el.querySelector('button').title, phase: el.dataset.phase,
    })));
    const pending = rows.filter(row => row.phase === 'attention').map(row => row.title);
    const heading = await panel().locator('section[aria-label="需要你处理"] h3').allTextContents();
    assert.deepEqual(heading, pending.length ? ['等你处理 · ' + pending.length] : []);
    console.log(name, JSON.stringify({ heading, rows }));
    await panel().screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
    return pending;
  };
  const hideGroup = async () => {
    await panel().locator('summary[aria-label="更多操作"]').click();
    await panel().getByRole('button', { name: '隐藏本次进度' }).click();
    await dock().waitFor({ state: 'hidden' });
  };
  const visibility = async projectVisible => {
    const refreshed = progress(sceneId);
    const receipt = await application.evaluate(async (_, { task_id, projectVisible, sceneId }) =>
      JSON.parse(await globalThis.fixture.work.context('session-visibility ' + JSON.stringify({ task_id, projectVisible }), undefined, sceneId)),
      { task_id: a.id, sceneId, projectVisible });
    assert.deepEqual(receipt, { id: a.id, projectVisible });
    const data = await (await refreshed).json();
    console.log('session-visibility', receipt, 'GET /api/work/progress', JSON.stringify(data));
    await frames();
  };
  const project = async expected => {
    const snapshot = await page.evaluate(() => window.fixtureApp.work.request('', undefined, 'tasks'));
    const listed = await application.evaluate((_, snapshot) => globalThis.fixture.projectIds(snapshot), snapshot);
    console.log('GET /api/subagent/tasks', JSON.stringify({ hiddenProjectSessionIds: snapshot.hiddenProjectSessionIds,
      history: snapshot.tasks.map(row => row.id), project: listed }));
    assert.deepEqual(listed, expected);
    assert(snapshot.tasks.some(row => row.id === a.id && row.status === 'failed'));
  };
  const select = async id => {
    const refreshed = progress(id);
    await page.evaluate(id => window.fixtureApp.changeChatSession('select', id), id);
    await refreshed;
    await frames();
  };

  await publish([a]);
  assert.deepEqual(await inspect('01-initial', a.brief), [a.brief]);
  await visibility(false);
  await project([]);
  const removed = await dock().isHidden();
  // On affected builds the old panel remains open; exercise the reported workaround too.
  if (!removed) await hideGroup();
  console.log('Removed A, dock disappeared without hiding the group:', removed);
  await publish([a, b]);
  await project([b.id]);
  const running = await inspect('02-running', b.brief);
  assert.equal(await panel().locator('[data-phase="running"]').count(), 1);
  const failed = { ...b, status: 'failed', endedAt: at + 4, callback: 'sent', error: '无法写入图表' };
  await publish([a, failed]);
  await panel().getByText(failed.error).waitFor();
  const failure = await inspect('03-failed', b.brief);
  await publish([a, failed, other]);
  await select(other.sceneId);
  assert.deepEqual(await inspect('04-other', other.brief), []);
  await select(sceneId);
  const returned = await inspect('05-return', b.brief);
  ({ application, page } = await restart());
  const history = page.locator('#messages .run-subagent-activity');
  await history.waitFor({ state: 'attached' });
  assert.match(await history.textContent(), /2 项失败/);
  const beforeProgress = await dock().locator('[data-phase="attention"] button[title]').evaluateAll(rows => rows.map(row => row.title));
  console.log('Restarted transcript:', await history.textContent(), 'attention before Work:', beforeProgress);
  const outage = progress(sceneId, 503);
  await application.evaluate(() => globalThis.fixture.releaseProgress());
  console.log('Cold Work GET', (await outage).status());
  await frames();
  assert.equal(await dock().count(), 0);
  assert.match(await history.textContent(), /2 项失败/);
  const refreshed = progress(sceneId);
  await application.evaluate(() => { globalThis.fixture.progressRestored = true; });
  console.log('Recovered Work GET without interaction', (await refreshed).status());
  await project([other.id, b.id]);
  const restarted = await inspect('06-restart', b.brief);
  const fresh = { ...failed, id: 'sub_fresh', brief: '恢复后的失败', createdAt: at + 5, endedAt: at + 6 };
  await publish([a, failed, other, fresh]);
  assert.deepEqual(await inspect('06-fresh', fresh.brief), [fresh.brief, b.brief]);
  await publish([a, failed, other]);
  await panel().getByRole('button', { name: fresh.brief, exact: true }).waitFor({ state: 'hidden' });
  await visibility(true);
  assert.deepEqual(await inspect('07-restored', a.brief), [b.brief, a.brief]);
  await hideGroup();
  await publish([a, failed, other, { ...other, id: 'sub_other_new', createdAt: at + 5 }]);
  await frames();
  assert.equal(await dock().count(), 0);
  const c = { ...b, id: 'sub_third', brief: 'C 发送通知', createdAt: at + 5 };
  await publish([a, failed, other, c]);
  assert.deepEqual(await inspect('08-only-dismissed', c.brief), [b.brief, a.brief]);
  assert.deepEqual({ removed, running, failure, returned, beforeProgress, restarted }, {
    removed: true, running: [], failure: [b.brief], returned: [b.brief], beforeProgress: [], restarted: [b.brief],
  });
  console.log('PASS independent alerts, project visibility, group dismissal, scene switch and process restart');
}
