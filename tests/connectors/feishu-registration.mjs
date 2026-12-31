// Isolated UI test using both resource adapters. All requests and browser launches are simulated.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const { outputFiles } = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
      import { createRoot } from 'react-dom/client';
      import { FeishuDetail } from './desktop/renderer/connectors/components/feishu-detail';
      import { homeConnectorResources } from './desktop/renderer/shared/services/home-connector-resources';
      import { createFeishuClient } from './web/feishu';
      import { validFeishuRequest } from './desktop/shared/home/feishu';

      const root = createRoot(document.querySelector('main'));
      const context = { endpoint: 'fixture', account: 'user', session: 1 };
      const portal = { api: location.origin + '/', clientId: 'fixture' };
      const connection = { endpoint: 'fixture', beingId: 'chat', portalAccount: { portal, user: 'user' } };
      const client = window.desktop
        ? {
            resources: homeConnectorResources({context: async () => context, access: async () => 'fixture'}),
            api: {},
            openBrowser: async url => window.links.push(url),
          }
        : createFeishuClient(connection, 'user', 'profile', 1, new AbortController().signal);
      window.show = () => root.render(<FeishuDetail kit={{name:'Feishu Bot', expectedBeingId: window.desktop ? 'bot' : undefined}} {...client} />);
      window.leave = () => root.render(null);
      window.fetch = async (url, init) => {
        // Headless Chrome does not register Electron's custom standard scheme.
        const path = new URL(String(url).replace('beings://desktop/', 'https://desktop/')).pathname;
        if (path === '/v1/me') return Response.json({user:{id:'user'}, being:{id:'profile', being_id:'chat'}});
        if (path !== '/v1/me/feishu-bot') throw Error('Unexpected route');
        const reply = fields => Response.json({being_id: 'bot', ...fields});
        if (init.method === 'GET') {
          if (window.failReads > 0) {
            window.failReads--;
            return Response.json({error:'network'}, {status:502});
          }
          const snapshot = window.statusReply;
          if (window.pause) await new Promise(resolve => window.release = resolve);
          return reply(snapshot);
        }
        const body = JSON.parse(init.body);
        if (init.method !== 'PUT' || !validFeishuRequest(body) || body.expected_being_id !== 'bot')
          throw Error('Invalid action');
        window.writes.push(body.action);
        if (window.failure) return Response.json({error:window.failure}, {status:403});
        return reply(window.writeReply);
      };
      window.show();
    `,
  },
  bundle: true,
  write: false,
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"development"' },
  loader: { '.scss': 'empty', '.svg': 'dataurl' },
});

const ticket = { registration_id: '00000000-0000-4000-8000-000000000001' };
const waiting = { state: 'starting', ...ticket };
const link = { state: 'pending', verification_url: 'https://open.feishu.cn/confirm?code=fixture' };
const idle = { state: 'not_connected' };
const browser = await chromium.launch({
  channel: process.env.PORTAL_TEST_BROWSER_CHANNEL || 'chrome',
});
try {
  for (const desktop of [true, false]) {
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('https://fixture.test/', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<main></main>' }),
    );
    await page.goto('https://fixture.test/');
    const set = (fields) =>
      page.evaluate((values) => {
        Object.assign(window, values);
      }, fields);
    await set({ desktop, statusReply: idle, writeReply: { ...link, ...ticket } });
    await page.evaluate(() => {
      window.writes = [];
      window.links = [];
      window.tabs = 0;
      window.prompts = 0;
      window.addEventListener('being-reauthenticate', () => window.prompts++);
      window.open = () => {
        window.tabs++;
        return {
          location: { replace: (url) => window.links.push(url) },
          close: () => window.tabs--,
        };
      };
    });
    await page.addScriptTag({ content: outputFiles[0].text });
    const button = (name) => page.getByRole('button', { name });
    const create = button(/创建飞书应用|Create a Feishu app/);
    const resume = button(/重新打开飞书|Open Feishu again/);
    const cancel = button(/取消创建|Cancel setup/);
    const existing = button(/接入已有应用|Connect existing app/);
    const choices = page.getByRole('dialog').getByRole('button');
    const input = page.locator('input[name=app_id]');
    const writes = () => page.evaluate(() => window.writes);
    const focus = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
    const advanceFiveMinutes = () =>
      page.evaluate(() => {
        const now = Date.now();
        Date.now = () => now + 301000;
      });
    const reopenDetail = async (statusReply) => {
      await page.evaluate(() => window.leave());
      await page.locator('.connector-detail').waitFor({ state: 'detached' });
      await set({ statusReply });
      await page.evaluate(() => window.show());
    };

    if (desktop) {
      await create.waitFor();
      await reopenDetail({ ...idle, being_id: 'other' });
      await page.getByRole('alert').waitFor();
      assert.equal(await create.count(), 0);
      assert.equal(await existing.count(), 0);
      await set({ failReads: 1 });
      await reopenDetail(idle);
      await create.waitFor();
      await existing.waitFor();
      assert.equal(await page.evaluate(() => window.failReads), 0);
      assert.deepEqual(await writes(), []);
    }

    await create.evaluate((control) => {
      control.click();
      control.click();
    });
    await resume.waitFor();
    await reopenDetail(waiting);
    await resume.click();
    await page.waitForFunction(() => window.links.length === 2);
    assert.deepEqual(await writes(), ['begin', { reopen: ticket }]);
    assert.deepEqual(await page.evaluate(() => window.links), [
      link.verification_url,
      link.verification_url,
    ]);
    assert.equal(await page.evaluate(() => window.tabs), desktop ? 0 : 2);

    // Only Home can expire a resumable application. The status read has no link.
    await advanceFiveMinutes();
    await focus();
    await cancel.click();
    await choices.first().click();
    assert.equal((await writes()).length, 2);
    await set({ pause: true, writeReply: idle });
    await focus();
    await page.waitForFunction(() => !!window.release);
    await existing.click();
    await choices.last().click();
    await input.waitFor();
    await page.evaluate(() => {
      window.pause = false;
      window.release();
    });
    await button(/^取消$|^Cancel$/).click();
    await create.waitFor();
    assert.deepEqual((await writes()).at(-1), { cancel: ticket });

    await reopenDetail(waiting);
    await cancel.click();
    await choices.last().click();
    await create.waitFor();
    assert.deepEqual((await writes()).slice(2), [{ cancel: ticket }, { cancel: ticket }]);

    // Binding can start while a confirmation is open. The old dialog cannot cancel it.
    await reopenDetail(waiting);
    await cancel.click();
    await set({ statusReply: { state: 'starting' } });
    await focus();
    await page.locator('[data-state="starting"]').waitFor();
    await choices.last().click();
    await page.getByRole('alert').waitFor();
    assert.equal((await writes()).length, 4);
    assert.equal(await cancel.count(), 0);
    assert.equal(await resume.count(), 0);

    // Never follow a link for a different registration. Reread the status instead.
    await reopenDetail(waiting);
    await set({ writeReply: { ...link, registration_id: '00000000-0000-4000-8000-000000000002' } });
    await resume.waitFor();
    await set({ statusReply: idle });
    await resume.click();
    await create.waitFor();
    assert.equal(await page.evaluate(() => window.links.length), 2);
    assert.equal(await page.evaluate(() => window.tabs), desktop ? 0 : 2);

    await reopenDetail(waiting);
    await resume.waitFor();
    await set({ failure: 'feishu_bot_changed', statusReply: { state: 'check_app' } });
    await resume.click();
    await input.waitFor();
    assert.equal(await page.evaluate(() => window.links.length), 2);

    await reopenDetail(waiting);
    await set({ failure: 'reauthentication_required' });
    await existing.click();
    await choices.last().click();
    await page.getByRole('alert').waitFor();
    assert.equal(await input.count(), 0);
    assert.equal(await page.evaluate(() => window.prompts), 0);
    await set({ failure: null, writeReply: { state: 'expired' } });
    await resume.click();
    await input.waitFor();
    await reopenDetail(link);
    await resume.click();
    assert.equal(await cancel.count(), 0);
    await set({ writeReply: link });
    await advanceFiveMinutes();
    await focus();
    await input.waitFor();
    assert.equal((await writes()).at(-1), 'poll');
    assert.equal((await writes()).filter((action) => action === 'begin').length, 1);

    // Existing settings survive a visit and cancelling the group access warning.
    const previousWrites = await writes();
    const connected = (allow_other_mentions) => ({
      state: 'connected',
      app_id: 'cli_test',
      settings: {
        private_chat: true,
        group_mention: true,
        owner_verified: true,
        proactive: false,
        allow_other_mentions,
      },
    });
    const guests = page.getByRole('switch', { name: /允许其他成员|Allow mentions/ });
    const personal =
      /as you.*personal Feishu account.*other.*access|以你的身份.*我的飞书账号.*其他飞书权限/;
    await reopenDetail(connected(true));
    await guests.waitFor();
    assert.equal(await guests.isChecked(), true);
    assert.equal(await page.getByText(personal).count(), 2);
    await reopenDetail(connected(false));
    await guests.click();
    assert.match(await page.getByRole('dialog').innerText(), personal);
    await choices.first().click();
    assert.equal(await guests.isChecked(), false);
    assert.deepEqual(await writes(), previousWrites);
    const status = page.locator('.connector-detail [role=status]').first();
    const chat = button(/打开飞书会话|Open bot chat/);
    const reviewing = {
      state: 'starting',
      settings: connected(false).settings,
      publication_status: 'reviewing',
    };
    const live = { ...connected(false), publication_status: 'published' };
    for (const mode of ['create', 'existing']) {
      await reopenDetail(idle);
      if (mode === 'create') {
        await set({ writeReply: { ...link, ...ticket } });
        await create.click();
        await resume.waitFor();
        await set({ statusReply: reviewing });
        await focus();
      } else {
        await existing.click();
        await input.fill('cli_example');
        await page.locator('input[name=app_secret]').fill('test-fixture-only');
        await set({ writeReply: reviewing, statusReply: reviewing });
        await button(/接入机器人|Connect bot/).click();
      }
      await status.filter({ hasText: /等待管理员审批|Waiting for admin approval/ }).waitFor();
      const actions = await writes();
      assert.equal(await chat.count(), 0);
      assert.equal(await resume.count(), 0);
      assert.equal(await create.count(), 0);
      await advanceFiveMinutes();
      await set({ statusReply: live });
      // Stay on the same page. Publication must be picked up by polling alone.
      await chat.waitFor({ timeout: 12000 });
      assert.match(await status.innerText(), /机器人在线|Bot online/);
      assert.deepEqual(await writes(), actions);
    }
    for (const [publication_status, text] of [
      ['unknown', /发布状态待确认|Publication unverified/],
      ['unpublished', /等待应用发布|Waiting for publication/],
      ['rejected', /发布审批未通过|Release rejected/],
    ]) {
      await reopenDetail({ ...reviewing, publication_status });
      await status.filter({ hasText: text }).waitFor();
      assert.equal(await chat.count(), 0);
    }
    await reopenDetail({ ...live, publication_status: 'updating' });
    await status.filter({ hasText: /新版本审批中|Update under review/ }).waitFor();
    await chat.waitFor();
    assert.deepEqual(errors, []);
    console.log('PASS: Feishu registration on ' + (desktop ? 'Desktop' : 'Web'));
    await page.close();
  }
} finally {
  await browser.close();
}
