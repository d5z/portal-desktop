// Standalone component test. No live account, Feishu launch or application server.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { compile } from 'sass';

const connectorStyles = compile('desktop/renderer/app/styles/settings/_connectors.scss').css;
const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
      import {createRoot} from 'react-dom/client';
      import {FeishuDetail} from './desktop/renderer/connectors/components/feishu-detail';
      import {t} from './desktop/renderer/locales/home';
      import {homeConnectorResources} from './desktop/renderer/shared/services/home-connector-resources';
      import {createFeishuClient} from './web/feishu';
      import {validFeishuRequest} from './desktop/shared/home/feishu';
      const root = createRoot(document.querySelector('main'));
      const context = {endpoint:'fixture', account:'user', session:1};
      const connection = {endpoint:'fixture',beingId:'chat',portalAccount:{
        portal:{api:location.origin+'/',clientId:'fixture'},user:'user'
      }};
      const client = window.desktop
        ? {resources:homeConnectorResources({context:async()=>context,access:async()=>'fixture'}),api:{}}
        : createFeishuClient(connection,'user','profile',1,new AbortController().signal);
      window.show = () => root.render(<FeishuDetail kit={{name:t('feishuName')}} {...client}/>);
      window.leave = () => root.render(null);
      window.reads = window.lookups = 0;
      window.writes = [];
      window.links = [];
      window.open = url => window.links.push(url);
      window.fetch = async (url, init) => {
        const path = new URL(url).pathname;
        if (path === '/v1/me') return Response.json({user:{id:'user'},being:{id:'profile',being_id:'chat'}});
        if (path === '/v1/me/feishu-cli' && init.method === 'GET') {
          window.lookups++;
          return Response.json(window.personal);
        }
        if (path !== '/v1/me/feishu-bot') throw Error(path);
        if (init.method === 'GET') {
          window.reads++;
          const reply = Response.json(window.bot);
          if (window.blockRead) await new Promise(resolve => window.release = resolve);
          return reply;
        }
        const body = JSON.parse(init.body);
        if (init.method !== 'PUT' || !validFeishuRequest(body) || body.expected_being_id !== 'bot')
          throw Error('Invalid write');
        window.writes.push(body.action);
        return Response.json(window.result);
      };
    `,
  },
  bundle: true,
  write: false,
  jsx: 'automatic',
  loader: { '.scss': 'empty', '.svg': 'dataurl' },
});
const settings = {
  private_chat: true,
  group_mention: true,
  owner_verified: false,
  allow_other_mentions: false,
  proactive: false,
};
const starting = { being_id: 'bot', state: 'starting', settings };
const online = { ...starting, state: 'connected', app_id: 'cli_direct' };
const channel = '20000000-0000-4000-8000-000000000000';
const personal = {
  being_id: 'bot',
  state: 'connected',
  binding: 'a'.repeat(64),
  connection_id: '10000000-0000-4000-8000-000000000000',
  app_id: 'cli_personal',
  bot_app_id: 'cli_linked',
  bot_channel_id: channel,
  enabled: [],
  pending: [],
};
const browser = await chromium.launch({
  channel: process.env.PORTAL_TEST_BROWSER_CHANNEL || 'chrome',
});
try {
  for (const desktop of [true, false]) {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.setDefaultTimeout(3500);
    await page.route('**/*', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<html lang="' + (desktop ? 'zh' : 'en') + '"><main></main></html>',
      }),
    );
    await page.goto('https://fixture.test/');
    await page.addStyleTag({ content: connectorStyles });
    await page.clock.install();
    const set = (values) =>
      page.evaluate((v) => {
        Object.assign(window, v);
      }, values);
    await set({ desktop, personal });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const button = (name) => page.getByRole('button', { name });
    const chat = button(/打开飞书会话|Open bot chat/);
    const unlink = button(/^断开连接$|^Disconnect$/);
    const verify = button(/确认本人身份|Verify my identity/);
    const refresh = button(/刷新机器人状态|Refresh bot status/);
    const confirm = page.getByRole('dialog').getByRole('button').last();
    const reads = () => page.evaluate(() => window.reads);
    const writes = () => page.evaluate(() => window.writes);
    const focus = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
    const hide = (hidden) =>
      page.evaluate((value) => {
        Object.defineProperty(document, 'hidden', { configurable: true, value });
        document.dispatchEvent(new Event('visibilitychange'));
      }, hidden);
    const show = async (bot, view = personal) => {
      await page.evaluate(() => window.leave());
      await page.locator('.connector-detail').waitFor({ state: 'detached' });
      await set({ bot, personal: view });
      await page.evaluate(() => window.show());
      await page.locator('[data-state]').first().waitFor();
    };
    await show(starting);
    const botHint = page.getByText(/通过飞书机器人接收消息|Receive messages, respond to commands/);
    const personalHint = page.getByText(/以你的个人身份访问飞书消息|Access Feishu messages/);
    await botHint.waitFor();
    const spinner = page.locator('[role=status] .connector-loading-spinner');
    assert.equal(
      await spinner.evaluate((el) => getComputedStyle(el).animationName),
      'connector-spin',
    );
    await chat.click();
    assert.deepEqual(await page.evaluate(() => window.links), [
      'https://applink.feishu.cn/client/bot/open?appId=cli_linked',
    ]);
    assert.ok(await verify.isDisabled());
    assert.ok(await unlink.isEnabled());
    assert.equal(
      await page.locator('.connector-detail-name h3').innerText(),
      desktop ? '飞书 · Bot 与 CLI' : 'Feishu bot and account',
    );
    assert.doesNotMatch(await page.getByRole('tabpanel').innerText(), /\bCLI\b|OAuth|\bHome\b/);
    const initial = await reads();
    for (let index = 0; index < 4; index++) {
      await page.clock.fastForward(5000);
      assert.equal(await reads(), initial + index);
      await page.clock.fastForward(1000);
      assert.equal(await reads(), initial + index + 1);
    }
    await page.clock.fastForward(300000);
    assert.equal(await reads(), initial + 4);
    assert.equal(await page.evaluate(() => window.lookups), 1);
    await page.getByRole('tab', { name: /我的飞书账号|Personal account/ }).click();
    await personalHint.waitFor();
    assert.equal(await botHint.count(), 0);
    await page
      .getByText(/模型可能在你保存前收到文本片段|model may receive text excerpts/)
      .waitFor();
    await page.getByText(/授权信息加密保存在云端|encrypted in the cloud/).waitFor();
    await focus();
    await page.clock.fastForward(60000);
    assert.equal(await reads(), initial + 4);
    await set({ bot: online });
    await page.getByRole('tab', { name: /^飞书机器人$|^Bot$/ }).click();
    await page.locator('[data-state=connected]').waitFor();
    assert.equal(await spinner.count(), 0);
    assert.ok(await verify.isEnabled());
    await chat.click();
    assert.match(await page.evaluate(() => window.links.at(-1)), /appId=cli_direct$/);
    const stable = await reads();
    await page.clock.fastForward(300000);
    assert.equal(await reads(), stable);
    const receipt = 'b'.repeat(32);
    await set({
      result: {
        ...online,
        settings: { ...settings, pairing_receipt: receipt, pairing_code: 'c'.repeat(32) },
      },
    });
    await verify.click();
    await page.getByText(/\/pair-being/).waitFor();
    assert.deepEqual(await writes(), [{ configure: { setting: 'pair_owner', enabled: true } }]);
    await set({
      bot: { ...online, settings: { ...settings, owner_verified: true, pairing_receipt: receipt } },
    });
    await focus();
    await button(/重新验证|Verify again/).waitFor();
    for (const state of ['offline', 'disabled']) {
      await show({ ...online, state });
      assert.ok(await unlink.isEnabled());
      assert.ok(await chat.isEnabled());
      assert.ok(await verify.isDisabled());
    }
    for (const view of [
      { bot_app_id: null },
      { being_id: 'other' },
      { bot_app_id: 'cli_bad&other=1' },
    ]) {
      await show(starting, { ...personal, ...view });
      await page.getByText(/暂时无法直接打开会话|The chat link is unavailable/).waitFor();
      assert.ok(await chat.isDisabled());
      assert.ok(await unlink.isEnabled());
    }
    await set({ personal });
    await refresh.click();
    await chat.click();
    assert.match(await page.evaluate(() => window.links.at(-1)), /appId=cli_linked$/);
    for (const change of [{ group_mention: false }, { allow_other_mentions: true }]) {
      await show({ ...online, settings: { ...settings, ...change } });
      assert.equal(await verify.count(), 0);
    }
    for (const bot of [
      { being_id: 'bot', state: 'starting' },
      { being_id: 'bot', state: 'starting', registration_id: channel },
      { being_id: 'bot', state: 'not_connected' },
    ]) {
      await show(bot);
      assert.equal(await unlink.count(), 0);
      assert.equal(await chat.count(), 0);
    }
    // A registration ticket still needs approval. The server owns its expiry.
    await show({ being_id: 'bot', state: 'starting', registration_id: channel });
    await page.locator('[data-state=pending]').waitFor();
    assert.equal(await spinner.count(), 0);
    const waiting = await reads();
    await hide(true);
    await focus();
    await page.clock.fastForward(60000);
    assert.equal(await reads(), waiting);
    await hide(false);
    assert.equal(await reads(), waiting + 1);
    for (const delay of [6000, 12000, 24000, 30000, 30000]) await page.clock.fastForward(delay);
    assert.equal(await reads(), waiting + 6);
    assert.equal((await writes()).length, 1);
    await set({ bot: online });
    await page.clock.fastForward(30000);
    await page.locator('[data-state=connected]').waitFor();
    assert.equal(await reads(), waiting + 7);
    await show(starting);
    await unlink.click();
    await set({ bot: online });
    await focus();
    await page.locator('[data-state=connected]').waitFor();
    await confirm.click();
    assert.equal((await writes()).length, 1);
    await show(starting);
    // A slow background GET must neither disable unlink nor restore stale state.
    await set({ blockRead: true, result: { being_id: 'bot', state: 'not_connected' } });
    await page.clock.fastForward(6000);
    await page.waitForFunction(() => !!window.release);
    assert.ok(await unlink.isEnabled());
    await unlink.click();
    await confirm.click();
    await page.locator('[data-state=not_connected]').waitFor();
    await page.evaluate(() => {
      window.blockRead = false;
      window.release();
    });
    assert.equal((await writes()).at(-1), 'unlink');
    assert.equal(await unlink.count(), 0);
    assert.ok(await refresh.isEnabled());
    const legacy = {
      being_id: 'bot',
      state: 'pending',
      verification_url: 'https://open.feishu.cn/confirm',
    };
    await set({ result: legacy });
    await show(legacy);
    await page.clock.fastForward(6000);
    assert.equal((await writes()).at(-1), 'poll');
    await page.clock.fastForward(300000);
    await page.locator('[data-state=expired]').waitFor();
    const count = (await writes()).length;
    await page.clock.fastForward(60000);
    assert.equal((await writes()).length, count);
    // Closing the challenge must reconcile both an immediate and a delayed approval.
    const verified = { ...online, settings: { ...settings, owner_verified: true } };
    await set({
      result: {
        ...online,
        settings: { ...settings, pairing_receipt: receipt, pairing_code: 'c'.repeat(32) },
      },
    });
    for (const delayed of [false, true]) {
      await show(online);
      await verify.click();
      await page.getByText(/\/pair-being/).waitFor();
      const beforeClose = await reads();
      if (delayed) {
        // Wait for the initial status read to finish before advancing the polling clock.
        await set({ bot: { ...online, settings: { ...settings, private_chat: false } } });
        await page.keyboard.press('Escape');
        await page
          .getByRole('switch', { name: /私聊收发|Direct messages/, checked: false })
          .waitFor();
      } else {
        await set({ bot: verified });
        await page
          .getByRole('dialog')
          .getByRole('button', { name: /^关闭$|^Close$/ })
          .click();
      }
      await page.getByRole('dialog').waitFor({ state: 'detached' });
      await page.waitForFunction((n) => window.reads > n, beforeClose);
      if (delayed) {
        await set({ bot: verified });
        await page.clock.fastForward(6000);
      }
      await button(/重新验证|Verify again/).waitFor();
      const settled = await reads();
      await page.clock.fastForward(60000);
      assert.equal(await reads(), settled);
    }
    assert.deepEqual(errors, []);
    console.log(
      'PASS: Feishu status, chat, polling, verification and unlink on ' +
        (desktop ? 'Desktop' : 'Web'),
    );
    await page.close();
  }
} finally {
  await browser.close();
}
