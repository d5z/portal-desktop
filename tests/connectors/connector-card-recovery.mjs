// Exercise the real chat card. The fixture implements only the existing frame bridge.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const code = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
      import {createRoot} from 'react-dom/client';
      import {ConnectorCard} from './desktop/renderer/chat/components/connector-card';
      const root = createRoot(document.getElementById('root'));
      window.example = mode => {
        const action = {
          kind: 'connector_tool_enablement', version: 1, status: 'confirmation_required',
          request_id: crypto.randomUUID(), connection_id: crypto.randomUUID(),
          component_id: crypto.randomUUID(), installation_id: crypto.randomUUID(),
          being_profile_id: crypto.randomUUID(), export: 'draft.create',
          contract_digest: 'draft-v1', expected_revision: 3,
          expires_at: new Date(Date.now() + 60000).toISOString(),
        };
        const calls = window.calls = { writes: 0, reads: 0, resumes: 0 };
        const bridge = {
          subscribeConnectorCards: () => () => {},
          connectorCard: async (_, op) => {
            if (op !== 'read') throw Error('Unexpected operation');
            calls.reads++;
            if (mode === 'offline' && calls.writes) return undefined;
            return { name: 'Draft', appName: 'Mail', accountName: 'Work inbox',
              description: 'Create a new draft', toolBinding: {...action, accessRevision: mode === 're-enabled' && calls.writes ? 3 : 1}, writes: mode !== "drift" || !!calls.writes,
              status: !calls.writes ? 'available' : mode === 'revoked' ? 'changed' : 'ready' };
          },
          enableConnectorBatch: async ([item]) => {
            if (item.writes !== (mode !== "drift")) throw Error("Missing reviewed impact");
            calls.writes++;
            return mode === 'lost' || mode === 'offline' ? undefined : {statuses:['ready']};
          },
        };
        root.render(<ConnectorCard key={mode} entries={[{key:action.request_id,action}]}
          bridge={bridge} cancelled={false} onRecord={()=>{}} onCancel={()=>{}}
          continueDisabled={false} onContinue={()=>{calls.resumes++}}/>);
      };
    `,
  },
  bundle: true,
  write: false,
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
});
const browser = await chromium.launch({ channel: process.env.PORTAL_TEST_BROWSER_CHANNEL || 'chrome' });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('https://chat.example/**', route =>
    route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }),
  );
  await page.goto('https://chat.example/');
  await page.addScriptTag({ content: code.outputFiles[0].text });
  page.setDefaultTimeout(5000);
  for (const mode of ['confirmed', 'lost', 'offline', 'revoked', 'drift', 're-enabled']) {
    await page.evaluate(mode => window.example(mode), mode);
    const primary = page.locator('button[data-primary]');
    await page.getByText('Create a new draft', { exact: true }).waitFor();
    await page.getByText(/持续为当前 Being 开启|stay enabled/).waitFor();
    await primary.click();
    await page.waitForFunction(() => window.calls.reads >= 2);
    assert.deepEqual(await page.evaluate(() => window.calls), {
      writes: 1, reads: 2, resumes: mode === 'confirmed' ? 1 : 0,
    });
    if (mode === 'lost') {
      await primary.click();
      assert.deepEqual(await page.evaluate(() => window.calls), { writes: 1, reads: 3, resumes: 1 });
    } else if (mode === 'offline') {
      await page.getByText(/不会自动重试|No automatic retry/).waitFor();
      await page.getByRole('button').click();
      assert.deepEqual(await page.evaluate(() => window.calls), { writes: 1, reads: 3, resumes: 0 });
    } else if (mode === 'revoked') {
      assert.equal(await primary.count(), 0);
    }
    await page.evaluate(() => window.example('reset'));
    await page.getByText(/持续为当前 Being 开启|stay enabled/).waitFor();
  }
  assert.deepEqual(errors, []);
  console.log('PASS confirmed, missing, unavailable and stale connector receipts');
} finally {
  await browser.close();
}
