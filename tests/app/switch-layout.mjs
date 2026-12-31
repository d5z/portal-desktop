import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { build } from '../../scripts/renderer-build.mjs';

const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const style of [
    'desktop/renderer/app/styles',
    'web/styles',
    'desktop/renderer/chat/document',
  ]) {
    const { outputFiles } = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
        import {createRoot} from 'react-dom/client';
        import {useState} from 'react';
        import {SbsControl} from './desktop/renderer/shared/components/sbs-control';
        import toolbar from './desktop/renderer/work/tasks/task-toolbar.module.scss';
        // Load the global checkbox rules last to reproduce the SBS cascade regression.
        import './${style}.scss';
        import {applyPortalTheme} from './desktop/renderer/shared/desktop-theme';
        import {dialoguePresets} from './desktop/shared/theme';
        applyPortalTheme('dark', dialoguePresets.gold.palette);
        function Panel(){
          const [enabled,setEnabled]=useState(false);
          return <><SbsControl known enabled={enabled} showContent={false} allScenes={false}
            onVisibility={()=>{}} onToggle={()=>setEnabled(!enabled)} />
            <label className={toolbar.switch}><input type="checkbox" role="switch"/></label></>;
        }
        createRoot(document.querySelector('main')).render(<Panel/>);
      `,
      },
      bundle: true,
      write: false,
      outfile: 'switch.js',
      jsx: 'automatic',
      platform: 'browser',
      format: 'iife',
      define: { 'process.env.NODE_ENV': '"production"' },
    });
    const page = await browser.newPage({
      viewport: { width: 375, height: 640 },
      deviceScaleFactor: 2,
      reducedMotion: style.startsWith('web') ? 'reduce' : 'no-preference',
    });
    page.setDefaultTimeout(3000);
    await page.setContent(`<!doctype html><html data-theme="dark" data-dialogue-theme="dark"><body><main></main>
    <div id="client-settings-dialog"><div class="settings-item-control"><input type="checkbox" role="switch"></div>
    <div class="connector-tool"><input type="checkbox" role="switch"></div></div>
    <div id="being-info" class="web-home-docked"><div class="web-being-group"><button class="being-wake-switch" aria-checked="false" role="switch"><i class="being-wake-track"></i></button></div></div>
    </body></html>`);
    for (const file of outputFiles) {
      if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text });
      if (file.path.endsWith('.js')) await page.addScriptTag({ content: file.text });
    }
    await page.locator('main button').press('Enter');
    const panel = page.locator('[role=dialog]');
    const wake = panel.getByRole('switch').last();
    await wake.waitFor();
    const tracks = [
      [wake, 3],
      [page.locator('main input'), 2],
    ];
    if (!style.endsWith('document')) {
      tracks.push(
        [page.locator('.settings-item-control input'), 3],
        [page.locator('.being-wake-track'), 2],
      );
      if (style.startsWith('desktop')) tracks.push([page.locator('.connector-tool input'), 3]);
    }
    for (const [track, inset] of tracks) {
      for (const checked of [false, true]) {
        if (track === wake) {
          if (checked) await wake.press('Space');
          assert.equal(await wake.isChecked(), checked);
        }
        const edges = await track.evaluate(async (el, on) => {
          const input = el instanceof HTMLInputElement;
          if (input) {
            if (!el.closest('[role=dialog]')) el.checked = on;
          } else el.parentElement.setAttribute('aria-checked', String(on));
          const thumb = getComputedStyle(el, input ? '::before' : '::after');
          const w = el.offsetWidth,
            h = el.offsetHeight;
          await Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished));
          const x =
            parseFloat(thumb.left) +
            new DOMMatrix(thumb.transform === 'none' ? undefined : thumb.transform).m41;
          const y = parseFloat(thumb.top);
          return [on ? w - x - parseFloat(thumb.width) : x, y, h - y - parseFloat(thumb.height)];
        }, checked);
        assert.deepEqual(edges, [inset, inset, inset], style + ' ' + track + ' checked=' + checked);
      }
    }
    await wake.click();
    assert.equal(await wake.isChecked(), false);
    await wake.click();
    assert.equal(await wake.isChecked(), true);
    await panel.focus();
    await wake.locator('..').screenshot({
      path: 'test-results/switches/' + style.split('/').at(-2) + '.png',
      animations: 'disabled',
    });
    console.log('PASS', style, tracks.length, 'switch layouts');
    await page.close();
  }
} finally {
  await browser.close();
}
