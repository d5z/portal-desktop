import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

export async function runSessionRuns({ app, page, callWork, tasks, details, received, sessionRunFixture, baseline }) {
  const folder = path.resolve('test-results/session-runs');
  await mkdir(folder, { recursive: true });
  await page.setViewportSize({ width: 1440, height: 860 });
  const now = Date.now();
  const extra = { id: 'sub_second_run', sceneId: 'scene-main', status: 'running', brief: '整理社区志愿者的联系清单', createdAt: now, workdir: tasks[0].workdir };
  tasks.push(extra);
  details[extra.id] = { taskId: extra.id, steps: [
    { kind: 'started', at: now, input: extra.brief }, { kind: 'tool', callId: 'list', name: '读取清单', at: now },
  ] };
  const view = page.getByRole('region', { name: '工作对话', exact: true });
  const mainChat = page.locator('#toggle-split-chat');
  await mainChat.click();
  const more = page.getByRole('button', { name: '更多事项操作', exact: true });
  await more.click();
  await page.getByRole('dialog', { name: '更多事项操作' }).getByRole('button', { name: '执行记录', exact: true }).click();
  await view.getByRole('button', { name: /整理社区志愿者的联系清单/ }).waitFor();
  if (!baseline) {
    const tools = page.getByRole('group', { name: '当前页面工具栏', exact: true }).getByRole('group', { name: '执行记录工具栏', exact: true });
    assert.equal(await tools.getByRole('button', { name: '搜索会话', exact: true }).count(), 0);
  }
  const capture = name => page.screenshot({ path: path.join(folder, name + '.png'), animations: 'disabled' });
  await capture(baseline ? 'before-list' : 'after-list');
  const deviceNotices = process.argv.includes('--device-notices');
  if (deviceNotices) {
    // The task may start before its transcript is opened.
    await page.evaluate(({ id, sceneId }) => {
      window.notifyDevice({ kind: 'task', id, scene: sceneId, disabled: ['inputControl'] });
      window.notifyDevice({ kind: 'task', id, scene: 'other', disabled: ['camera'] });
    }, extra);
  }
  await view.getByRole('button', { name: /整理社区志愿者的联系清单/ }).click();
  const composer = view.locator('#work-message');
  await composer.waitFor();
  if (deviceNotices) {
    const notice = view.locator('[data-device-notice=task]');
    await notice.getByText(/鼠标与键盘控制/).waitFor();
    assert.equal(await notice.evaluate(el => el.previousElementSibling.textContent), extra.brief);
    assert.equal(await page.locator('[data-device-notice]').count(), 1);
    await notice.getByRole('button', { name: '前往权限设置' }).waitFor();
    await notice.getByRole('button', { name: '关闭', exact: true }).click();
    assert.equal(await notice.count(), 0);
    console.log('PASS Subagent notice under the matching task only');
    return;
  }
  if (baseline) {
    await capture('before-session');
    assert(await view.getByRole('button', { name: '停止工作', exact: true }).isVisible());
    assert.equal(received.filter(row => row.method === 'POST' && row.url?.includes('/steer')).length, 0);
    console.log('BASELINE 实际 Electron，独立会话列表及详情');
    return;
  }
  const writes = () => received.filter(row => row.method === 'POST' && row.path.startsWith('/api/subagent/tasks'));
  const status = view.getByRole('status', { name: '实际运行状态', exact: true });
  const aRow = view.getByRole('button', { name: /整理社区志愿者的联系清单/ });
  const bRow = view.getByRole('button', { name: /核对桌面客户端的导出文件/ });
  const back = page.getByRole('button', { name: '返回上一页', exact: true });
  const refresh = page.getByRole('button', { name: '刷新会话状态', exact: true });
  const sidebar = page.getByRole('complementary', { name: '事项导航', exact: true });
  const search = sidebar.getByRole('searchbox', { name: '搜索事项' });
  const searchSessions = sidebar.getByRole('region', { name: '匹配执行会话' });
  const refreshStatus = async text => {
    await refresh.click();
    await status.getByText(text, { exact: true }).waitFor();
  };
  await status.getByText('执行中', { exact: true }).waitFor();
  await view.getByText('独立会话', { exact: true }).waitFor();
  await view.getByText('发送给 内置 Subagent', { exact: true }).waitFor();
  await capture('after-session');

  await back.click();
  if (!await sidebar.isVisible()) await page.getByRole('button', { name: '展开事项侧栏', exact: true }).click();
  await sidebar.getByRole('button', { name: '搜索', exact: true }).click();
  await search.fill('志愿者');
  await searchSessions.getByRole('button', { name: '整理社区志愿者的联系清单', exact: true }).click();
  await composer.fill('A 先按服务时段整理。');
  const chatDraft = page.locator('#chat-frame').locator('#input');
  await mainChat.click();
  await chatDraft.fill('这是主对话中的独立草稿');
  assert.equal(await composer.innerText(), 'A 先按服务时段整理。');
  await capture('shared-chat-drafts');
  await mainChat.click();
  await back.click();
  if (!await sidebar.isVisible()) await page.getByRole('button', { name: '展开事项侧栏', exact: true }).click();
  assert.equal(await search.inputValue(), '志愿者');
  assert.equal(await searchSessions.getByRole('button', { name: /核对桌面客户端的导出文件/ }).count(), 0);
  await search.fill('');
  await bRow.click();
  await composer.fill('B 请保留原格式。');
  await back.click();
  await aRow.click();
  assert.equal(await composer.innerText(), 'A 先按服务时段整理。');
  assert.equal(writes().length, 0);
  const detail = view.locator('details').filter({ has: page.getByText('会话信息', { exact: true }) });
  await detail.locator('summary').click();
  const runs = detail.getByRole('list', { name: '运行历史' });
  await runs.getByRole('button', { name: /第 1 轮/ }).click();
  await view.locator('[data-turn-id="' + extra.id + '"]:focus').waitFor();
  await detail.locator('summary').click();
  await view.getByRole('button', { name: '返回最近轮次' }).click();
  await view.getByRole('button', { name: '追加指令', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#work-message')?.innerText.trim() === '');
  assert.deepEqual(writes().map(row => [row.path, JSON.parse(row.body)]), [
    ['/api/subagent/tasks/' + extra.id + '/steer', { message: 'A 先按服务时段整理。' }],
  ]);
  assert.equal(tasks.find(row => row.id === 'sub_active').status, 'running');
  console.log('PASS 查看、换页与草稿恢复不写入；发送只追加到指定原生运行');

  const stop = view.getByRole('button', { name: '停止本轮运行', exact: true });
  await stop.click();
  const confirmation = page.getByRole('dialog', { name: '停止本轮运行？' });
  await confirmation.getByText(new RegExp('当前执行轮次 ' + extra.id)).waitFor();
  await capture('stop-confirmation');
  await confirmation.getByRole('button', { name: '继续运行', exact: true }).click();
  assert.equal(writes().length, 1);
  sessionRunFixture.rejectStop = true;
  await stop.click();
  const rejected = page.waitForResponse(response => response.url() === 'beings://desktop/api/subagent/tasks/' + extra.id + '/cancel'
    && response.request().method() === 'POST');
  await confirmation.getByRole('button', { name: '确认停止', exact: true }).click();
  const response = await rejected;
  assert.equal(response.status(), 409);
  assert.match(response.headers()['content-type'], /text\/plain/);
  assert.equal(await response.text(), '本轮暂时无法停止');
  await view.getByText('等待停止回执', { exact: true }).waitFor({ state: 'hidden' });
  await status.getByText('执行中', { exact: true }).waitFor();
  assert.equal(writes().length, 2);
  sessionRunFixture.rejectStop = false;
  await stop.click();
  await confirmation.getByRole('button', { name: '确认停止', exact: true }).click();
  await view.getByText('等待停止回执', { exact: true }).waitFor();
  await status.getByText('执行中', { exact: true }).waitFor();
  assert(await stop.isDisabled());
  assert.equal(writes().at(-1).path, '/api/subagent/tasks/' + extra.id + '/cancel');
  await capture('stop-awaiting-status');
  Object.assign(extra, { status: 'cancelled', endedAt: Date.now() });
  await refreshStatus('已取消');
  assert.equal(tasks.find(row => row.id === 'sub_active').status, 'running');
  assert.deepEqual(writes().filter(row => row.path.endsWith('/cancel')).map(row => row.path),
    Array(2).fill('/api/subagent/tasks/' + extra.id + '/cancel'));
  console.log('PASS 停止被拒后可手动重试，收到请求回执后继续核对，B 维持执行');

  await back.click();
  await bRow.click();
  assert.equal(await composer.innerText(), 'B 请保留原格式。');
  sessionRunFixture.offline = true;
  await refreshStatus('状态待核对');
  await view.getByText('正在同步运行状态，草稿可继续编辑。').waitFor();
  assert(await view.getByRole('button', { name: '追加指令', exact: true }).isDisabled());
  assert(await stop.isDisabled());
  await page.setViewportSize({ width: 920, height: 720 });
  await capture('offline-narrow');
  sessionRunFixture.offline = false;
  await refreshStatus('执行中');
  assert.equal(await composer.innerText(), 'B 请保留原格式。');
  assert.equal(writes().length, 3);
  await page.setViewportSize({ width: 1440, height: 860 });
  await back.click();
  await view.getByRole('button', { name: /检查模型连接与响应/ }).click();
  await status.getByText('执行失败', { exact: true }).waitFor();
  await view.getByText('模型鉴权失败，请检查配置', { exact: true }).waitFor();
  await capture('failure');
  await back.click();
  const report = tasks.find(row => row.id === 'sub_report');
  details[report.id].steps.at(-1).output += Array.from({ length: 44 }, (_, i) => '\n\n第 ' + i + ' 项资料核查。').join('');
  await view.getByRole('button', { name: /整理本周用户反馈/ }).click();
  const transcript = view.locator('[data-work-scroll="conversation"]');
  await view.getByText('第 43 项资料核查。', { exact: true }).waitFor();
  await transcript.evaluate(el => { el.scrollTop = 320; });
  await page.waitForFunction(() => window.workApp.work.viewScroll.get(window.workApp.work.viewKey + ':conversation')?.top === 320);
  await back.click();
  await bRow.click();
  assert.equal(await composer.innerText(), 'B 请保留原格式。');
  await back.click();
  await view.getByRole('button', { name: /整理本周用户反馈/ }).click();
  assert.equal(await transcript.evaluate(el => el.scrollTop), 320);
  console.log('PASS 连接中断、刷新原记录、失败原因、未发草稿与历史滚动位置');

  await back.click();
  const before = await callWork('goals');
  const projectsBefore = await callWork('projects');
  await page.getByRole('button', { name: '执行记录操作', exact: true }).click();
  await page.getByRole('menu', { name: '执行记录操作', exact: true }).getByRole('menuitem', { name: '新建执行会话', exact: true }).click();
  await page.getByRole('heading', { name: '新建执行会话', exact: true }).waitFor();
  await composer.fill('为读书会整理三条讨论问题');
  const launched = page.waitForResponse(response => response.url().endsWith('/api/subagent/tasks') && response.request().method() === 'POST');
  await view.getByRole('button', { name: '发送', exact: true }).click();
  assert((await launched).ok());
  await view.getByText('发送给 内置 Subagent').waitFor();
  assert.deepEqual(await callWork('goals'), before);
  assert.deepEqual(await callWork('projects'), projectsBefore);
  console.log('PASS 独立会话直接创建，保留独立运行上下文');

  const item = await callWork('create', { title: '整理活动资料', stage: 'todo', executor: 'internal' });
  const first = await callWork('run', { item_id: item.id, request_id: 'session-history-first', instruction: '核对报名记录' });
  const firstTask = tasks.find(row => row.id === first.task_id);
  Object.assign(firstTask, { status: 'done', endedAt: Date.now() });
  details[firstTask.id].steps.push({ kind: 'message', at: firstTask.endedAt, output: '报名记录已核对。' });
  await page.waitForFunction(async id => {
    const response = await fetch('beings://desktop/api/work/items/' + id, { headers: { 'X-Being-Endpoint': 'fixture-being' } });
    return (await response.json()).executions?.length === 1;
  }, item.id);
  const second = await callWork('run', { item_id: item.id, request_id: 'session-history-second', instruction: '补充志愿分工' });
  assert.notEqual(first.task_id, second.task_id);
  await page.evaluate(id => window.workApp.work.select(id), item.id);
  await page.getByRole('button', { name: '任务操作', exact: true }).click();
  await page.getByRole('menu', { name: '任务操作', exact: true }).getByRole('menuitem', { name: '查看任务的执行会话', exact: true }).click();
  await page.getByRole('button', { name: '返回任务详情', exact: true }).waitFor();
  const sessions = view.getByRole('button', { name: /整理活动资料/ });
  assert.equal(await sessions.count(), 2);
  await capture('same-task-two-sessions');
  await sessions.filter({ hasText: '会话 2' }).click();
  await view.locator('[data-turn-id="' + second.task_id + '"]').waitFor();
  await back.click();
  await sessions.filter({ hasText: '会话 1' }).click();
  await view.locator('[data-turn-id="' + first.task_id + '"]').getByText('报名记录已核对。', { exact: true }).waitFor();
  await back.click();
  assert.equal(await sessions.count(), 2);
  console.log('PASS 同一 Task 的两条会话分别打开各自原生历史，返回原筛选');

  await app.evaluate(() => globalThis.seedRunningCodex());
  await page.evaluate(async () => {
    const work = window.workApp.work;
    await work.workRequest('imports', 'PATCH', { add: { projectIds: [], taskIds: ['agent_codex_paired-work'] } });
    await work.refresh({ session: true });
    work.openPanel('sessions', '', true);
  });
  await view.getByRole('button', { name: /校对活动文档格式/ }).click();
  await view.getByText('发送给 Codex', { exact: true }).waitFor();
  await status.getByText('执行中', { exact: true }).waitFor();
  await stop.click();
  await confirmation.getByRole('button', { name: '确认停止', exact: true }).click();
  await status.getByText('已中断', { exact: true }).waitFor();
  assert.deepEqual(await app.evaluate(() => globalThis.fixtureCodexStops), [
    { resource: '/turn/interrupt', input: { threadId: 'paired-work', turnId: 'active-turn-9' } },
  ]);
  assert.equal(tasks.find(row => row.id === 'sub_active').status, 'running');
  await capture('codex-resolved');
  console.log('PASS Codex 入口使用原生 Session 和目标 Turn，旁路的 Subagent 仍在运行');

  await back.click();
  await bRow.click();
  const steer = view.getByRole('button', { name: '追加指令', exact: true });
  const beforeLoss = writes().length;
  const original = 'B 请保留原格式。';
  assert.equal(await composer.innerText(), original);
  sessionRunFixture.loseReceipt = true;
  await steer.click();
  const issue = page.getByRole('dialog').filter({hasText:'请先核对运行记录'});
  await issue.getByRole('button', { name: '忽略', exact: true }).click();
  assert.equal(writes().length, beforeLoss + 1);
  assert.equal(await composer.innerText(), original);
  await composer.press('ControlOrMeta+a');
  await composer.press('Backspace');
  await page.waitForFunction(() => {
    const work = window.workApp.work;
    return !work.drafts[work.selected.id];
  });
  const pending = view.locator('details').filter({hasText:'提交待核实'});
  await pending.locator('summary').click();
  assert.equal(await pending.locator('textarea').inputValue(), original);
  await pending.getByRole('button', { name: '恢复草稿' }).click();
  assert.equal(await composer.innerText(), original);
  await steer.click();
  const retry = page.getByRole('dialog').filter({ hasText:'重试可能重复执行' });
  await retry.getByText(original, {exact:false}).waitFor();
  await retry.getByRole('button', {name:'取消',exact:true}).click();
  assert.equal(writes().length, beforeLoss + 1);
  await steer.click();
  await retry.getByRole('button', {name:'发送',exact:true}).click();
  await page.waitForFunction(() => document.querySelector('#work-message')?.innerText.trim() === '');
  assert.equal(writes().length, beforeLoss + 2);
  assert.equal(writes().at(-1).body, writes().at(-2).body);
  assert.equal(writes().at(-1).path, writes().at(-2).path);
  await pending.locator('summary').click();
  await pending.getByRole('button', { name: '仅移除此本机草稿' }).click();
  await pending.waitFor({state:'detached'});
  assert.equal(writes().length, beforeLoss + 2);
  console.log('PASS Work 追加丢回执后保留草稿，重试前确认，取消和移除本机草稿不写入，重试只提交一次');
}
