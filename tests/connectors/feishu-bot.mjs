// Exercise the real React UI against Home's current-account lifecycle contract.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const server = spawn(process.execPath, ['tests/app/workspace-layout.mjs'], {
  env: { ...process.env, PORTAL_LAYOUT_PREVIEW: '1', PORTAL_LAYOUT_PORT: '0' },
  stdio: ['ignore', 'pipe', 'inherit'],
});
let browser, page;
const errors = [];
try {
  const origin = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Preview startup timed out')), 60000);
    let output = '';
    server.stdout.on('data', (data) => {
      output += data;
      const match = output.match(/Layout preview: (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) {
        clearTimeout(timeout);
        resolve(match[1]);
      }
    });
    server.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Preview exited: ${code}`));
    });
  });
  browser = await chromium.launch({
    channel:
      process.env.PORTAL_TEST_BROWSER_CHANNEL ||
      (process.platform === 'win32' ? 'msedge' : 'chrome'),
    headless: true,
  });
  page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  page.setDefaultTimeout(10000);

  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(origin);
  await page.evaluate(() => {
    const f = (window.connectorFixture = { opened: [] });
    f.bot = 'connected';
    f.appId = 'cli_test847';
    f.botWrites = [];
    f.settings = {
      private_chat: true,
      group_mention: true,
      allow_other_mentions: false,
      owner_verified: false,
      proactive: false,
    };
    window.open = (url) => {
      f.opened.push(url);
      return null;
    };
    const fetchResource = window.fetch;
    window.fetch = async (url, options) => {
      if (url !== 'beings://desktop/v1/me/feishu-bot') return fetchResource(url, options);
      let output;
      if (options.method === 'PUT') {
        const body = JSON.parse(options.body);
        if (body.expected_being_id !== 'dev-test') throw Error('unexpected target');
        f.botWrites.push(body.action);
        if (body.action.tool) {
          const { channel_id, command } = body.action.tool;
          if (channel_id !== f.tools.channel_id) throw Error('wrong channel');
          if (command.install) {
            if (f.failInstall)
              return Response.json({ error: { code: 'unavailable' } }, { status: 503 });
            f.tools.installation_id = '00000000-0000-4000-8000-000000000002';
            f.kitTools = [
              'list_chats',
              'create_document',
              'delete_record',
              'list_messages',
              'get_message',
            ].map((name, index) => ({
              component_id: 'main',
              connection_id: channel_id,
              action: 'feishu_app_bot.' + name,
              export: name,
              read_only: index !== 1 && index !== 2,
              enabled: index !== 1 && index !== 2,
              available: index !== 1 && index !== 2,
              account_authorized: true,
              description: name,
              contract_digest: 'digest',
              revision: 0,
            }));
          }
          if (command.set)
            f.tools.items.find((i) => i.tool === command.set.tool).enabled = command.set.enabled;
          if (command.read?.tool === 'list_chats')
            output = { data: { items: [{ chat_id: 'oc_test', name: 'Fixture chat' }] } };
          if (command.read?.tool === 'list_messages' && command.read.target === 'oc_test')
            output = {
              data: {
                items: [{ message_id: 'om_id', body: { content: '{"text":"Fixture history"}' } }],
              },
            };
          if (command.read?.tool === 'get_message')
            return Response.json(
              { error: { code: 'feishu_bot_permission_denied' } },
              { status: 403 },
            );
        }
        if (body.action.configure) {
          const { setting, enabled } = body.action.configure;
          if (setting === 'pair_owner') {
            f.settings.pairing_code = 'a'.repeat(32);
            f.settings.pairing_receipt = (f.settings.owner_verified ? 'c' : 'b').repeat(32);
          } else f.settings[setting] = enabled;
        }
        if (body.action === 'begin' && f.failStart) {
          f.failStart = false;
          return Response.json({ error: { code: 'feishu_gateway_unavailable' } }, { status: 502 });
        }
        if (body.action === 'begin') {
          return Response.json({
            being_id: 'dev-test',
            state: 'pending',
            verification_url: 'https://accounts.feishu.cn/confirm?fixture=1',
          });
        }
        f.bot = body.action === 'disable' ? 'disabled' : 'connected';
      }
      if (f.bot === 'unknown')
        return Response.json({ error: 'dependency_unavailable' }, { status: 503 });
      return Response.json({
        being_id: 'dev-test',
        state: f.bot,
        settings: f.settings,
        app_id: f.appId,
        tools: f.tools ? { ...f.tools, output } : undefined,
      });
    };
    const kit = {
      name: 'Feishu',
      release_id: 'Feishu',
      kit_id: 'example/feishu',
      version: '1.2.2',
      category: '生产力',
      requires_accounts: true,
      account_providers: ['feishu'],
      availability: 'listed',
      installation_ids: [],
    };
    window.fixtureApp.api.copyText = async (text) => {
      f.copied = text;
    };
    window.fixtureApp.api.home = {
      state: async () => ({ authenticated: true }),
      subscribe: () => () => {},
      bounds: async () => {},
      connectors: {
        tools: async (id) => (id === f.tools.installation_id ? structuredClone(f.kitTools) : []),
        setTool: async (id, change) => {
          const tool = f.kitTools.find((item) => item.export === change.export);
          if (
            id !== f.tools.installation_id ||
            tool.connection_id !== change.connection_id ||
            tool.revision !== change.expected_revision ||
            (!tool.read_only && change.enabled && !change.confirm_write)
          )
            throw Error();
          return structuredClone(
            Object.assign(tool, {
              revision: tool.revision + 1,
              enabled: change.enabled,
              available: change.enabled,
            }),
          );
        },
        catalog: async () => ({ enabled: true, items: [kit], next_after: null }),
        installations: async () => ({ items: [], next_after: null }),
        detail: async () => ({
          name: 'Feishu',
          skills: [],
          accounts: [],
          methods: [{ method: 'oauth2', fields: [] }],
        }),
        connect: async () => f.opened.push('oauth'),
      },
      connectorResources: {
        context: async () => ({ session: 1, endpoint: 'test', account: 'fixture' }),
        access: async () => 'fixture',
      },
    };
    window.fixtureApp.openAppSettings();
  });
  const settings = page.locator('#settings-panel-apps');
  const button = (name) => settings.getByRole('button', { name, exact: true });
  const botCard = settings
    .locator('article.connector-card.is-clickable')
    .filter({ hasText: '飞书' });
  await botCard.getByText('机器人在线', { exact: true }).waitFor();
  const action = botCard.locator('button.connector-card-action[data-icon-only="true"]');
  await action.locator('.connector-line-icon').waitFor();
  await action.click();
  await settings.getByText('机器人在线').waitFor();
  await settings.getByText(/连接我的飞书账号.*暂未开放/).waitFor();
  assert.equal(await settings.getByText('Feishu', { exact: true }).count(), 0);
  await button('打开飞书会话').click();
  assert.deepEqual(await page.evaluate(() => connectorFixture.opened.splice(0)), [
    'https://applink.feishu.cn/client/bot/open?appId=cli_test847',
  ]);
  await page.evaluate(() => {
    connectorFixture.appId = 'cli_test&redirect=evil';
  });
  await button('刷新机器人状态').click();
  await settings.getByText('暂时无法核实机器人状态，请刷新后再试。').waitFor();
  assert.equal(await button('打开飞书会话').count(), 0);
  await page.evaluate(() => {
    connectorFixture.appId = undefined;
  });
  await button('刷新机器人状态').click();
  await settings.getByText('机器人在线').waitFor();
  assert.equal(await settings.locator('[name=app_secret]').count(), 0);
  await button('停用机器人').click();
  await settings.locator('form').getByText('取消').click();
  assert.deepEqual(await page.evaluate(() => connectorFixture.botWrites), []);
  await button('停用机器人').click();
  await settings.locator('form').getByText('停用机器人').click();
  await button('恢复机器人').click();
  await settings.getByText('机器人在线').waitFor();
  assert.deepEqual(await page.evaluate(() => connectorFixture.botWrites), ['disable', 'resume']);
  await page.evaluate(() => {
    connectorFixture.bot = 'unknown';
  });
  await button('刷新机器人状态').click();
  await settings.getByText('暂时无法核实机器人状态，请刷新后再试。').waitFor();
  assert.equal(await button('接入机器人').count(), 0);
  assert.equal(await button('连接').count(), 0);
  await page.evaluate(() => {
    connectorFixture.bot = 'not_connected';
  });
  await button('刷新机器人状态').click();
  await page.evaluate(() => {
    connectorFixture.bot = 'expired';
  });
  await button('刷新机器人状态').click();
  await settings.getByText(/已创建的应用无需重新申请/).waitFor();
  page.once('dialog', (dialog) => dialog.dismiss());
  await button('创建新的飞书应用').click();
  assert.equal(await page.evaluate(() => connectorFixture.botWrites.length), 2);
  await button('接入已有飞书应用').click();
  await settings.locator('[name=app_id]').fill('cli_fixture');
  await settings.locator('[name=app_secret]').fill('fixture-only');
  await settings.locator('form').getByText('接入机器人').click();
  await settings.getByText('机器人在线').waitFor();
  assert.deepEqual(await page.evaluate(() => connectorFixture.opened), []);
  assert.deepEqual(await page.evaluate(() => connectorFixture.botWrites[2]), {
    connect: { app_id: 'cli_fixture', app_secret: 'fixture-only' },
  });
  assert.equal(await settings.locator('[name=app_secret]').count(), 0);
  assert(await settings.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await page.evaluate(() => {
    connectorFixture.bot = 'not_connected';
  });
  await button('刷新机器人状态').click();
  await page.evaluate(() => {
    connectorFixture.failStart = true;
  });
  page.once('dialog', (dialog) => dialog.accept());
  await button('创建新的飞书应用').click();
  await settings.getByText(/机器人接入服务暂时不可用/).waitFor();
  assert.equal(await button('连接').count(), 0);
  await button('刷新机器人状态').click();
  page.once('dialog', (dialog) => dialog.accept());
  await button('创建新的飞书应用').click();
  await settings.getByText('等待飞书确认').waitFor();
  await settings.getByText('机器人在线').waitFor({ timeout: 20000 });
  assert.deepEqual(await page.evaluate(() => connectorFixture.opened), [
    'https://accounts.feishu.cn/confirm?fixture=1',
  ]);
  assert.deepEqual(await page.evaluate(() => connectorFixture.botWrites.slice(-2)), [
    'begin',
    'poll',
  ]);
  await page.evaluate(() => {
    connectorFixture.appId = 'cli_test847';
  });
  await button('刷新机器人状态').click();
  await button('打开飞书会话').waitFor();
  const switches = settings.getByRole('switch');
  const states = () => switches.evaluateAll((inputs) => inputs.map((input) => input.checked));
  assert.deepEqual(await states(), [true, true, false, false]);
  const guests = settings.getByRole('switch', { name: '允许其他人 @ 我的机器人' });
  await guests.click();
  const warning = page.getByRole('dialog', { name: '允许其他群成员使用你的机器人？' });
  await warning.getByRole('button', { name: '取消' }).click();
  assert.equal(await guests.isChecked(), false);
  await guests.click();
  await warning.getByRole('button', { name: '确认开启' }).click();
  await settings.getByText('机器人在线').waitFor();
  assert.equal(await guests.isChecked(), true);
  assert.equal(await button('验证本人身份').count(), 0);
  await switches.nth(1).click();
  await guests.waitFor({ state: 'detached' });
  await switches.nth(1).click();
  await guests.waitFor();
  assert.equal(await guests.isChecked(), true);
  await guests.click();
  await button('验证本人身份').click();
  const verify = page.getByRole('dialog', { name: '验证飞书身份' });
  await verify.getByRole('button', { name: '复制并打开飞书' }).click();
  assert.equal(await page.evaluate(() => connectorFixture.copied), '/pair-being ' + 'a'.repeat(32));
  assert.equal(
    await page.evaluate(() => connectorFixture.opened.at(-1)),
    'https://applink.feishu.cn/client/bot/open?appId=cli_test847',
  );
  await page.evaluate(() => {
    connectorFixture.settings.owner_verified = true;
    delete connectorFixture.settings.pairing_code;
  });
  await verify.waitFor({ state: 'hidden' });
  await button('重新验证').click();
  await verify.waitFor();
  await page.evaluate(() => {
    connectorFixture.settings.pairing_receipt = 'b'.repeat(32);
  });
  await page.waitForTimeout(2500);
  assert.equal(await verify.isVisible(), true);
  await page.evaluate(() => {
    const now = Date.now();
    Date.now = () => now + 301000;
  });
  await verify.getByRole('button', { name: '重新生成指令' }).click();
  await verify.getByRole('button', { name: '复制并打开飞书' }).waitFor();
  await verify.getByRole('button', { name: '关闭' }).click();
  for (const i of [0, 1, 2]) {
    await switches.nth(i).click();
    await settings.getByText('机器人在线').waitFor();
  }
  await button('刷新机器人状态').click();
  await settings.getByText('机器人在线').waitFor();
  assert.deepEqual(await states(), [false, false, true]);
  assert.deepEqual(await page.evaluate(() => connectorFixture.botWrites.slice(-3)), [
    { configure: { setting: 'private_chat', enabled: false } },
    { configure: { setting: 'group_mention', enabled: false } },
    { configure: { setting: 'proactive', enabled: true } },
  ]);
  await page.evaluate(() => {
    connectorFixture.failInstall = true;
    connectorFixture.tools = {
      installation_id: null,
      channel_id: '00000000-0000-4000-8000-000000000001',
      items: [
        'list_chats',
        'search_chats',
        'list_messages',
        'get_message',
        'get_wiki_node',
        'fetch_document',
      ].map((tool) => ({ tool, enabled: true })),
    };
  });
  await button('刷新机器人状态').click();
  await settings.getByText(/暂时无法加载机器人工具/).waitFor();
  assert.equal(await settings.getByText('机器人在线').count(), 1);
  assert.equal(await button('查询机器人加入的群').count(), 0);
  await page.evaluate(() => {
    connectorFixture.failInstall = false;
  });
  await button('刷新机器人状态').click();
  await button('查询机器人加入的群').click();
  await settings.getByText('Fixture chat').waitFor();
  await button('查看群消息').click();
  await settings.getByText('Fixture history').waitFor();
  const toggle = settings.getByRole('switch', { name: 'feishu_app_bot.list_messages' });
  await toggle.click();
  await settings.getByText('机器人在线').waitFor();
  assert(!(await toggle.isChecked()));
  assert(await button('读取群历史消息').isDisabled());
  assert.equal(await settings.getByText('Fixture history').count(), 0);
  await button('刷新机器人状态').click();
  await settings.getByText('机器人在线').waitFor();
  assert(!(await toggle.isChecked()));
  await toggle.click();
  await button('获取单条消息').click();
  await settings.getByPlaceholder('消息 ID（om_…）').fill('om_id');
  await button('执行查询').click();
  await settings.getByText(/飞书拒绝了读取/).waitFor();
  assert.equal(await settings.getByText('机器人在线').count(), 1);
  assert(await settings.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  assert.equal(await button('启用完整机器人工具列表').count(), 0);
  const write = settings.getByRole('switch', { name: 'feishu_app_bot.create_document' });
  await write.waitFor();
  assert(!(await write.isChecked()));
  assert(
    !(await settings.getByRole('switch', { name: 'feishu_app_bot.delete_record' }).isChecked()),
  );
  page.once('dialog', (dialog) => dialog.accept());
  await write.click();
  await page.waitForFunction(() => connectorFixture.kitTools[1].enabled);
  await button('刷新机器人状态').click();
  await write.waitFor();
  assert(await write.isChecked());
  await button('查询机器人加入的群').click();
  await settings.getByText('Fixture chat').waitFor();
  assert.equal(
    await page.evaluate(
      () => connectorFixture.botWrites.filter((a) => a.tool?.command.install).length,
    ),
    2,
  );
  assert.deepEqual(errors, []);
  console.log('PASS Feishu Bot reuse, disable, resume and initial setup without OAuth');
} catch (error) {
  if (page) console.error((await page.locator('body').innerText()).slice(-450), errors);
  throw error;
} finally {
  await browser?.close();
  server.kill();
}
