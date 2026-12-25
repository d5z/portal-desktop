// Standalone renderer test. No Home session or running client is needed.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const { outputFiles } = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
      import { StrictMode } from 'react';
      import { createRoot } from 'react-dom/client';
      import { FeishuDetail } from './desktop/renderer/connectors/components/feishu-detail';
      import { homeConnectorResources } from './desktop/renderer/shared/services/home-connector-resources';
      import { createFeishuClient } from './web/feishu';

      const channel_id = '00000000-0000-4000-8000-000000000001';
      const installation_id = '00000000-0000-4000-8000-000000000002';
      const path = '/v1/me/kit-installations/' + installation_id + '/connector-tools';
      const tool = (name, overrides = {}) => ({
        component_id: 'kit', connection_id: channel_id, action: 'feishu_app_bot.' + name,
        export: name, revision: 7, contract_digest: 'digest', enabled: false,
        available: false, read_only: true, account_authorized: true, ...overrides,
      });
      const rows = [
        tool('list_chats', { enabled: true, available: true }),
        tool('search_chats'),
        tool('send_message', { read_only: false }),
        tool('restricted', { account_authorized: false }),
        tool('other', { connection_id: 'another-bot' }),
        tool('personal', { action: 'feishu.list_chats' }),
      ];
      window.batches = [];
      window.fetch = async (url, init) => {
        const route = new URL(url).pathname;
        if (route === '/v1/me') return Response.json({
          user: { id: 'user' }, being: { id: window.switched ? 'changed' : 'profile', being_id: 'chat' },
        });
        if (route === '/v1/me/feishu-bot') return Response.json({
          being_id: 'bot', app_id: 'cli_test', state: 'connected',
          tools: { installation_id, channel_id, items: [] },
        });
        if (route === path && init.method === 'GET') {
          if (window.failRead) throw Error('Tool lookup failed');
          return Response.json(rows);
        }
        if (route === path + '/enable-all' && init.method === 'POST') {
          const { tools } = JSON.parse(init.body);
          window.batches.push(tools);
          return Response.json(tools.map(change => {
            const row = rows.find(item => item.export === change.export);
            return Object.assign(row, { revision: 8, enabled: true, available: true });
          }));
        }
        throw Error('Unexpected request: ' + route);
      };
      const portal = { api: location.origin + '/', clientId: 'fixture' };
      const connection = { endpoint: 'fixture', beingId: 'chat', portalAccount: { portal, user: 'user' } };
      const client = window.desktop
        ? {
            resources: homeConnectorResources({
              context: async () => ({ endpoint: 'fixture', account: 'user', session: 1 }),
              access: async () => 'fixture',
            }),
            api: { tools: async id => {
              if (id !== installation_id) throw Error('Unexpected installation');
              return (await fetch('beings://desktop' + path, { method: 'GET' })).json();
            } },
          }
        : createFeishuClient(connection, 'user', 'profile', 1, new AbortController().signal);
      const panel = <FeishuDetail kit={{ name: 'Feishu Bot' }} {...client} />;
      createRoot(document.querySelector('main')).render(
        window.desktop ? <StrictMode>{panel}</StrictMode> : panel
      );
    `,
  },
  bundle: true,
  write: false,
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"development"' },
  loader: { '.scss': 'empty', '.svg': 'dataurl' },
});

const browser = await chromium.launch({
  channel: process.env.PORTAL_TEST_BROWSER_CHANNEL || 'chrome',
});
try {
  for (const desktop of [false, true]) {
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    await page.route('https://fixture.test/', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<main></main>' }),
    );
    await page.goto('https://fixture.test/');
    await page.evaluate((value) => {
      window.desktop = value;
    }, desktop);
    await page.addScriptTag({ content: outputFiles[0].text });
    const summary = page.locator('.connector-tools-toggle');
    const refresh = page.locator('.connector-tools-section .connector-refresh');
    await summary.filter({ hasText: '1/4' }).waitFor();
    await summary.click();
    assert.deepEqual(await page.locator('.connector-tool strong').allTextContents(), [
      'feishu_app_bot.list_chats',
      'feishu_app_bot.search_chats',
      'feishu_app_bot.send_message',
      'feishu_app_bot.restricted',
    ]);
    await page.evaluate(() => {
      window.failRead = true;
    });
    await refresh.click();
    await page.getByRole('alert').waitFor();
    await page.evaluate(() => {
      window.failRead = false;
    });
    await refresh.click();
    await page.getByRole('alert').waitFor({ state: 'detached' });
    await page.locator('.connector-tools-section .connector-refresh:enabled').waitFor();

    const enable = page.getByRole('button', { name: /全部开启|Enable all/ });
    const dialog = page.getByRole('dialog');
    await page.getByRole('searchbox').fill('search_chats');
    await enable.click();
    assert.match(await dialog.locator('p').innerText(), /2\D+1/);
    await dialog.getByRole('button').first().click();
    assert.deepEqual(await page.evaluate(() => window.batches), []);
    if (!desktop) {
      await enable.click();
      await page.evaluate(() => {
        window.switched = true;
      });
      await dialog.getByRole('button').last().click();
      await page.getByRole('alert').waitFor();
      assert.deepEqual(await page.evaluate(() => window.batches), []);
      await page.evaluate(() => {
        window.switched = false;
      });
    }
    await enable.click();
    await dialog.getByRole('button').last().click();
    await summary.filter({ hasText: '3/4' }).waitFor();
    const batches = await page.evaluate(() => window.batches);
    assert.equal(batches.length, 1);
    assert.deepEqual(
      batches[0].map((row) => [row.export, row.confirm_write]),
      [
        ['search_chats', false],
        ['send_message', true],
      ],
    );
    assert(batches[0].every((row) => row.enabled && row.expected_revision === 7 && row.request_id));
    assert.equal(await enable.count(), 0);
    console.log(
      'PASS: Feishu tool loading, filtering, refresh and scoped batch on ' +
        (desktop ? 'Desktop' : 'Web'),
    );
    await page.close();
  }
} finally {
  await browser.close();
}
