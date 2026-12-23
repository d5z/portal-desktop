import { readFile, mkdir, access, writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';

export async function verifyWorkReview({ page, chat, call, prompts, workspace, restart }) {
  let dialog = page.locator('#tool-approval-dialog[open]');
  const click = (action) => dialog.locator('[data-approval-action=' + action + ']').click();
  const tool = (meta, operation, input) => call('', 'portal_work', { operation, input }, meta);
  const review = async (promise, choice, match) => {
    const count = prompts();
    await Promise.race([dialog.waitFor(), promise.then((r) => assert.fail(JSON.stringify(r)))]);
    const text = await dialog.innerText();
    assert.match(text, match);
    assert.doesNotMatch(text, /未收到任务关联|仅当此操作属于/);
    if (text.includes('允许此任务按现有权限继续吗') || text.includes('允许此任务使用已授权的目录吗')) {
      assert.equal(await dialog.locator('[data-approval-action=allow-options]').count(), 0);
    } else if (!text.includes('重试') && !text.includes('删除')) {
      assert.equal(await dialog.locator('footer').getByRole('combobox', { name: '访问模式' }).inputValue(), 'standard');
      assert.equal(await dialog.locator('[data-approval-action=deny]').innerText(), '拒绝');
      assert.equal(await dialog.locator('[data-approval-action=allow]').innerText(), '此任务内允许');
      assert(await dialog.locator('[data-approval-action=allow-options]').isVisible());
    }
    if (choice === 'always') {
      await click('allow-options');
      await click('review-always');
      await click('always');
    } else await click(choice);
    const result = await Promise.race([
      promise,
      page
        .waitForFunction((before) => {
          const card = document.querySelector('#tool-approval-dialog[open]');
          return !!card?.querySelector('[data-approval-action=deny]') && card.innerText !== before;
        }, text)
        .then(() => null),
    ]);
    if (!result) {
      await click('deny');
      await promise;
      assert.fail('Two approvals for a single Work operation');
    }
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(prompts() - count, choice === 'always' ? 2 : 1);
    return result;
  };
  const silent = async (promise) => {
    const count = prompts();
    const result = await Promise.race([promise, dialog.waitFor().then(() => null)]);
    if (!result) {
      const unexpected = await dialog.innerText();
      await click('deny');
      await promise;
      assert.fail('Repeated Work approval: ' + unexpected);
    }
    assert.equal(prompts(), count);
    return result;
  };
  const read = (r) => {
    assert(!r.error && !r.result.isError, JSON.stringify(r));
    return JSON.parse(r.result.content[0].text);
  };
  // An unlinked call must confirm the unique live submission before Work can inspect it.
  const confirmSource = promise => review(promise, 'allow', /允许此任务按现有权限继续吗/);
  const deniedTitle = 'Unlinked goal must not be created';
  await chat.step(page, 'Decline an unlinked Work operation', async (meta) => {
    const source = { scene_id: meta.scene_id };
    const create = () => tool(source, 'goal.create', { title: deniedTitle });
    const denied = await review(create(), 'deny', /允许此任务按现有权限继续吗/);
    assert(denied.result.isError);
    assert((await silent(create())).result.isError);
    assert((await silent(tool(source, 'goal.list'))).result.isError);
  });
  await chat.step(page, 'Check the next submission', async (meta) => {
    const list = read(await confirmSource(tool({scene_id:meta.scene_id}, 'goal.list')));
    assert(!JSON.stringify(list).includes(deniedTitle));
    const legacy = await silent(call('', 'portal_client', {capability:'work',operation:'goal.list'}, meta));
    assert(legacy.result.isError);
    assert.match(JSON.stringify(legacy), /portal_work/);
  });
  console.log('PASS missing submission requires confirmation, denial is scoped, v2 uses portal_work');
  await chat.step(page, 'Invalid Work targets', async (meta) => {
    const retry = { task_id: 'sub_missing' };
    assert((await silent(tool(meta, 'run.retry', retry))).result.isError);
    const missing = 'goal_' + crypto.randomUUID();
    for (const source of [meta, {scene_id:meta.scene_id}]) {
      const failed = await (source === meta ? silent : confirmSource)(call('', 'portal_work', {operation:'goal.get',id:missing},source));
      assert(failed.result.isError);
      assert.doesNotMatch(JSON.stringify(failed), /denied by user/i);
      assert((await silent(tool(source,'goal.update',{goal_id:missing,title:'missing'}))).result.isError);
      read(await silent(tool(source,'goal.list')));
    }
  });
  await chat.step(page, 'Read and create a goal', async (meta) => {
    const manual = { scene_id: meta.scene_id };
    read(await confirmSource(tool(manual, 'goal.list')));
    read(await silent(tool(manual, 'goal.list')));
    const input = { title: 'New goal', status: 'active' };
    const created = read(await review(tool(meta, 'goal.create', input), 'allow', /New goal/));
    assert.deepEqual(
      read(await silent(tool(meta, 'goal.create', { status: 'active', title: input.title }))),
      created,
    );
    assert.match(JSON.stringify(read(await silent(tool(manual, 'goal.list')))), /New goal/);
    const deletion = { goal_id: created.id };
    const cancelled = await review(tool(manual, 'goal.delete', deletion), 'deny', /New goal/);
    assert(cancelled.result.isError);
    assert((await silent(tool(meta, 'goal.delete', deletion))).result.isError);
    assert.match(JSON.stringify(read(await silent(tool(manual, 'goal.list')))), /New goal/);
  });
  console.log(
    'PASS invalid targets do not open an operation prompt, repeated creation returns one receipt and deletion requires review',
  );
  await chat.step(page, 'Coordinate the task in the current conversation', async (meta) => {
    const source = { scene_id: meta.scene_id };
    const input = { title: 'Check local progress' };
    const item = read(await confirmSource(tool(source, 'task.create', input)));
    assert.equal(read(await silent(tool(meta, 'task.create', input))).id, item.id);
    for (const operation of ['task.list', 'task.attention', 'delivery.list', 'run.executors'])
      read(await silent(tool(source, operation)));
    for (const operation of ['task.get', 'run.status', 'run.list', 'delivery.for-task'])
      read(await silent(call('', 'portal_work', { operation, id: item.id }, source)));
    read(await silent(tool(source, 'task.list', { scope: 'all' })));
    assert.deepEqual(
      await page.evaluate(async () => (await window.beings.localFilePermissions()).workGrants),
      [],
    );
  });
  console.log(
    'PASS one source confirmation for task creation, progress and delivery queries',
  );
  const plan = {};
  const project = path.join(path.dirname(workspace), 'approval plan');
  await mkdir(project);
  await writeFile(path.join(project, 'sample.txt'), 'example');
  await chat.step(page, '/work Build "' + project + '"', async (meta) => {
    read(await silent(tool(meta, 'goal.list')));
    read(await silent(tool(meta, 'project.list')));
    read(await silent(tool(meta, 'task.list', { scope: 'all' })));
    await review(call('', 'portal_file_list', { path: project }, meta), 'allow', /approval plan/);
  }, plan);
  assert(plan.ticket);
  const confirmation = '/work 我已确认以下目标方案，请按此创建：Build\n【纳入的任务】\nOne\n【执行方式】\nLocal\n\n[客户端斜杠功能上下文]\nportal_work\n[/客户端斜杠功能上下文]';
  await chat.step(page, confirmation, async (meta, message, sceneMeta) => {
    assert.equal(message, confirmation);
    read(await confirmSource(tool({ scene_id: meta.scene_id }, 'goal.list')));
    const file = await silent(call('', 'portal_file_read', { path: path.join(project, 'sample.txt') }, meta));
    assert(!file.result.isError, JSON.stringify(file));
    const splitRef = /Build → ([0-9a-f]+)/.exec(sceneMeta.guide)?.[1];
    assert(splitRef);
    const created = read(await silent(tool(meta, 'goal.create', { title: 'Build', splitRef })));
    assert(created.id);
  }, plan);
  assert(!plan.ticket);
  console.log('PASS one directory review across draft and confirmation, separate review for missing source');
  const saved = () =>
    page.evaluate(async () => (await window.beings.localFilePermissions()).workGrants);
  assert.deepEqual(await saved(), []);
  await chat.step(page, 'Check all metadata entry points', async (meta) => {
    read(await silent(tool(meta, 'goal.list')));
    read(await silent(call('', 'portal_exec', { command: 'heart-portal work goal list' }, meta)));
    read(await silent(tool(meta, 'task.list')));
    read(await silent(tool(meta, 'project.list')));
    assert(
      (
        await review(
          tool(meta, 'goal.create', { title: 'Outside current scope' }),
          'deny',
          /整理目标/,
        )
      ).result.isError,
    );
    read(await confirmSource(tool({ scene_id: meta.scene_id }, 'goal.list')));
    read(await silent(tool({ scene_id: meta.scene_id }, 'project.list')));
    assert(
      (await silent(tool({ scene_id: meta.scene_id, portal_step: 'incomplete' }, 'goal.list')))
        .result.isError,
    );
  });
  assert.deepEqual(await saved(), []);
  console.log('PASS linked Work metadata through tool and CLI, unlinked reads require source confirmation');

  await chat.step(page, 'Manage Work records', async (meta) => {
    const source = { scene_id: meta.scene_id };
    read(await confirmSource(tool(source, 'goal.list')));
    read(
      await review(
        tool(source, 'goal.create', { title: 'A plan', status: 'active' }),
        'always',
        /整理目标/,
      ),
    );
    read(await silent(tool(source, 'task.create', { title: 'One task' })));
    read(await silent(tool(source, 'goal.list')));
  });
  const [grant] = await saved();
  assert.equal(grant.operation, 'organize');
  await chat.step(page, 'Use saved access', async (meta) => {
    read(await silent(tool(meta,'goal.create',{title:'Second plan'})));
  });
  await page.evaluate((id) => window.beings.revokeWorkGrant(id), grant.id);
  assert.deepEqual(await saved(), []);
  await chat.step(page, 'Check revocation', async (meta) => {
    assert((await review(tool(meta, 'goal.create',{title:'Third plan'}), 'deny', /整理目标/)).result.isError);
    read(await silent(tool(meta,'goal.list')));
  });
  const run = (meta, command, workdir) => call('', 'portal_exec', { command, workdir }, meta);
  const successful = (result) =>
    assert(!result.error && !result.result.isError, JSON.stringify(result));
  const nested = path.join(workspace, 'nested');
  await mkdir(nested);
  await writeFile(path.join(workspace, 'input.txt'), 'example');
  await chat.step(page, 'Read, build and inspect in one message', async (meta) => {
    const source = { scene_id: meta.scene_id };
    const file = (name) => call('', 'portal_file_read', { path: name }, source);
    successful(await review(file('input.txt'), 'allow', /离线运行程序和脚本/));
    successful(await silent(call('', 'portal_search', { path: '.', pattern: 'example' }, source)));
    successful(await silent(run(source, 'echo built>artifact.txt')));
    successful(await silent(file('artifact.txt')));
    assert.equal((await readFile(path.join(workspace, 'artifact.txt'), 'utf8')).trim(), 'built');
  });
  const external = path.join(path.dirname(workspace), 'unregistered project');
  await mkdir(external);
  await chat.step(page, 'Work offline outside the default workspace', async (meta) => {
    const source = { scene_id: meta.scene_id };
    const list = call('', 'portal_file_list', { path: external }, source);
    successful(await review(list, 'allow', /unregistered project/));
    const write = (args) => call('', 'portal_file_write', { path: 'note.txt', ...args }, source);
    successful(await silent(write({ create_only: true, content: 'first' })));
    const body = 'ordinary'.repeat(3000);
    successful(await silent(write({content:body})));
    assert.equal(await readFile(path.join(external, 'note.txt'), 'utf8'), body);
    successful(await silent(call('', 'portal_file_edit', {path:'note.txt',old_text:body,new_text:'first'}, source)));
    successful(await silent(write({ append: true, content: ' second' })));
    successful(await silent(run(source, 'echo ready>build.txt')));
    successful(await silent(call('', 'portal_search', { path: '.', pattern: 'second' }, source)));
    assert.equal(await readFile(path.join(external, 'note.txt'), 'utf8'), 'first second');
    assert.equal((await readFile(path.join(external, 'build.txt'), 'utf8')).trim(), 'ready');
    await assert.rejects(access(path.join(workspace, 'build.txt')), { code: 'ENOENT' });
  });
  const folder = path.join(external, 'source files');
  await mkdir(folder);
  const child = path.join(folder, 'data.txt');
  await writeFile(child, 'example');
  await chat.step(page, 'Build "' + external + '"', async (meta) => {
    const source = { scene_id: meta.scene_id };
    const read = call('', 'portal_file_read', { path: child }, source);
    successful(await review(read, 'allow', /^(?![\s\S]*(?:data\.txt|portal_file_read))[\s\S]*unregistered project/));
    successful(await silent(call('', 'portal_file_list', { path: external }, source)));
    successful(await silent(run(source, 'echo built>done.txt', folder)));
    assert.equal((await readFile(path.join(folder, 'done.txt'), 'utf8')).trim(), 'built');
  });
  await chat.step(page, 'Read "' + child + '"', async (meta) => {
    const read = call('', 'portal_file_read', { path: child }, { scene_id: meta.scene_id });
    await dialog.waitFor();
    assert(await dialog.locator('[data-approval-action=allow-options]').isVisible());
    assert.match(await dialog.innerText(), /data\.txt/);
    await click('deny');
    assert((await read).result.isError);
    await dialog.waitFor({state:'hidden'});
  });
  console.log('PASS folder named in the message covers a first nested file, not an individual file request');
  await chat.step(page, 'Decline the next message', async (meta) => {
    const source = { scene_id: meta.scene_id };
    assert((await review(run(source, 'echo no>declined.txt'), 'deny', /离线工作/)).result.isError);
    assert(
      (await silent(call('', 'portal_file_read', { path: 'input.txt' }, source))).result.isError,
    );
    await assert.rejects(access(path.join(workspace, 'declined.txt')), { code: 'ENOENT' });
  });
  await chat.step(page, 'Work in the selected folder', async (meta) => {
    const source = { scene_id: meta.scene_id };
    successful(await review(run(source, 'echo ready>ready.txt'), 'always', /在此目录离线工作/));
    assert.match(await readFile(path.join(workspace, 'ready.txt'), 'utf8'), /ready/);
    successful(
      await silent(
        call(
          '',
          'portal_file_write',
          { path: 'note.txt', content: 'new', create_only: true },
          source,
        ),
      ),
    );
    assert.equal(await readFile(path.join(workspace, 'note.txt'), 'utf8'), 'new');
    successful(await silent(call('', 'portal_file_read', { path: 'note.txt' }, source)));
    successful(
      await silent(
        call(
          '',
          'portal_file_write',
          { path: 'nested/note.txt', content: 'inside', create_only: true },
          source,
        ),
      ),
    );
    successful(await silent(call('', 'portal_file_read', { path: 'nested/note.txt' }, source)));
    assert.equal(await readFile(path.join(nested, 'note.txt'), 'utf8'), 'inside');
    successful(await silent(run(source, 'echo second>second.txt', '.')));
    assert.match(await readFile(path.join(workspace, 'second.txt'), 'utf8'), /second/);
    const before = prompts();
    const rounds = Array.from({ length: 20 }, (_, index) => 'part-' + index + '-ok');
    for (const label of rounds)
      successful(await silent(run(source, 'echo ' + label + '>>progress.txt')));
    assert.deepEqual(
      (await readFile(path.join(workspace, 'progress.txt'), 'utf8')).trim().split(/\s+/),
      rounds,
    );
    assert.equal(prompts(), before);
    console.log(
      'PASS 20 distinct offline commands, persisted output in order, no additional prompt',
    );
    successful(await silent(run(source, 'echo inside>nested.txt', nested)));
    assert.equal((await readFile(path.join(nested, 'nested.txt'), 'utf8')).trim(), 'inside');
    assert(
      (await review(run(source, 'echo no>outside.txt', external), 'deny', /unregistered project/))
        .result.isError,
    );
    await assert.rejects(access(path.join(external, 'outside.txt')));
  });
  console.log(
    'PASS one offline grant across commands, nested folders and files; outside project asks',
  );
  page = await restart();
  dialog = page.locator('#tool-approval-dialog[open]');
  const offline = (await saved()).find((g) => g.operation === 'sandbox');
  assert(offline);
  await chat.step(page, 'Continue work', async (meta) => {
    const local = { scene_id: meta.scene_id };
    successful(await review(run(local, 'echo resumed>resumed.txt'), 'allow', /允许此任务使用已授权的目录吗/));
    successful(await silent(call('', 'portal_file_read', { path: 'resumed.txt' }, local)));
    assert.match(await readFile(path.join(workspace, 'resumed.txt'), 'utf8'), /resumed/);
    await page.locator('#options-trigger').click();
    await page.locator('#client-settings-button').click();
    await page.getByRole('tab', { name: '权限', exact: true }).click();
    const panel = page.locator('#settings-panel-permissions');
    const row = panel.getByText('在此目录离线工作', { exact: true }).locator('../..');
    await row.getByRole('button', { name: '撤销', exact: true }).click();
    await row.waitFor({ state: 'hidden' });
    await page.locator('#close-client-settings').click();
    assert(!(await saved()).some((g) => g.id === offline.id));
    assert((await review(run(meta, 'echo no>blocked.txt'), 'deny', /离线工作/)).result.isError);
    await assert.rejects(access(path.join(workspace, 'blocked.txt')));
  });
  console.log('PASS persisted offline scope across restart and revocation before next command');
  await chat.step(page, 'Start from a file read', async (meta) => {
    successful(
      await review(call('', 'portal_file_read', { path: 'note.txt' }, meta), 'always', /离线工作/),
    );
    successful(await silent(call('', 'portal_file_list', { path: '.' }, meta)));
    successful(await silent(call('', 'portal_search', { path: '.', pattern: 'part-19-ok' }, meta)));
    successful(
      await silent(
        call('', 'portal_file_write', { path: 'note.txt', append: true, content: ' data' }, meta),
      ),
    );
    assert.equal(await readFile(path.join(workspace, 'note.txt'), 'utf8'), 'new data');
    const windows = process.platform === 'win32';
    const script = windows ? 'check.cmd' : 'check.sh';
    successful(
      await silent(
        call(
          '',
          'portal_file_write',
          {
            path: script,
            create_only: true,
            content: 'echo script-result>checked.txt\n',
          },
          meta,
        ),
      ),
    );
    successful(await silent(run(meta, windows ? script : 'sh ' + script)));
    assert.equal(
      (await readFile(path.join(workspace, 'checked.txt'), 'utf8')).trim(),
      'script-result',
    );
  });
  console.log(
    'PASS one grant from an internal read covers list, search, append, create and offline script execution',
  );
}
