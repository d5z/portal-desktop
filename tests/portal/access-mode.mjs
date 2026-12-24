import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { readFile, mkdir, rename, writeFile } from 'node:fs/promises';
import { clickWhenPointerReady } from '../support/desktop.mjs';

export async function verifyAccessMode({
  page,
  workspace,
  directory,
  call,
  chat,
  promptCount,
  app,
  restart,
}) {
  const open = async () => {
    await page.locator('#options-trigger').click();
    await clickWhenPointerReady(page, page.locator('#client-settings-button'));
    await page.getByRole('tab', { name: '权限', exact: true }).click();
    await page.locator('input[name=access-mode][value=standard]').waitFor();
  };
  const risk = () => page.locator('#access-mode-confirm[open]');
  const card = () => page.locator('#tool-approval-dialog[open]');
  const full = () => page.locator('input[name=access-mode][value=full]');
  const current = () => page.evaluate(() => window.beings.accessMode());
  const close = () => page.locator('#close-client-settings').click();
  assert.equal((await current()).full, false);
  if (process.argv.includes('--access-layout')) {
    const restore = page.locator('[data-access=restore]');
    const content = page.locator('.workspace-content');
    const resize = (width) => page.setViewportSize({ width, height: 800 });
    const checkLayout = async (name) => {
      await content.locator(':scope > [data-drawer-motion]').first().waitFor({ state: 'hidden' });
      const stage = await page.locator('.workspace-stage').boundingBox();
      const body = await content.boundingBox();
      const bar = await restore.locator('..').boundingBox();
      console.log(name, { stage, body, bar });
      await page.screenshot({ path: `test-results/access-layout-${name}.png` });
      assert.equal(body.width, stage.width);
      assert.equal(bar.width, stage.width);
      assert.ok(bar.y + bar.height <= body.y && body.height > bar.height);
      assert.equal(await content.evaluate((el) => el.scrollWidth > el.clientWidth), false);
    };
    await resize(1264);
    const standard = await content.boundingBox();
    await open();
    await full().click();
    await risk().locator('[data-access=enable]').click();
    await full().and(page.locator(':checked')).waitFor();
    await close();
    await restore.waitFor();
    await checkLayout('chat');
    await page.locator('#rail-work-trigger').click();
    const split = page.locator('#toggle-split-chat');
    await split.waitFor();
    if ((await split.getAttribute('aria-expanded')) !== 'true') await split.click();
    await page.locator('.workspace-content.split-chat').waitFor();
    await page.getByText(/正在读取(目标|事项)…/).waitFor({ state: 'hidden' });
    await checkLayout('work');
    const chatBox = await page.locator('#chat-view').boundingBox();
    const workBox = await page.locator('#place-panel').boundingBox();
    assert.ok(chatBox.x + chatBox.width <= workBox.x);
    await page.getByRole('button', { name: '关闭事项', exact: true }).click();
    await page.locator('#place-panel').waitFor({ state: 'hidden' });
    await resize(480);
    await checkLayout('narrow');
    await restore.click();
    await restore.waitFor({ state: 'hidden' });
    await resize(1264);
    assert.deepEqual(await content.boundingBox(), standard);
    console.log('PASS full access layout in chat, split Work and narrow chat, standard restored');
    return;
  }
  await open();
  await full().click();
  assert.match(await risk().innerText(), /重启后仍有效/);
  await page.keyboard.press('Escape');
  await risk().waitFor({ state: 'hidden' });
  assert.equal((await current()).full, false);
  await close();
  const folder = path.join(directory, 'outside');
  await mkdir(folder);
  const source = path.join(folder, 'read.txt');
  await writeFile(source, 'only-this');
  const nested = path.join(folder, 'child');
  await mkdir(nested);
  if (process.argv.includes('--pending-access')) {
    const reviewAfterUpgrade = async (allow) => chat.step(page, 'Read the file', async (meta) => {
      const pending = call('', 'portal_file_read', {path:source}, meta);
      await Promise.race([card().waitFor(),pending.then(r=>assert.fail(JSON.stringify(r)))]);
      const picker = card().getByRole('combobox',{name:'访问模式'});
      await picker.selectOption('full');
      await risk().locator('[data-access=enable]').click();
      await risk().waitFor({state:'hidden'});
      await page.waitForFunction(async () => (await window.beings.accessMode()).full);
      assert(await card().isVisible());
      await card().locator(allow ? '[data-approval-action=allow]' : '[data-approval-action=deny]').click();
      const result = await pending;
      if (allow) {
        assert(!result.error && !result.result?.isError, JSON.stringify(result));
        assert.match(JSON.stringify(result.result.content), /only-this/);
      } else assert(result.error || result.result?.isError, JSON.stringify(result));
    });
    await reviewAfterUpgrade(false);
    await page.locator('[data-access=restore]').click();
    await page.locator('[data-access=restore]').waitFor({state:'hidden'});
    assert.equal((await current()).full, false);
    await reviewAfterUpgrade(true);
    await chat.step(page,'Read the file again',async meta=>{
      const result=await call('', 'portal_file_read', {path:source}, meta);
      assert.equal(result.result?.isError===true,false,JSON.stringify(result));
      assert.match(JSON.stringify(result.result.content),/only-this/);
    });
    console.log('PASS pending approval remains actionable after elevation, next submission uses full access');
    await chat.step(page, 'List Work goals without a submission ID', async (meta) => {
      const list = call('', 'portal_work', { operation: 'goal.list' }, { scene_id: meta.scene_id });
      await Promise.race([card().waitFor(), list.then(r => assert.fail(JSON.stringify(r)))]);
      const text = await card().innerText();
      assert.match(text, /允许此任务按现有权限继续吗/);
      assert.match(text, /完全访问已开启/);
      await card().locator('[data-approval-action=deny]').click();
      assert((await list).result.isError);
    });
    console.log('PASS missing Work source still prompts before a read under full access');
    await chat.step(page, 'Manage these files and update Work', async meta => {
      const silent = async (name, args) => {
        const result = await Promise.race([
          call('', name, args, meta),
          card().waitFor().then(() => assert.fail('Unexpected approval for ' + name)),
        ]);
        assert.ok(result.result && !result.result.isError, JSON.stringify(result));
        return result.result;
      };
      const folder = path.join(workspace, 'managed');
      const destination = path.join(folder, 'moved.txt');
      const original = path.join(workspace, 'original.txt');
      await writeFile(original, 'contents');
      await silent('portal_file_manage', { action: 'mkdir', path: folder });
      await silent('portal_file_manage', { action: 'move', path: original, destination });
      assert.equal(await readFile(destination, 'utf8'), 'contents');
      const calls = [];
      await app().evaluate(({ shell }) => {
        globalThis.trashPaths = [];
        shell.trashItem = async target => { globalThis.trashPaths.push(target); };
      });
      await silent('portal_file_manage', { action: 'trash', path: destination });
      calls.push(...await app().evaluate(() => globalThis.trashPaths));
      assert.equal(calls.length, 1);
      assert.equal(await readFile(calls[0], 'utf8'), 'contents');
      const work = async (operation, input) =>
        JSON.parse((await silent('portal_work', { operation, input })).content[0].text);
      const created = await work('task.create', { title: 'First task' });
      await work('task.update', { item_id: created.id, title: 'Renamed' });
      await work('task.note', { item_id: created.id, value: 'Ready' });
      assert.match(JSON.stringify(await work('task.get', { item_id: created.id })), /Renamed/);
    });
    console.log('PASS verified full access mkdir, move, trash handler and Work writes without approval');
    return;
  }
  const setRule = async (selected, rule) => {
    await app().evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
    }, selected);
    return page.evaluate(async (choice) => {
      const { resources, revision } = await window.beings.localFilePermissions('folder');
      const other = resources.find((item) => item.kind !== 'workspace');
      return window.beings.saveFileRule(other.id, revision, choice);
    }, rule);
  };
  const files = path.join(directory, 'settings-files');
  await mkdir(files);
  const document = path.join(files, 'text.txt');
  await writeFile(document, 'approved text');
  const allowed = async (tool, args, meta) => {
    const pending = call('', tool, args, meta);
    const reply = await Promise.race([
      pending,
      card()
        .waitFor()
        .then(async () => assert.fail('Unexpected prompt: ' + (await card().innerText()))),
    ]);
    assert.ok(reply.result && !reply.result.isError, JSON.stringify(reply));
    return reply.result;
  };
  if (process.argv.includes('--work-plan')) {
    await writeFile(
      path.join(folder, 'build.cjs'),
      "const fs = require('node:fs'); fs.writeFileSync('output.txt',fs.readFileSync('read.txt'));",
    );
    const title = '构建项目 ' + folder;
    const goal = await page.evaluate(async (title) => {
      const { settings } = await window.beings.snapshot();
      const response = await fetch('beings://desktop/api/work/goals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Being-Endpoint': settings.endpoint },
        body: JSON.stringify({ title, outcome: '', acceptanceCriteria: [], status: 'active' }),
      });
      if (!response.ok) throw Error(await response.text());
      return response.json();
    }, title);
    await page.evaluate(async () => {
      const { resources, revision } = await window.beings.localFilePermissions();
      const root = resources.find((row) => row.kind === 'workspace');
      if (root.rule !== 'edit') await window.beings.saveFileRule(root.id, revision, 'edit');
    });
    const ref = '[@' + title.replaceAll('\\', '\\\\') + '](beings://work/' + goal.id + '#plan)';
    const work = async (meta, operation, args = {}) =>
      JSON.parse((await allowed('portal_work', { operation, ...args }, meta)).content[0].text);
    const before = promptCount();
    let project, item;
    await chat.step(page, '/work 帮我为 ' + ref + ' 安排执行步骤和验收。', async (meta) => {
      await work(meta, 'goal.get', { id: goal.id });
      await work(meta, 'project.list');
      item = await work(meta, 'task.create', { input: { title: 'Build test' } });
      ({ project } = await work(meta, 'project.add', {
        input: { directory: folder, goal_id: goal.id },
      }));
      assert.equal(project.directory, folder);
      assert.equal(promptCount(), before);
      const pending = call('', 'portal_file_read', { path: source }, meta);
      await Promise.race([card().waitFor(), pending.then((r) => assert.fail(JSON.stringify(r)))]);
      assert.doesNotMatch(await card().innerText(), /beings:\/\/|允许本轮/);
      assert.equal(
        await card().getByRole('combobox', { name: '访问模式' }).inputValue(),
        'standard',
      );
      assert.equal(await card().locator('[data-approval-action=deny]').innerText(), '拒绝');
      assert.equal(
        await card().locator('[data-approval-action=allow]').innerText(),
        '此任务内允许',
      );
      const options = card().locator('[data-approval-action=allow-options]');
      await options.click();
      assert.deepEqual(await card().getByRole('menuitem').allInnerTexts(), [
        '此任务内允许',
        '始终允许',
      ]);
      await options.click();
      await card().locator('[data-approval-action=allow]').click();
      assert.notEqual((await pending).result.isError, true);
    });
    const confirmed =
      '/work 我已确认' +
      ref +
      '的执行编排：' +
      title +
      '\n【纳入的任务】\n构建\n【执行方式】\n内置执行器';
    await chat.step(page, confirmed, async (meta) => {
      await work(meta, 'goal.get', { id: goal.id });
      await work(meta, 'goal.update', {
        input: { goal_id: goal.id, outcome: 'Build and check result' },
      });
      await work(meta, 'task.update', { input: { item_id: item.id, projectId: project.id } });
      await allowed('portal_exec', { workdir: folder, command: 'node build.cjs' }, meta);
      assert.equal(await readFile(path.join(folder, 'output.txt'), 'utf8'), 'only-this');
      await allowed('portal_file_write', { path: source, content: 'result' }, meta);
      await allowed(
        'portal_file_edit',
        { path: source, old_text: 'result', new_text: 'done' },
        meta,
      );
      await allowed('portal_file_copy', { path: source, destination: 'deliveries/test.txt' }, meta);
      assert.equal(await readFile(path.join(workspace, 'deliveries/test.txt'), 'utf8'), 'done');
      const output = path.join(folder, 'output.txt');
      await allowed(
        'portal_file_copy',
        { path: output, destination: 'deliveries/output.txt' },
        meta,
      );
      const collision = await call(
        '',
        'portal_file_copy',
        { path: output, destination: 'deliveries/test.txt' },
        meta,
      );
      assert.equal(collision.result.isError, true);
      assert.equal(await readFile(path.join(workspace, 'deliveries/test.txt'), 'utf8'), 'done');
      assert.equal(
        await readFile(path.join(workspace, 'deliveries/output.txt'), 'utf8'),
        'only-this',
      );
      await work(meta, 'task.artifact', { input: { item_id: item.id, value: output } });
      await work(meta, 'task.artifact', { input: { item_id: item.id, value: source } });
      await work(meta, 'delivery.for-task', { id: item.id });
      assert.equal(await readFile(source, 'utf8'), 'done');
      assert.equal(promptCount(), before + 1);
    });
    await chat.step(page, 'Start another task', async (meta) => {
      const pending = call('', 'portal_file_read', { path: source }, meta);
      await card().waitFor();
      await card().locator('[data-approval-action=deny]').click();
      assert.equal((await pending).result.isError, true);
    });
    assert.equal(promptCount(), before + 2);
    console.log(
      'PASS Work goal plan -> confirmation -> project and task update -> build, overwrite, edit, two copies, collision, two artifacts, progress: one directory approval with mode switch and both choices, new task asks again',
    );
    return;
  }
  if (process.argv.includes('--folder-rules')) {
    const stored = async () =>
      page.evaluate(
        async (name) =>
          (await window.beings.localFilePermissions()).resources.find((row) =>
            row.path.endsWith(name),
          )?.rule,
        path.basename(files),
      );
    const create = { path: path.join(files, 'created.txt'), content: 'new' };
    const run = { workdir: files, command: 'echo configured' };
    await setRule(files, 'read');
    await chat.step(page, 'Build "' + files + '"', async (meta) => {
      await allowed('portal_file_read', { path: document }, meta);
      await allowed('portal_search', { path: files, pattern: 'approved' }, meta);
      const count = promptCount();
      const pending = call(
        '',
        'portal_file_edit',
        { path: document, old_text: 'approved', new_text: 'updated' },
        meta,
      );
      await card().waitFor();
      await card().locator('[data-approval-action=allow]').click();
      assert.notEqual((await pending).result.isError, true);
      await allowed('portal_file_write', create, meta);
      await allowed('portal_file_write', { path: document, content: 'first report' }, meta);
      await allowed(
        'portal_file_edit',
        { path: document, old_text: 'first', new_text: 'final' },
        meta,
      );
      assert.equal(await readFile(document, 'utf8'), 'final report');
      await allowed('portal_exec', run, meta);
      assert.equal(promptCount(), count + 1);
      assert.equal(await stored(), 'read');
    });
    await chat.step(page, 'Rebuild "' + files + '"', async (meta) => {
      const pending = call(
        '',
        'portal_file_write',
        { path: document, content: 'second report' },
        meta,
      );
      await card().waitFor();
      assert.match(await card().innerText(), /只读改为可读写/);
      for (const action of ['allow-options', 'review-always', 'always'])
        await card()
          .locator('[data-approval-action=' + action + ']')
          .click();
      const response = await pending;
      assert.notEqual(response.result.isError, true, JSON.stringify(response));
      assert.equal(await stored(), 'edit');
    });
    const sub = path.join(files, 'nested');
    await mkdir(sub);
    const before = promptCount();
    await chat.step(page, 'Build "' + files + '"', async (meta) => {
      await allowed('portal_file_list', { path: files }, meta);
      await allowed('portal_file_write', { path: path.join(sub, 'data.txt'), content: 'ok' }, meta);
      const report = path.join(sub, 'data.txt');
      await allowed('portal_file_write', { path: report, content: 'fresh' }, meta);
      await allowed(
        'portal_file_edit',
        { path: report, old_text: 'fresh', new_text: 'saved' },
        meta,
      );
      await allowed('portal_file_write', { path: document, content: 'third report' }, meta);
      const stale = '0'.repeat(64);
      for (const [tool, args] of [
        ['portal_file_write', { content: 'stale', expected_sha256: stale }],
        ['portal_file_edit', { old_text: 'saved', new_text: 'stale', expected_sha256: stale }],
        ['portal_file_edit', { old_text: 'missing', new_text: 'stale' }],
        ['portal_file_write', { content: 'collision', create_only: true }],
      ]) {
        const reply = await call('', tool, { path: report, ...args }, meta);
        assert.equal(reply.result.isError, true, JSON.stringify(reply));
      }
      assert.equal(await readFile(report, 'utf8'), 'saved');
      await allowed('portal_exec', { ...run, workdir: sub }, meta);
      await setRule(sub, 'deny');
      for (const [tool, args] of [
        ['portal_file_list', { path: sub }],
        ['portal_file_write', { path: report, content: 'blocked' }],
        ['portal_file_edit', { path: report, old_text: 'saved', new_text: 'blocked' }],
        ['portal_exec', { ...run, workdir: sub }],
      ]) {
        const response = await call('', tool, args, meta);
        assert.equal(response.result.isError, true, JSON.stringify(response));
      }
      assert.equal(await readFile(report, 'utf8'), 'saved');
      await setRule(sub, null);
      await allowed('portal_file_list', { path: sub }, meta);
      await allowed('portal_exec', { ...run, workdir: sub }, meta);
    });
    assert.equal(promptCount(), before);
    await setRule(files, null);
    assert.equal(await stored(), undefined);
    await chat.step(page, 'Build "' + files + '"', async (meta) => {
      const count = promptCount();
      const pending = call('', 'portal_exec', run, meta);
      await card().waitFor();
      await card().locator('[data-approval-action=allow]').click();
      assert.notEqual((await pending).result.isError, true);
      await allowed('portal_file_write', { path: document, content: 'build result' }, meta);
      await allowed(
        'portal_file_edit',
        { path: document, old_text: 'result', new_text: 'complete' },
        meta,
      );
      assert.equal(await readFile(document, 'utf8'), 'build complete');
      assert.equal(promptCount(), count + 1);
      assert.equal(await stored(), undefined);
    });
    await chat.step(page, 'Check "' + files + '"', async (meta) => {
      const pending = call('', 'portal_file_read', { path: document }, meta);
      await card().waitFor();
      await card().locator('[data-approval-action=deny]').click();
      assert.equal((await pending).result.isError, true);
    });
    console.log(
      'PASS chat: one task grant, edit, overwrite, command, saved upgrade, nested reuse, stale digest, collision, denial and inheritance',
    );
    return;
  }
  await setRule(document, 'read');
  // Reproduce an initial run from Work: the new todo has no source scene.
  const todo = await page.evaluate(async (directory) => {
    const { settings } = await window.beings.snapshot();
    const response = await fetch('beings://desktop/api/work/items', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Being-Endpoint': settings.endpoint },
      body: JSON.stringify({ title: 'Build from Work', description: directory }),
    });
    if (!response.ok) throw Error(await response.text());
    return response.json();
  }, folder);
  assert.ok(todo.id && !todo.sourceSceneId);
  const start = 'Start [@' + todo.title + '](beings://work/' + todo.id + '#run=initial)';
  await chat.step(page, start, async (meta) => {
    const before = promptCount();
    await allowed('portal_work', { operation: 'task.get', id: todo.id }, meta);
    await allowed('portal_work', { operation: 'run.executors' }, meta);
    assert.equal(promptCount(), before);
    const read = call('', 'portal_file_read', { path: document }, { scene_id: meta.scene_id });
    await card().getByText('允许此任务按现有权限继续吗？').waitFor();
    await card().locator('[data-approval-action=deny]').click();
    assert.match(JSON.stringify(await read), /Chat source not confirmed/);
  });
  console.log(
    'PASS Work run link resolves the task and executors without confirming unrelated file access',
  );
  const beforeRules = promptCount();
  for (const message of ['Read the document', 'Read the document again']) {
    await chat.step(page, message, async (meta) => {
      await allowed('portal_file_read', { path: document }, meta);
      await allowed('portal_file_read', { path: document, limit: 1 }, meta);
    });
  }
  await setRule(files, 'edit');
  await chat.step(page, 'Use the saved directory', async (meta) => {
    await allowed('portal_file_list', { path: files }, meta);
    await allowed('portal_search', { path: files, pattern: 'approved' }, meta);
    await allowed('portal_file_write', { path: path.join(files, 'new.txt'), content: 'new' }, meta);
    await allowed('portal_file_read', { path: path.join(files, 'new.txt') }, meta);
  });
  assert.equal(promptCount(), beforeRules);
  console.log(
    'PASS saved file and folder access across trusted messages, reads, listing, search and creation without prompts',
  );
  const single = path.join(directory, 'one-file.txt');
  await writeFile(single, 'one file');
  await chat.step(page, 'Read one file', async (meta) => {
    const before = promptCount();
    const pending = call('', 'portal_file_read', { path: single }, meta);
    await card().waitFor();
    assert.equal(
      await card().locator('[data-approval-action=allow-options]').count(),
      1,
      await card().innerText(),
    );
    assert.ok((await card().innerText()).includes(single));
    const another = call('', 'portal_file_read', { path: single, limit: 2 }, meta);
    await card().locator('[data-approval-action=allow]').click();
    await card().waitFor({ state: 'hidden' });
    for (const reply of await Promise.all([pending, another]))
      assert.ok(!reply.result.isError, JSON.stringify(reply));
    await allowed('portal_file_read', { path: single, limit: 1 }, meta);
    assert.equal(promptCount(), before + 1);
  });
  const savedFile = () =>
    page.evaluate(
      async (name) =>
        (await window.beings.localFilePermissions()).resources.find((item) =>
          item.path.endsWith(name),
        ),
      path.basename(single),
    );
  assert.equal(await savedFile(), undefined);
  await chat.step(page, 'Remember this file', async ({ scene_id }) => {
    const meta = { scene_id };
    const pending = call('', 'portal_file_read', { path: single }, meta);
    await card().waitFor();
    assert.ok((await card().innerText()).includes(single));
    await card().screenshot({ path: 'test-results/file-access-duration.png' });
    for (const action of ['allow-options', 'review-always', 'always'])
      await card()
        .locator('[data-approval-action=' + action + ']')
        .click();
    const result = await pending;
    assert.ok(!result.result.isError, JSON.stringify(result));
    assert.equal((await savedFile()).rule, 'read');
    await card().waitFor({ state: 'hidden' });
    await allowed('portal_file_read', { path: single }, meta);
  });
  const sibling = path.join(directory, 'sibling.txt');
  await writeFile(sibling, 'separate');
  await chat.step(page, 'Check file scope', async (meta) => {
    await allowed('portal_file_read', { path: single }, meta);
    const other = call('', 'portal_file_read', { path: sibling }, meta);
    await card().waitFor();
    assert.ok((await card().innerText()).includes(sibling));
    await card().locator('[data-approval-action=deny]').click();
    assert.ok((await other).result.isError);
  });
  await open();
  const rowForFile = page.getByRole('combobox', { name: single, exact: true });
  await rowForFile.waitFor();
  assert.equal(await rowForFile.inputValue(), 'read');
  await rowForFile.locator('..').getByRole('button', { name: '撤销', exact: true }).click();
  await page.getByRole('status').filter({ hasText: '已撤销' }).waitFor();
  await rowForFile.waitFor({ state: 'detached' });
  assert.equal(await savedFile(), undefined);
  await close();
  await chat.step(page, 'Check revocation', async (meta) => {
    const again = call('', 'portal_file_read', { path: single }, meta);
    await card().waitFor();
    await card().locator('[data-approval-action=deny]').click();
    assert.ok((await again).result.isError);
  });
  console.log(
    'PASS exact file: simultaneous requests, task expiry, permanent read, sibling isolation, revocation',
  );
  const ruled = path.join(directory, 'ruled');
  await mkdir(ruled);
  const grants = () =>
    page.evaluate(async () => (await window.beings.localFilePermissions()).workGrants);
  await chat.step(page, 'Review the folder "' + ruled + '"', async ({ scene_id }) => {
    const pending = call(
      '',
      'portal_exec',
      { workdir: ruled, command: 'echo must-not-run' },
      { scene_id },
    );
    const button = (action) => card().locator('[data-approval-action=' + action + ']');
    for (const exit of ['back', 'escape']) {
      await button('deny').waitFor();
      assert.equal(await button('deny').innerText(), '拒绝');
      assert.equal(await button('back').count(), 0);
      assert.equal(await card().getByRole('combobox', { name: '访问模式' }).count(), 1);
      await button('allow-options').click();
      await button('review-always').click();
      await card().getByRole('heading', { name: '确认保存长期授权' }).waitFor();
      assert.equal(await button('back').innerText(), '‹ 返回');
      assert.equal(await button('deny').count(), 0);
      assert.equal(await button('always').innerText(), '确认允许');
      if (exit === 'back') await button('back').click();
      else await page.keyboard.press('Escape');
    }
    await button('deny').click();
    assert.equal((await pending).result.isError, true);
    assert.equal((await grants()).length, 0);
    console.log(
      'PASS first prompt, save review, Back and Escape return to the same choice, denial saves nothing',
    );
  });
  await chat.step(page, 'Build "' + ruled + '"', async ({ scene_id }) => {
    const meta = { scene_id };
    const execute = () =>
      call('', 'portal_exec', { workdir: ruled, command: 'echo approved' }, meta);
    const pending = execute();
    await card().waitFor();
    assert.match(await card().innerText(), /在此目录离线工作/);
    assert.ok((await card().innerText()).includes(ruled));
    assert.equal(await card().getByRole('combobox', { name: '访问模式' }).count(), 1);
    for (const action of ['allow-options', 'review-always', 'always'])
      await card()
        .locator('[data-approval-action=' + action + ']')
        .click();
    assert.notEqual((await pending).result.isError, true);
    assert.equal((await grants()).length, 1);
  });
  await chat.step(page, 'Rebuild "' + ruled + '"', async ({ scene_id }) => {
    const execute = () =>
      call('', 'portal_exec', { workdir: ruled, command: 'echo approved' }, { scene_id });
    const before = promptCount();
    const first = execute();
    await card().getByText('允许此任务使用已授权的目录吗？').waitFor();
    assert.equal(await card().locator('[data-approval-action=allow-options]').count(), 0);
    await card().locator('[data-approval-action=allow]').click();
    for (const reply of [await first, await execute()]) {
      assert.ok(reply.result && !reply.result.isError, JSON.stringify(reply));
    }
    assert.equal(promptCount() - before, 1);
    assert.equal((await grants()).length, 1);
    console.log('PASS saved scope asks only for the new task and retains the existing grant');
    const meta = { scene_id };
    await setRule(ruled, 'read');
    assert.equal((await grants()).length, 0);
    const again = execute();
    await Promise.race([
      card().waitFor(),
      again.then((reply) => assert.fail(JSON.stringify(reply))),
    ]);
    await card().locator('[data-approval-action=allow]').click();
    assert.notEqual((await again).result.isError, true);
    const write = await call(
      '',
      'portal_file_write',
      { path: path.join(ruled, 'new.txt'), content: 'fresh' },
      meta,
    );
    assert.ok(!write.result.isError, JSON.stringify(write));
    assert.equal(await readFile(path.join(ruled, 'new.txt'), 'utf8'), 'fresh');
    console.log(
      'PASS read-only rule removes an overlapping saved sandbox and requires fresh consent',
    );
  });
  const running = path.join(directory, 'running');
  await mkdir(running);
  await chat.step(page, 'Build "' + running + '"', async (meta) => {
    const command =
      process.platform === 'win32'
        ? {
            shell: 'powershell',
            command: 'Set-Content ready 1; Start-Sleep -Seconds 6; Set-Content late 1',
          }
        : { command: 'echo 1 > ready; sleep 6; echo 1 > late' };
    const pending = call('', 'portal_exec', { workdir: running, ...command }, meta);
    await card().waitFor();
    await card().locator('[data-approval-action=allow]').click();
    for (let i = 0; i < 150; i++) {
      if (await readFile(path.join(running, 'ready'), 'utf8').catch(() => '')) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.match(await readFile(path.join(running, 'ready'), 'utf8'), /1/);
    const stopped = await setRule(running, 'deny_edit');
    assert.equal(stopped.stopped, 1);
    assert.equal(stopped.unconfirmed, 0);
    const result = await pending;
    await assert.rejects(readFile(path.join(running, 'late')), { code: 'ENOENT' });
    assert.match(JSON.stringify(result), /revoked/i);
    console.log(
      'PASS live desktop folder change interrupts an executing sandbox before its next write',
    );
  });
  const saved = path.join(directory, 'saved');
  await mkdir(saved);
  await setRule(saved, 'read');
  for (const [tool, args, effect] of [
    ['portal_file_list', { path: saved }, '读取或搜索本机文件'],
    ['portal_subagent_spawn', { brief: 'do not dispatch' }, '在本机启动或继续任务'],
  ]) {
    await chat.step(page, 'Confirm the current request ' + tool, async ({ scene_id }) => {
      const request = () => call('', tool, args, { scene_id });
      const pending = request();
      await card().getByText('允许此任务按现有权限继续吗？').waitFor();
      assert.ok((await card().innerText()).includes(effect));
      await card().locator('[data-approval-action=deny]').click();
      for (const result of [await pending, await request()]) {
        assert.match(JSON.stringify(result), /Chat source not confirmed/);
      }
    });
  }
  await chat.step(page, 'Organize goals', async ({ scene_id }) => {
    const before = promptCount();
    const list = call('', 'portal_work', { operation:'goal.list' }, {scene_id});
    await card().getByText('允许此任务按现有权限继续吗？').waitFor();
    await card().locator('[data-approval-action=allow]').click();
    const listing = await list;
    assert(!listing.error && !listing.result.isError);
    assert.equal(promptCount(), before + 1);
    const create = () => call('', 'portal_work', { operation: 'goal.create', input:{title:'Another goal'} }, { scene_id });
    const pending = create();
    await card().getByText(/整理目标、项目和任务/).waitFor();
    assert.match(await card().innerText(), /Organize goals/);
    assert.doesNotMatch(await card().innerText(), /允许本轮/);
    assert(await card().locator('[data-approval-action=allow-options]').isVisible());
    await card().locator('[data-approval-action=deny]').click();
    for (const result of [await pending, await create()]) {
      assert.match(JSON.stringify(result), /denied by user/i);
    }
    assert.equal(promptCount(), before + 2);
  });
  console.log(
    'PASS saved reads and dispatch check source, Work verifies source before scope, refusals suppress retries',
  );
  const build = 'Build "' + folder + '" in standard mode';
  await chat.step(page, build, async ({ scene_id }) => {
    const meta = { scene_id };
    const before = promptCount();
    const creation = call('', 'portal_work', { operation: 'task.create', input: { title: 'Build from chat' } }, meta);
    await card().getByText('允许此任务按现有权限继续吗？').waitFor();
    await card().locator('[data-approval-action=allow]').click();
    const created = await creation;
    assert(!created.error && !created.result.isError, JSON.stringify(created));
    await allowed('portal_work', { operation: 'run.executors' }, meta);
    const read = call('', 'portal_file_read', { path: source }, meta);
    await card().waitFor();
    const text = await card().innerText();
    assert.ok(text.includes(build), text);
    assert.match(text, /在此目录离线工作/);
    assert.doesNotMatch(text, /核对你的请求|允许本轮|read\.txt/);
    const list = call('', 'portal_file_list', { path: nested }, meta);
    await card().screenshot({ path: 'test-results/permission-access-merged.png' });
    await card().locator('[data-approval-action=allow]').click();
    const readReply = await read;
    assert.ok(readReply.result && !readReply.result.isError, JSON.stringify(readReply));
    const listed = await list;
    assert.ok(listed.result && !listed.result.isError, JSON.stringify(listed));
    const write = await call(
      '',
      'portal_file_write',
      {
        path: path.join(nested, 'notes.txt'),
        content: 'searchable',
      },
      meta,
    );
    assert.ok(write.result && !write.result.isError, JSON.stringify(write));
    const search = await call('', 'portal_search', { path: folder, pattern: 'searchable' }, meta);
    assert.match(JSON.stringify(search.result.content), /notes\.txt/);
    const reply = await call(
      '',
      'portal_exec',
      { command: 'echo standard > standard.txt', workdir: nested },
      meta,
    );
    assert.ok(reply.result && !reply.result.isError, JSON.stringify(reply));
    assert.equal((await readFile(path.join(nested, 'standard.txt'), 'utf8')).trim(), 'standard');
    assert.equal(promptCount() - before, 2);
  });
  console.log(
    'PASS one source check and one folder decision for concurrent reads, write, search and nested command',
  );
  await chat.step(page, build, async ({ scene_id }) => {
    const deniedFile = path.join(folder, 'denied.txt');
    const request = () =>
      call(
        '',
        'portal_exec',
        {
          command: 'echo denied > denied.txt',
          workdir: folder,
        },
        { scene_id },
      );
    const first = request();
    await card().waitFor();
    assert.match(await card().innerText(), /在此目录离线工作/);
    await card().locator('[data-approval-action=deny]').click();
    for (const reply of [await first, await request()]) {
      assert.ok(reply.error || reply.result?.isError, JSON.stringify(reply));
    }
    await assert.rejects(readFile(deniedFile), { code: 'ENOENT' });
  });
  console.log('PASS new task asks afresh, refusal covers retries without execution');
  const previous = await page.evaluate(async () => {
    const api = window.beings;
    const { settings, chatScene } = await api.snapshot();
    const added = await api.changeChatSession('create', 'mode change', settings.endpoint);
    const id = added.chatScene.scene_id;
    const before = await api.changeChatSession('select', chatScene.scene_id, settings.endpoint);
    const off = api.onChatSessionsChanged((endpoint, open) => {
      if (endpoint === settings.endpoint && !open) {
        window.modeRefreshed = true;
        off();
      }
    });
    return { id, version: before.chatSessions.find((row) => row.scene_id === id).removalVersion };
  });
  await chat.step(page, 'Build "' + folder + '"', async (meta) => {
    const result = call(
      '',
      'portal_exec',
      { command: 'echo first >> receipt.txt', workdir: folder },
      { scene_id: meta.scene_id },
    );
    await Promise.race([card().waitFor(), result.then((r) => assert.fail(JSON.stringify(r)))]);
    const footer = card().locator('footer');
    const picker = footer.getByRole('combobox', { name: '访问模式' });
    assert.equal(await picker.inputValue(), 'standard');
    // Measure the three controls in the same frame, including during dialog entry.
    const [modeBox, denyBox, bar] = await footer.evaluate((element) =>
      [
        element.querySelector('select'),
        element.querySelector('[data-approval-action=deny]'),
        element,
      ].map((node) => node?.getBoundingClientRect().toJSON()),
    );
    assert(modeBox && denyBox && bar);
    assert(modeBox.x < bar.x + bar.width / 2 && modeBox.x + modeBox.width <= denyBox.x);
    assert(Math.abs(modeBox.y + modeBox.height / 2 - denyBox.y - denyBox.height / 2) < 1);
    await card().screenshot({ path: 'test-results/permission-access-footer.png' });
    console.log('PASS approval mode picker on the lower left, aligned with the action buttons');
    await picker.selectOption('full');
    await risk().getByRole('button', { name: '取消' }).click();
    assert.equal(await picker.inputValue(), 'standard');
    assert.equal((await current()).full, false);
    await picker.selectOption('full');
    await risk().locator('[data-access=enable]').click();
    await risk().waitFor({state:'hidden'});
    await page.waitForFunction(async () => (await window.beings.accessMode()).full);
    assert(await card().isVisible());
    await assert.rejects(readFile(path.join(folder,'receipt.txt')), {code:'ENOENT'});
    await card().locator('[data-approval-action=allow]').click();
    await card().waitFor({ state: 'hidden' });
    const reply = await result;
    assert.ok(reply.result && !reply.result.isError, JSON.stringify(reply));
    assert.equal((await readFile(path.join(folder, 'receipt.txt'), 'utf8')).trim(), 'first');
  });
  await page.waitForFunction(() => window.modeRefreshed);
  const refreshed = await page.evaluate(async ({ id, version }) => {
    const api = window.beings;
    const { settings, chatSessions } = await api.snapshot();
    const next = chatSessions.find((row) => row.scene_id === id).removalVersion;
    const remove = (revision) => api.changeChatSession('delete', id, settings.endpoint, revision);
    const expired = await remove(version).then(
      () => false,
      () => true,
    );
    const after = await remove(next);
    return expired && !after.chatSessions.some((row) => row.scene_id === id);
  }, previous);
  assert(refreshed);
  console.log(
    'PASS mode change refreshes chat sessions, expires old removal and accepts a new confirmation',
  );
  await page.locator('[data-access=restore]').waitFor();
  await open();
  assert(await full().isChecked());
  await close();
  page = await restart();
  await page.locator('[data-access=restore]').waitFor();
  assert.equal((await current()).full, true);
  const protectedFile = path.join(folder, '.env.test');
  await writeFile(protectedFile, 'unchanged');
  await chat.step(page, 'Read and write files', async (meta) => {
    // A local listener proves a real connection without relying on any external service.
    let requests = 0;
    const listener = createServer((_req, res) => {
      requests++;
      res.end('ok');
    });
    await new Promise((resolve, reject) =>
      listener.once('error', reject).listen(0, '127.0.0.1', resolve),
    );
    try {
      const url = 'http://127.0.0.1:' + listener.address().port + '/';
      const request =
        process.platform === 'win32'
          ? { shell: 'powershell', command: `Invoke-RestMethod -Uri '${url}'` }
          : { command: `curl -fsS '${url}'` };
      const response = await call('', 'portal_exec', { workdir: nested, ...request }, meta);
      assert.ok(response.result && !response.result.isError, JSON.stringify(response));
      assert.equal(requests, 1);
    } finally {
      listener.close();
    }
    const operations = [
      ['portal_file_read', { path: source }],
      ['portal_file_list', { path: folder }],
      ['portal_search', { path: folder, pattern: 'only-this' }],
      ['portal_file_write', { path: path.join(folder, 'created.txt'), content: 'new' }],
    ];
    for (const [name, args] of operations) {
      const reply = await call('', name, args, meta);
      assert.ok(reply.result && !reply.result.isError, JSON.stringify(reply));
    }
    await allowed('portal_file_write', { path: source, content: 'changed' }, meta);
    await allowed(
      'portal_file_edit',
      { path: source, old_text: 'changed', new_text: 'only-this' },
      meta,
    );
    const replace = call(
      '',
      'portal_file_write',
      { path: protectedFile, content: 'changed' },
      meta,
    );
    await card().waitFor();
    assert.equal(await card().locator('select').count(), 0);
    await card().locator('[data-approval-action=deny]').click();
    assert((await replace).result.isError);
    assert.equal(await readFile(protectedFile, 'utf8'), 'unchanged');
    assert.equal(await readFile(source, 'utf8'), 'only-this');
  });
  await chat.step(page, 'An old overwrite confirmation must expire', async (meta) => {
    const pending = call('', 'portal_file_write', { path: protectedFile, content: 'stale' }, meta);
    await card().waitFor();
    const previous = await current();
    await page.evaluate(async ({ scope, revision }) => {
      await window.beings.changeAccessMode(scope, revision, false);
    }, previous);
    await card().locator('[data-approval-action=allow]').click();
    const result = await pending;
    assert.ok(result.error || result.result?.isError, JSON.stringify(result));
    assert.equal(await readFile(source, 'utf8'), 'only-this');
    assert.equal(await readFile(protectedFile, 'utf8'), 'unchanged');
    console.log(
      'PASS full access edits ordinary files and restore invalidates protected file review',
    );
  });
  await open();
  await full().click();
  await risk().locator('[data-access=enable]').click();
  await page.locator('input[name=access-mode][value=full]:checked').waitFor();
  await close();
  await chat.step(page, 'Check the current message', async ({ scene_id }) => {
    const read = () => call('', 'portal_file_read', { path: source }, { scene_id });
    const pending = read();
    await card().getByText('允许此任务按现有权限继续吗？').waitFor();
    assert.equal(await card().locator('select').count(), 0);
    await card().locator('[data-approval-action=allow]').click();
    const first = await pending;
    assert.ok(first.result && !first.result.isError, JSON.stringify(first));
    const again = await read();
    assert.ok(again.result && !again.result.isError, JSON.stringify(again));
  });
  await chat.step(page, 'Check a different message', async ({ scene_id }) => {
    const pending = call('', 'portal_file_read', { path: source }, { scene_id });
    await card().getByText('允许此任务按现有权限继续吗？').waitFor();
    await card().locator('[data-approval-action=deny]').click();
    const denied = await pending;
    assert.ok(denied.error || denied.result?.isError, JSON.stringify(denied));
  });
  console.log('PASS source review shared for one message, denied on the next');
  const protectedFolder = path.join(folder, 'limited');
  const oldPath = path.join(directory, 'old-location');
  await mkdir(oldPath);
  await setRule(oldPath, 'deny_edit');
  await rename(oldPath, protectedFolder);
  await mkdir(oldPath);
  const before = await current();
  await page.locator('[data-access=restore]').click();
  await page.getByText(/已恢复标准访问/).waitFor();
  await page.keyboard.press('Escape');
  assert.equal((await current()).full, false);
  await page.evaluate(async (old) => {
    for (const args of [
      [old.scope, old.revision, true],
      ['different', old.revision + 1, true],
      [old.scope, old.revision + 1, true, 'expired'],
    ]) {
      if (
        await window.beings.changeAccessMode(...args).then(
          () => true,
          () => false,
        )
      )
        throw Error('unexpected mode switch');
    }
  }, before);
  assert.equal((await current()).full, false);
  await chat.step(page, 'Build "' + folder + '" after restoring access', async (meta) => {
    const action =
      process.platform === 'win32'
        ? {
            shell: 'powershell',
            command: 'Set-Content -LiteralPath limited/marker -Value written -ErrorAction Stop',
          }
        : { command: 'echo written > limited/marker' };
    const run = call('', 'portal_exec', { workdir: folder, ...action }, meta);
    assert.ok(
      await Promise.race([
        run,
        card()
          .waitFor()
          .then(() => null),
      ]),
      'An unusable sandbox should fail before asking for access',
    );
    const response = await run;
    assert.equal(
      await readFile(path.join(protectedFolder, 'marker'), 'utf8').catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      }),
      null,
      JSON.stringify(response),
    );
    assert.match(JSON.stringify(response), /Sandbox overlaps a protected resource/);
    console.log('PASS restricted child blocks the sandbox before consent and leaves no file');
    assert.ok(response.error || response.result?.isError, JSON.stringify(response));
  });
  await open();
  await full().click();
  await risk().locator('[data-access=enable]').click();
  await page.locator('input[name=access-mode][value=full]:checked').waitFor();
  await page.locator('input[name=access-mode][value=standard]').click();
  await page.getByText(/已恢复标准访问/).waitFor();
  await page.keyboard.press('Escape');
  const settings = page.locator('#settings-panel-permissions');
  const row = settings.getByRole('combobox', { name: '工作目录', exact: true });
  await row.selectOption((await row.inputValue()) === 'read' ? 'edit' : 'read');
  await row.locator('..').locator('button.primary').click();
  await settings.getByText('权限已保存。', { exact: true }).waitFor();
  console.log('PASS first resource edit after downgrade');
  await close();
  await chat.step(page, 'Check standard mode after restore', async (meta) => {
    const reply = call(
      '',
      'portal_exec',
      { workdir: workspace, command: 'echo should-not-run' },
      meta,
    );
    await card().waitFor();
    await card().locator('[data-approval-action=deny]').click();
    assert((await reply).result.isError);
  });
  console.log(
    'PASS access mode: both entry points, cancel, resume once, restart, file scope, overwrite, stale choices and standard restore',
  );
}
