import { mkdir, writeFile, readFile, access } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { verifyCommandStopRecovery } from './command-stop-recovery.mjs';
import { clickWhenPointerReady } from '../support/desktop.mjs';

export async function toolProfile(directory, workspace) {
  const kitRoot = path.join(directory, '安装目录');
  const tools = path.join(workspace, 'tools');
  await mkdir(tools, { recursive: true });
  const marker = path.join(directory, 'started');
  const source = `import readline from 'node:readline';
import {appendFileSync,writeFileSync} from 'node:fs';
const name=process.argv[2];
appendFileSync(${JSON.stringify(marker)},name+'\\n');
readline.createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);
 if(m.id==null)return;
 if(m.method==='tools/call')appendFileSync(${JSON.stringify(path.join(directory, 'calls'))},JSON.stringify(m.params)+'\\n');
 if(m.method==='tools/call' && m.params.arguments.hold) {
   writeFileSync(${JSON.stringify(path.join(directory, 'active-'))}+name,String(process.pid));
   setTimeout(()=>writeFileSync(${JSON.stringify(path.join(directory, 'late-'))}+name,'late'),3000);
   return;
 }
 const result=m.method==='initialize'?{protocolVersion:'2024-11-05',capabilities:{tools:{}},serverInfo:{name,version:'1'}}:
   m.method==='tools/list'?{tools:[{name,description:'Registered '+name,inputSchema:{type:'object'}}]}:
   {content:[{type:'text',text:'Result from '+name}]};
 process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n');
});`;
  for (const name of ['alpha', 'beta']) {
    const dir = path.join(kitRoot, name);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'server.mjs'), source);
    await writeFile(
      path.join(dir, 'manifest.json'),
      JSON.stringify({
        name,
        version: '1',
        eager: true,
        command: [process.execPath, 'server.mjs', 'ping'],
        tools: [
          { name: 'inspect', description: 'Inspect', params: { type: 'object' } },
          {
            name: 'ping',
            description: name + ' ping',
            params: {
              type: 'object',
              properties: { count: { type: 'integer' }, hold: { type: 'boolean' } },
            },
          },
        ],
      }),
    );
  }
  const script = path.join(tools, 'example.mjs');
  await writeFile(script, source);
  const mcp = ['delta', 'gamma']
    .map(
      (name) =>
        '[[servers]]\nname="' +
        name +
        '"\ncommand=' +
        JSON.stringify([process.execPath, script, name]) +
        '\nenv={TEST_CREDENTIAL="never-render-this"}\n',
    )
    .join('\n');
  await writeFile(path.join(tools, 'mcp.toml'), mcp);
  const config = path.join(directory, 'import.toml');
  await writeFile(
    config,
    'workspace = ' +
      JSON.stringify(workspace) +
      '\nkits_dir = ' +
      JSON.stringify(kitRoot.split(path.sep).join('/')) +
      '\nkits_enabled=false\n[tools]\ncustom_tools_enabled=false\n',
  );
  return config;
}

