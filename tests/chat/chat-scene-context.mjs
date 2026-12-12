import { readShellStyles } from '../support/shell-styles.mjs';
import assert from 'node:assert/strict';
import { build } from '../../scripts/renderer-build.mjs';
import { chromium } from 'playwright';

const { outputFiles } = await build({
  stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { ChatHistoryPicker } from './desktop/renderer/shared/components/chat-history-picker';
    const scenes = ['方案讨论', '日常交流'].map((name, i) => ({ scene_id: 'scene-' + i, scene_meta: { scene_label: name, client: 'fixture' } }));
    function Fixture() {
      const [current, select] = React.useState(scenes[0].scene_id);
      return <><div id="fresh"><ChatHistoryPicker sessions={scenes.slice(0,1)} current={current} select={select}/></div>
        <ChatHistoryPicker sessions={scenes} current={current} select={select}/></>;
    }
    createRoot(document.getElementById('root')).render(<Fixture />);
  ` }, bundle: true, write: false, outfile: 'fixture/scene-context.js', format: 'iife', platform: 'browser', jsx: 'automatic',
});
const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : { channel: 'chrome' }) });
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 720 } });
  await page.setContent('<html><body><div class="workspace-stage" style="height:100vh"><div id="root" class="workspace-rail"></div><div class="workspace-content"></div></div></body></html>');
  await page.addStyleTag({ content: await readShellStyles() });
  for (const file of outputFiles.filter(file => file.path.endsWith('.css'))) await page.addStyleTag({ content: file.text });
  await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith('.js')).text });
  const picker = page.getByRole('combobox', { name: '查看历史对话' });
  assert.equal(await picker.inputValue(), 'scene-0');
  assert.equal(await page.locator('#fresh select').count(), 0);
  await picker.selectOption({ label: '日常交流' });
  assert.equal(await picker.inputValue(), 'scene-1');
  await picker.selectOption({ label: '方案讨论' });
  assert.equal(await picker.inputValue(), 'scene-0');
  console.log('PASS: local history picker for existing conversations only');
} finally { await browser.close(); }
