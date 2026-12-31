import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function runRequestSize({ app, page, tasks, details, received, output, fixturePng }) {
  const writes = () => received.filter(row => row.method === 'POST' && row.path.startsWith('/api/subagent/tasks'));
  const composer = page.locator('#work-message');
  const form = page.locator('form').filter({ has: composer });
  const send = form.getByRole('button', { name: '发送', exact: true });
  const dialog = page.getByRole('dialog').filter({ has: page.locator('#work-blocker-title') });
  const capture = async name => {
    console.log(name, (await dialog.innerText()).replaceAll('\n', ' | '));
    await dialog.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
  };
  const submit = async text => {
    await composer.fill(text);
    const reply = page.waitForResponse(r => r.request().method() === 'POST' && r.url() === 'beings://desktop/api/subagent/tasks');
    await send.click();
    return reply;
  };
  const start = () => page.evaluate(() => window.workApp.work.startNew('', 'internal'));
  await start();
  assert.equal((await submit('打包项目')).status(), 200);
  await page.waitForFunction(() => !window.workApp.work.sending);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].brief, '打包项目');
  console.log('short', Buffer.byteLength(writes()[0].body), tasks.length);

  await start();
  // Under the image limit in bytes, over the fixture limit only after JSON/base64 encoding.
  const image = Buffer.concat([Buffer.from(fixturePng, 'base64'), Buffer.alloc(1600 * 1024)]);
  await page.getByLabel('选择附件', { exact: true }).setInputFiles({ name: '封面.png', mimeType: 'image/png', buffer: image });
  const response = await submit('打包项目并核对封面');
  assert.equal(response.status(), 413);
  assert.equal(response.headers()['content-type'], 'text/plain');
  assert.equal(await response.text(), 'Request body exceeds 2 MiB');
  const bytes = Buffer.byteLength(writes()[1].body);
  assert.ok(bytes > 2 * 1024 * 1024 && image.length < 2 * 1024 * 1024);
  await capture('submit-413');
  const remove = page.getByRole('button', { name: '移除 封面.png' });
  assert.equal(await composer.innerText(), '打包项目并核对封面');
  assert.ok(await remove.isVisible());
  assert.equal(await page.getByRole('status', { name: '实际运行状态' }).count(), 0);
  assert.equal(await page.evaluate(() => !!window.workApp.work.runs.pendingTask || window.workApp.work.sending), false);
  assert.equal(tasks.length, 1);
  assert.equal(writes().length, 2);
  console.log('rejected', bytes, await composer.innerText(), await remove.getAttribute('aria-label'), tasks.length);
  assert.match(await dialog.innerText(), /提交未受理[\s\S]*HTTP 413[\s\S]*2 MiB[\s\S]*缩短说明、减少附件/);
  assert.doesNotMatch(await dialog.innerText(), /尚未收到|重试|封面.png/);
  await dialog.getByRole('button', { name: '返回修改' }).click();
  await form.screenshot({ path: path.join(output, 'retained-input.png'), animations: 'disabled' });
  await remove.click();
  assert.equal((await submit('只打包源码')).status(), 200);
  await page.waitForFunction(() => !window.workApp.work.sending);
  assert.equal(tasks.length, 2);
  assert.equal(writes().length, 3);
  const adjusted = JSON.parse(writes()[2].body);
  assert.equal(adjusted.brief, '只打包源码');
  assert.equal(adjusted.attachments, undefined);
  console.log('adjusted', Buffer.byteLength(writes()[2].body), adjusted.brief, tasks.length);

  await start();
  assert.equal((await submit('断网对照')).status(), 502);
  await capture('offline');
  assert.doesNotMatch(await dialog.innerText(), /413|过大|超限/);
  assert.equal(await composer.innerText(), '断网对照');
  assert.equal(tasks.length, 2);
  await dialog.getByRole('button', { name: '忽略' }).click();

  for (const [index, error] of [
    '413 {"error":{"object":"manual.md","limit_bytes":3145728}}',
    'HTTP 413 <html>Request Entity Too Large</html>',
  ].entries()) {
    await start();
    assert.equal((await submit('读取场馆导览文档')).status(), 200);
    await page.waitForFunction(() => !window.workApp.work.sending);
    const task = tasks.at(-1);
    const file = path.join(task.workdir, 'draft.md');
    const manual = '# 第一章\n[场馆视频](tour.mp4)\n# 第二章';
    await writeFile(file, '中间结果');
    await writeFile(path.join(task.workdir, 'manual.md'), manual);
    const info = page.locator('details').filter({ has: page.getByText('会话信息', { exact: true }) });
    await info.locator('summary').click();
    await info.getByText(task.workdir, { exact: true }).waitFor();
    await info.locator('summary').click();
    const [failure] = await app.evaluate((_electron, { task, error }) => globalThis.fixtureSceneTasks({ tasks: [{
      task_id: task.id, scene_id: task.sceneId, status: 'failed', created_ms: task.createdAt, ended_ms: Date.now(), error,
    }] }, new Set([task.sceneId])), { task, error });
    details[task.id].steps.push(
      { kind: 'tool', at: Date.now(), name: 'portal_file_read', callId: 'read', input: '{"path":"manual.md"}' },
      { kind: 'tool-result', at: Date.now(), name: 'portal_file_read', callId: 'read', output: manual },
    );
    Object.assign(task, failure);
    if (index) await page.setViewportSize({ width: 480, height: 720 });
    await capture(index ? 'read-unknown' : 'read-known');
    assert.equal(await page.getByRole('button', { name: '重试这次运行' }).count(), 0);
    assert.equal(await readFile(file, 'utf8'), '中间结果');
    const before = writes().length;
    const scope = '只读第一章';
    const message = await dialog.innerText();
    assert.match(message, /读取文件后的模型请求[\s\S]*HTTP 413[\s\S]*页码或章节[\s\S]*工作目录/);
    if (index) assert.doesNotMatch(message, /manual.md|视频|MiB|html/);
    else assert.match(message, /manual.md.*3 MiB/);
    const proceed = dialog.getByRole('button', { name: '缩小范围后继续' });
    assert.ok(await proceed.isDisabled());
    await dialog.locator('textarea').fill(scope);
    if (!index) await dialog.screenshot({ path: path.join(output, 'adjusted-read.png'), animations: 'disabled' });
    await proceed.click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(writes().length, before + 1);
    assert.equal(writes().at(-1).path, '/api/subagent/tasks/' + task.id + '/messages');
    assert.equal(JSON.parse(writes().at(-1).body).message, scope);
    assert.equal(tasks.length, 4 + index * 2);
    assert.equal(await readFile(path.join(task.workdir, 'manual.md'), 'utf8'), manual);
    assert.equal(tasks.at(-1).workdir, task.workdir);
    assert.equal(await readFile(file, 'utf8'), '中间结果');
    console.log(task.id, scope, tasks.length, await readFile(file, 'utf8'));
  }

  for (const kind of ['wakeup', 'handoff']) {
    const beforeRule = writes().length;
    const id = await page.evaluate(async kind => {
      const work = window.workApp.work;
      const { id } = await work.workRequest('items', 'POST', {
        title: kind === 'wakeup' ? '自动启动' : '自动复核',
        executor: 'internal',
        stage: kind === 'wakeup' ? 'todo' : 'review',
      });
      await work.workRequest('items/' + id + '/automation', 'POST', {
        scene_id: 'scene-main',
        [kind]: {
          executor: 'internal',
          instruction: 'fixture-oversized-rule',
          ...(kind === 'wakeup' && { kind: 'ready' }),
        },
      });
      return id;
    }, kind);
    await capture(kind + '-413');
    assert.match(await dialog.innerText(), /提交未受理[\s\S]*HTTP 413/);
    assert.doesNotMatch(await dialog.innerText(), /重试/);
    await dialog.getByRole('button', { name: '返回修改' }).click();
    const rule = page.locator('[data-work-rule="' + kind + '"]');
    await rule.locator('textarea:focus').waitFor({ timeout: 5000 });
    assert.equal(await rule.locator('textarea').inputValue(), 'fixture-oversized-rule');
    assert.equal(writes().length, beforeRule + 1);
    await rule.locator('textarea').fill('只核对首页');
    await rule.locator('button[value="enable"]').click();
    await page.waitForFunction(({ id, kind }) =>
      window.workApp.work.snapshot.items.find(item => item.id === id)?.[kind]?.status === 'started',
    { id, kind });
    assert.equal(writes().length, beforeRule + 2);
    assert.match(JSON.parse(writes().at(-1).body).brief, /只核对首页/);
  }
}