export async function verifyLocalTools({ page, directory, review, chat, call, list, restart, promptCount }) {
  const marker = path.join(directory, 'started');
  const inventory = (kind) =>
    page.evaluate((kind) => window.beings.localToolPermissions(kind), kind);
  const set = (item, enabled, tools) =>
    page.evaluate(
      ({ item, enabled, tools }) =>
        window.beings.setLocalToolEnabled(
          item.kind,
          item.choice.id,
          item.choice.revision,
          enabled,
          tools,
        ),
      { item, enabled, tools },
    );
  const lookup = async (kind, name) =>
    (await inventory(kind)).items.find((row) => row.name === name);
  const before = (await page.evaluate(() => window.beings.snapshot())).portal.pid;
  for (const kind of ['kit', 'custom']) {
    const result = await inventory(kind);
    assert.equal(result.items.length, 2);
    assert(result.items.every((row) => !row.choice.enabled));
    assert(!JSON.stringify(result).includes('never-render-this'));
  }
  const original = await lookup('kit', 'alpha');
  const installed = await page.evaluate(async () =>
    (await window.beings.localKits()).kits.map(({ name, version, directory }) => ({
      name,
      version,
      directory,
    })),
  );
  const checkInstallation = ({ name, version, directory }) =>
    assert.deepEqual(
      { name, version, directory },
      installed.find((kit) => kit.name === name),
    );
  checkInstallation(original);
  await page.locator('#options-trigger').click();
  await clickWhenPointerReady(page, page.locator('#client-settings-button'));
  await page.locator('#settings-tab-permissions').click();
  await page.getByRole('button', { name: '应用 · 本地' }).click();
  const panel = page.locator('#settings-panel-apps');
  for (const name of ['alpha', 'delta']) {
    const row = panel.locator('details').filter({ has: page.getByText(name, { exact: true }) });
    await row.locator('summary').first().click();
    const toggle = row.getByRole('switch');
    assert.equal(await toggle.isChecked(), false);
    assert.match(await row.textContent(), /允许 (?:fixture|Permission fixture) 使用此应用/);
    await toggle.click();
    await row.locator('input:checked:enabled').waitFor();
  }
  const kitRow = panel.locator('details').filter({ has: page.getByText('alpha', { exact: true }) });
  await kitRow.getByRole('button', { name: '已启用 2/2 个' }).click();
  const inspect = kitRow.getByRole('switch', { name: 'inspect', exact: true });
  await inspect.click();
  const enableAll = kitRow.getByRole('button', { name: '全部开启' });
  await enableAll.waitFor();
  assert(!(await list()).includes('alpha_inspect'));
  assert((await list()).includes('alpha_ping'));
  const prior = await lookup('kit', 'alpha');
  await assert.rejects(set(prior, true, ['inspect', 'absent']));
  assert.deepEqual(await lookup('kit', 'alpha'), prior);
  await enableAll.click();
  const confirmation = page.getByRole('dialog', { name: '开启本地工具' });
  await confirmation.getByRole('button', { name: '确认开启' }).click();
  await enableAll.waitFor({ state: 'hidden' });
  assert((await list()).includes('alpha_inspect'));
  await assert.rejects(set(prior, false, ['ping']));
  await inspect.click();
  await enableAll.waitFor();
  await page.screenshot({ path: 'test-results/local-tool-switches.png' });
  await page.locator('#close-client-settings').click();
  await assert.rejects(access(marker), { code: 'ENOENT' });
  await assert.rejects(set(original, false));
  assert.equal((await page.evaluate(() => window.beings.snapshot())).portal.pid, before);
  assert((await list()).includes('alpha_ping'));
  assert(!(await list()).includes('beta_ping'));
  await chat.step(page, 'disabled local operation', async (meta) => {
    const denied = await call('', 'alpha_inspect', {}, meta);
    assert.equal(denied.result.isError, true);
    assert.equal(await page.locator('#tool-approval-dialog[open]').count(), 0);
  });
  console.log('PASS packaged tool switches, batch enable, stale selection and direct call denied');
  await review('alpha_ping', {}, false);
  await assert.rejects(access(marker), { code: 'ENOENT' });
  const calls = async () =>
    (await readFile(path.join(directory, 'calls'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
  const modePicker = (card) => card.locator('footer').getByRole('combobox', { name: '访问模式' });
  const invoke = async (name, args = {}, description = 'Registered ' + name) => {
    const result = await review(name, args, true, false, async (dialog) => {
      const content = await dialog.innerText();
      assert.equal(await modePicker(dialog).inputValue(), 'standard');
      assert(content.includes(description), content);
      assert.match(content, /工作目录外.*联网/);
      assert.doesNotMatch(content, /"endpoint"|"isolation"|"scene"/);
      assert.equal(await dialog.locator('details[open]').count(), 1);
      assert.equal(await dialog.locator('[data-approval-action=deny]').innerText(), '拒绝');
      assert.equal(await dialog.locator('[data-approval-action=allow]').innerText(), '此任务内允许');
      assert(!content.includes('never-render-this'));
      assert(await dialog.locator('[data-approval-action=allow-options]').isVisible());
      if (args.count) {
        assert.match(content, /"count": 3/);
        await page.screenshot({ path: 'test-results/local-tool-combined.png' });
      }
    });
    assert.match(JSON.stringify(result), /Result from/);
  };
  await invoke('alpha_ping', { count: '3' }, 'alpha ping');
  assert.deepEqual(
    (await calls()).map((item) => item.arguments),
    [{ count: 3 }],
  );
  await review('portal_tools_reload', {}, true);
  assert.equal((await lookup('custom', 'delta')).available, true);
  assert(!(await list()).includes('gamma'));
  await invoke('delta');
  assert.deepEqual((await readFile(marker, 'utf8')).trim().split('\n'), ['ping', 'delta']);
  await chat.step(page, 'second request', async (meta) => {
    const reply = call('', 'alpha_ping', {}, meta);
    const dialog = page.locator('#tool-approval-dialog[open]');
    await dialog.waitFor();
    const updated = await set(await lookup('kit', 'alpha'), false);
    checkInstallation(updated.items.find((item) => item.name === 'alpha'));
    await set(await lookup('kit', 'alpha'), true);
    assert.equal((await reply).result.isError, true);
    await dialog.waitFor({ state: 'hidden' });
  });
  assert.deepEqual(
    (await calls()).map((item) => item.name),
    ['ping', 'delta'],
  );
  const waitFor = async (check, description) => {
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.fail(description);
  };
  const stopTool = async (kind, app, tool, name) => {
    await chat.step(page, 'hold ' + tool, async (meta) => {
      const pending = call('', tool, { hold: true }, meta);
      const dialog = page.locator('#tool-approval-dialog[open]');
      await dialog.locator('[data-approval-action=allow]').click();
      const active = path.join(directory, 'active-' + name);
      await waitFor(async () => Number(await readFile(active, 'utf8').catch(() => '')), tool);
      const pid = Number(await readFile(active, 'utf8'));
      process.kill(pid, 0);
      await set(await lookup(kind, app), false, kind === 'kit' ? [name] : undefined);
      const reply = await pending;
      assert.equal(reply.result.isError, true, JSON.stringify(reply));
      assert.match(JSON.stringify(reply), /after submission.*unconfirmed/i);
      await waitFor(() => {
        try {
          process.kill(pid, 0);
          return false;
        } catch (error) {
          assert.equal(error.code, 'ESRCH');
          return true;
        }
      }, 'Tool process did not exit');
      assert(!(await list()).includes(tool));
      console.log('PASS observed local process exit after revocation', kind, tool);
    });
  };
  await stopTool('kit', 'alpha', 'alpha_ping', 'ping');
  await stopTool('custom', 'delta', 'delta', 'delta');
  await set(await lookup('custom', 'gamma'), true);
  await review('portal_tools_reload', {}, true);
  await review('portal_kits_reload', {}, true);
  assert(!(await list()).includes('alpha_ping'));
  const paused = await lookup('kit', 'alpha');
  assert(paused.choice.enabled);
  assert(paused.tools.every((tool) => !tool.enabled));
  await set(paused, true, ['ping']);
  assert((await list()).includes('alpha_ping'));
  assert(!(await list()).includes('alpha_inspect'));
  assert(!(await list()).includes('delta'));
  await invoke('gamma');

  const operationCard = page.locator('#tool-approval-dialog[open]');
  const action = (name) => operationCard.locator('[data-approval-action=' + name + ']');
  const invokeKit = (meta, count) => call('', 'alpha_ping', { count }, meta);
  const successful = async (reply) => {
    const result = await reply;
    assert.match(JSON.stringify(result), /Result from ping/);
  };
  const picker = modePicker(operationCard);
  const risk = page.locator('#access-mode-confirm[open]');
  const mode = () => page.evaluate(() => window.beings.accessMode());
  const pendingId = () => page.evaluate(async () => (await window.beings.toolApprovalPending())?.id);
  const enableFull = async () => {
    await picker.selectOption('full');
    await risk.locator('[data-access=enable]').click();
    await risk.waitFor({ state: 'hidden' });
    assert.equal((await mode()).full, true);
    assert.equal(await picker.inputValue(), 'full');
  };
  const restoreStandard = async () => {
    await picker.selectOption('standard');
    await page.getByText(/已恢复标准访问/).waitFor();
    await page.keyboard.press('Escape');
    assert.equal((await mode()).full, false);
    assert.equal(await picker.inputValue(), 'standard');
  };
  const message = '【新消息来自 scene「Test · ID: hidden-scene」】\n\nCheck installed tools';
  await chat.step(page, message, async ({ scene_id }) => {
    const before = promptCount();
    const manual = { scene_id };
    const first = invokeKit(manual, '7');
    await Promise.race([operationCard.waitFor(), first.then(reply => assert.fail(JSON.stringify(reply)))]);
    const text = await operationCard.innerText();
    assert.match(text, /Check installed tools/);
    assert.match(text, /alpha_ping/);
    assert.doesNotMatch(text, /hidden-scene|允许本轮|允许一次|当前这一次/);
    assert.equal(await action('deny').innerText(), '拒绝');
    assert.equal(await action('allow').innerText(), '此任务内允许');
    const original = await pendingId();
    const prior = (await calls()).length;
    assert(original);
    assert.deepEqual(await picker.locator('option').allTextContents(), ['标准访问', '完全访问']);
    assert((await picker.boundingBox()).x < (await action('deny').boundingBox()).x);
    await picker.selectOption('full');
    await risk.getByRole('button', { name: '取消' }).click();
    assert.equal((await mode()).full, false);
    await enableFull();
    assert.equal(await pendingId(), original);
    assert.equal((await calls()).length, prior);
    await restoreStandard();
    assert.equal(await pendingId(), original);
    assert.equal((await calls()).length, prior);
    console.log('PASS Kit mode menu shares settings, cancel and both mode changes preserve the pending decision');
    await action('allow-options').click();
    assert.deepEqual(await operationCard.getByRole('menuitem').allInnerTexts(), ['此任务内允许','始终允许']);
    await operationCard.getByRole('menuitem', { name: '此任务内允许' }).click();
    await successful(first);
    await successful(invokeKit(manual, 7));
    assert.equal(promptCount() - before, 1);
    const changed = invokeKit(manual, 8);
    await enableFull();
    await action('deny').click();
    assert.equal((await changed).result.isError, true);
    assert.equal((await invokeKit(manual, 8)).result.isError, true);
    assert.equal(promptCount() - before, 2);
  });
  const countSevens = async () => (await calls()).filter(item => item.arguments.count === 7).length;
  assert.equal(await countSevens(), 2);
  const nameField = operationCard.getByRole('textbox', { name: /授权名称/ });
  let firstLabel;
  await chat.step(page, 'Remember this operation', async meta => {
    const pending = invokeKit(meta, 7);
    assert.equal(await picker.inputValue(), 'full');
    await restoreStandard();
    await action('allow-options').click();
    await action('review-always').click();
    await action('always').waitFor();
    firstLabel = await nameField.getAttribute('placeholder');
    assert(firstLabel);
    assert.equal(await modePicker(operationCard).count(), 0);
    assert.match(await operationCard.innerText(), /可在「设置 → 权限」中单独撤销/);
    assert.equal(await countSevens(), 2);
    await action('always').click();
    await successful(pending);
  });
  const savedCall = () => chat.step(page, 'Reuse the saved choice', async meta => {
    const before = promptCount();
    await successful(invokeKit(meta, 7));
    assert.equal(promptCount(), before);
  });
  await savedCall();
  assert.equal(await countSevens(), 4);
  console.log('PASS one combined Kit card without RPC association, task expiry, normalized inputs, refusal and explicit save');
  await chat.step(page, 'disabled tool', async (meta) => {
    const result = await call('', 'delta', {}, meta);
    assert.equal(result.result.isError, true);
    assert.equal(await page.locator('#tool-approval-dialog[open]').count(), 0);
  });
  const commands = async (allowExec) => {
    const snapshot = await page.evaluate(async (allowExec) => {
      const { settings } = await window.beings.snapshot();
      return window.beings.save({ ...settings, allowExec });
    }, allowExec);
    assert.equal(snapshot.settings.allowExec, allowExec);
    assert.equal(snapshot.portal.pid, before);
  };
  await review(
    'portal_exec',
    {
      command:
        "node -e \"console.log('READY');setTimeout(()=>require('fs').writeFileSync('late.txt','late'),15000)\"",
      background: true,
    },
    true,
    false,
    undefined,
    async (running, meta) => {
      const { session_id } = JSON.parse(running.result.content[0].text);

      const session = async (action, args = {}) => {
        const reply = await call('', 'portal_process', { action, session_id, ...args }, meta);
        assert(!reply.result.isError, JSON.stringify(reply));
        return reply.result;
      };
      const read = async (action, args) =>
        JSON.parse((await session(action, args)).content[0].text);
      let ready;
      const deadline = Date.now() + 60000;
      do {
        ready = await read('poll', { timeout_ms: 10000 });
      } while (!ready.output && ready.status.kind === 'running' && Date.now() < deadline);
      assert.match(ready.output, /READY/, JSON.stringify(ready));
      assert.equal(ready.status.kind, 'running');
      await chat.step(page, 'pending commands', async (meta) => {
        const prompt = call('echo pending>pending.txt', 'portal_exec', undefined, meta);
        const dialog = page.locator('#tool-approval-dialog[open]');
        await dialog.waitFor();
        const queued = call('echo queued>queued.txt', 'portal_exec', undefined, meta);
        await commands(false);
        for (const pending of [prompt, queued]) assert.equal((await pending).result.isError, true);
        await dialog.waitFor({ state: 'hidden' });
      });
      const tools = await list();
      assert(!tools.includes('portal_exec'));
      for (const tool of ['portal_work', 'portal_client', 'portal_process'])
        assert(tools.includes(tool), tool);
      const help = await call('', 'portal_client', { operation: '/help' }, meta);
      const available = JSON.parse(help.result.content[0].text).built_in_tools;
      assert(available.includes('portal_work') && !available.includes('portal_exec'));
      assert.equal((await call('@plugins', 'portal_exec', undefined, meta)).result.isError, true);
      assert((await read('list')).sessions.some((row) => row.session_id === session_id));
      assert.equal(
        (await call('', 'portal_process', { action: 'write', session_id, data: 'x' }, meta)).result
          .isError,
        true,
      );
      assert.equal(
        (await call('echo off>off.txt', 'portal_exec', undefined, meta)).result.isError,
        true,
      );
      await waitFor(
        async () => (await read('log')).status.kind === 'exited',
        'Background command still running',
      );
      assert.equal((await session('kill')).status, 'stopped');
      await commands(true);
      assert((await list()).includes('portal_exec'));
      console.log(
        'PASS command revoke, pending and queued denial, observed exit, list/log/kill and same PID',
      );
    },
  );
  const { workspace } = (await page.evaluate(() => window.beings.snapshot())).settings;
  await chat.step(page, 'stop active foreground command', async (meta) => {
    const pending = call(
      "node -e \"const fs=require('fs');fs.writeFileSync('entered.txt','submitted');setTimeout(()=>fs.writeFileSync('continued.txt','late'),3000)\"",
      'portal_exec',
      undefined,
      meta,
    );
    await page.locator('#tool-approval-dialog[open] [data-approval-action=allow]').click();
    await waitFor(
      async () =>
        (await readFile(path.join(workspace, 'entered.txt'), 'utf8').catch(() => '')) ===
        'submitted',
      'Foreground command did not start',
    );
    await commands(false);
    const reply = await pending;
    assert.equal(reply.result.isError, true, JSON.stringify(reply));
    assert.match(JSON.stringify(reply), /local process exited.*Earlier changes may remain/);
    console.log('PASS foreground process exited with prior effect retained');
  });
  await commands(true);
  await verifyCommandStopRecovery({ page, directory, commands, list });
  await chat.step(page, 'Read task help with command execution disabled', async (meta) => {
    const reply = await call('', 'portal_work', { operation: 'task.get.help' }, meta);
    assert.equal(JSON.parse(reply.result.content[0].text).actions[0].operation, 'task.get');
  });
  await chat.step(page, 'Remember a second operation', async meta => {
    const pending = invokeKit(meta, 8);
    await action('allow-options').click();
    await action('review-always').click();
    await nameField.fill('第二份报告');
    await action('always').click();
    await successful(pending);
  });
  const starts = await readFile(marker, 'utf8');
  await restart();
  assert.equal((await lookup('kit', 'alpha')).choice.enabled, true);
  assert((await list()).includes('alpha_ping'));
  assert(!(await list()).includes('alpha_inspect'));
  assert.equal(
    (await lookup('kit', 'alpha')).tools.find((tool) => tool.name === 'inspect').enabled,
    false,
  );
  assert.equal((await lookup('kit', 'beta')).choice.enabled, false);
  assert.equal((await lookup('custom', 'gamma')).choice.enabled, true);
  assert.equal((await lookup('custom', 'delta')).choice.enabled, false);
  assert.equal((await lookup('custom', 'gamma')).available, false);
  assert.equal(await readFile(marker, 'utf8'), starts);
  await page.locator('#options-trigger').click();
  await clickWhenPointerReady(page, page.locator('#client-settings-button'));
  await page.locator('#settings-tab-permissions').click();
  const operations = page.locator('#settings-panel-permissions').getByText('alpha_ping', { exact: true });
  await operations.nth(1).waitFor();
  assert.equal(await operations.count(), 2);
  const grantsPanel = page.locator('#settings-panel-permissions');
  await grantsPanel.getByText(firstLabel, { exact: true }).waitFor();
  await grantsPanel.getByText('第二份报告', { exact: true }).waitFor();
  await grantsPanel.getByRole('button', { name: '撤销「第二份报告」', exact: true }).click();
  await operations.nth(1).waitFor({state:'detached'});
  await operations.first().waitFor();
  assert.equal(await operations.count(), 1);
  await page.locator('#close-client-settings').click();
  await review('alpha_ping', { count: 8 }, false);
  await savedCall();
  assert.equal(await countSevens(), 5);
  console.log('PASS single-operation revocation in Settings after engine restart, peer operation retained');
  await set(await lookup('kit', 'alpha'), false, ['ping']);
  await set(await lookup('kit', 'alpha'), true, ['ping']);
  await review('alpha_ping', { count: 7 }, false);
  assert.equal(await countSevens(), 5);
  console.log('PASS persisted approval across restart, disabled tool invalidates saved approval');
  for (const name of ['ping', 'delta'])
    await assert.rejects(access(path.join(directory, 'late-' + name)), { code: 'ENOENT' });
  assert(!(await list()).includes('portal_exec'));
  assert.equal(await readFile(path.join(workspace, 'entered.txt'), 'utf8'), 'submitted');
  for (const name of ['pending', 'queued', 'off', 'late', 'continued'])
    await assert.rejects(access(path.join(workspace, name + '.txt')), { code: 'ENOENT' });
  console.log(
    'PASS packaged local tools: legacy migration, independent switches, cold inventory, real Kit and custom MCP calls, pending approval invalidation, restart and no automatic replay.',
  );
}
