// Isolated renderer regression. No credentials or calls to Feishu or Home.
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
      import { parseFeishuBot, validFeishuRequest } from './desktop/shared/home/feishu';
      const root = createRoot(document.querySelector('main'));
      const registration_id = '00000000-0000-4000-8000-000000000001';
      const verification_url = 'https://open.feishu.cn/page/launcher?user_code=fixture';
      window.opened = [];
      window.calls = [];
      window.pending = false;
      const resources = {
        context: async () => ({}),
        request: async (_, path, method, body) => {
          const response = (data) => parseFeishuBot({being_id:'bot', ...data});
          if (method === 'GET') {
            const value = response(window.pending
              ? {state:'starting', registration_id} : {state:'not_connected'});
            if (window.pause) await new Promise(resolve => window.release = resolve);
            return value;
          }
          if (!validFeishuRequest(body) || body.expected_being_id !== 'bot') throw Error('Unexpected request');
          const action = body.action;
          window.calls.push(action);
          if (action === 'begin') window.pending = true;
          else if (action.cancel?.registration_id === registration_id) {
            window.pending = false;
            return response({state:'not_connected'});
          } else if (action.reopen?.registration_id !== registration_id) throw Error('Unexpected action');
          if (window.stale) {
            window.pending = false;
            throw Object.assign(Error('Stale'), {code:'feishu_bot_changed'});
          }
          if (window.expired) return response({state:'expired'});
          return response({state:'pending', registration_id, verification_url});
        }
      };
      window.hide = () => root.render(null);
      window.show = (key) => root.render(<FeishuDetail key={key} kit={{name:'Feishu Bot'}}
        resources={resources} api={{}} openBrowser={async url => window.opened.push(url)} />);
      window.show(1);
    `,
  },
  bundle: true,
  write: false,
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"development"' },
  loader: { '.scss': 'empty', '.svg': 'dataurl' },
});
const browser = await chromium.launch({
  channel: process.env.PORTAL_TEST_BROWSER_CHANNEL || 'chromium',
});
try {
  const page = await browser.newPage();
  page.on('pageerror', (error) => console.error(error.message));
  page.setDefaultTimeout(5000);
  await page.setContent('<main></main>');
  await page.addScriptTag({ content: outputFiles[0].text });
  const button = (name) => page.getByRole('button', { name });
  const create = button(/创建飞书应用|Create a Feishu app/);
  const reopen = button(/重新打开飞书|Open Feishu again/);
  const existing = button(/接入已有应用|Connect existing app/);
  const cancel = button(/取消创建|Cancel setup/);
  const choices = page.getByRole('dialog').getByRole('button');
  await create.evaluate((control) => {
    control.click();
    control.click();
  });
  await reopen.waitFor();
  await page.evaluate(() => window.hide());
  await reopen.waitFor({ state: 'detached' });
  await page.evaluate(() => window.show(2));
  await reopen.click();
  const id = '00000000-0000-4000-8000-000000000001';
  assert.deepEqual(await page.evaluate(() => window.calls), [
    'begin',
    { reopen: { registration_id: id } },
  ]);
  const links = await page.evaluate(() => window.opened);
  assert.equal(links.length, 2);
  assert.equal(links[0], links[1]);
  await cancel.click();
  await choices.first().click();
  await page.evaluate(() => {
    window.pause = true;
    window.dispatchEvent(new Event('focus'));
  });
  await page.waitForFunction(() => !!window.release);
  await existing.click();
  await choices.last().click();
  const input = page.locator('input[name=app_id]');
  await input.waitFor();
  await page.evaluate(() => {
    window.pause = false;
    window.release();
  });
  await page.getByRole('button', { name: /^取消$|^Cancel$/ }).click();
  await create.click();
  await cancel.click();
  await choices.last().click();
  await create.waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls.slice(2)), [
    { cancel: { registration_id: id } },
    'begin',
    { cancel: { registration_id: id } },
  ]);
  await create.click();
  await page.evaluate(() => (window.stale = true));
  await reopen.click();
  await create.waitFor();
  await page.evaluate(() => (window.stale = false));
  await create.click();
  await page.evaluate(() => (window.expired = true));
  await reopen.click();
  await input.waitFor();
  assert.equal(await page.evaluate(() => window.calls.filter((x) => x === 'begin').length), 4);
  assert.equal(await page.evaluate(() => window.opened.length), 5);
  console.log('PASS: Feishu registration resume, focus race, switch, cancel, stale and expired');
} finally {
  await browser.close();
}
