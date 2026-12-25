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
      import { FeishuTools } from './desktop/renderer/connectors/components/feishu-tools';

      const tool = {
        connection_id: 'bot', action: 'feishu_app_bot.list_chats', export: 'list_chats',
        enabled: true, available: true, read_only: true, account_authorized: true,
      };
      const api = {
        async tools(id) {
          if (id !== 'kit' || window.failRead) throw Error('Tool lookup failed');
          return [
            tool,
            { ...tool, connection_id: 'another-bot' },
            { ...tool, action: 'feishu.list_chats' },
          ];
        },
      };
      const panel = <FeishuTools channelId="bot" installationId="kit" api={api} />;
      createRoot(document.querySelector('main')).render(
        window.strict ? <StrictMode>{panel}</StrictMode> : panel
      );
    `,
  },
  bundle: true,
  write: false,
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"development"' },
  loader: { '.scss': 'empty', '.svg': 'dataurl' },
});

const browser = await chromium.launch({ channel: process.env.PORTAL_TEST_BROWSER_CHANNEL || 'chrome' });
try {
  for (const strict of [false, true]) {
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    await page.setContent('<main></main>');
    await page.evaluate((value) => { window.strict = value; }, strict);
    await page.addScriptTag({ content: outputFiles[0].text });
    const summary = page.locator('.connector-tools-toggle');
    const refresh = page.locator('.connector-refresh');
    await summary.filter({ hasText: '1/1' }).waitFor();
    await summary.click();
    assert.deepEqual(await page.locator('.connector-tool strong').allTextContents(), [
      'feishu_app_bot.list_chats',
    ]);
    await page.evaluate(() => { window.failRead = true; });
    await refresh.click();
    await page.getByRole('alert').waitFor();
    await page.evaluate(() => { window.failRead = false; });
    await refresh.click();
    await page.getByRole('alert').waitFor({ state: 'detached' });
    assert.equal(await refresh.isEnabled(), true);
    console.log('PASS: Feishu tool loading, filtering and refresh, StrictMode=' + strict);
    await page.close();
  }
} finally {
  await browser.close();
}
