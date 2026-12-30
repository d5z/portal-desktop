// Run from the repository root with node tests/attachments/delivery-broken-image-ui.mjs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createCanvas } from '@napi-rs/canvas';
import { chromium } from 'playwright';
import { build } from '../../scripts/renderer-build.mjs';

const original = createCanvas(40, 28).toBuffer('image/png');
const sha256 = createHash('sha256').update(original).digest('hex');
const bundle = await build({
  stdin: {
    loader: 'tsx',
    resolveDir: process.cwd(),
    contents: `
      import { createRoot } from 'react-dom/client';
      import { DeliveryImages } from './desktop/renderer/shared/components/delivery-images';
      import { HomeFilePreview } from './desktop/renderer/shared/components/being-file-cover';
      import { deliveryPreview } from './desktop/renderer/shared/services/delivery-preview';
      import './desktop/renderer/app/styles.scss';

      const file = {path:'map.png',name:'map.png',sha256:'${sha256}'};
      const original = new Uint8Array(${JSON.stringify([...original])});
      // Overwrite the path with a PNG truncated after IHDR, then restore it on retry.
      const source = deliveryPreview({preview:async () => ({
        ...file, bytes:window.restore ? original : original.slice(0,33),
      })});
      createRoot(document.getElementById('root')).render(
        <HomeFilePreview.Provider value={source}>
          <DeliveryImages files={[file]} open={()=>{}} />
        </HomeFilePreview.Provider>
      );
    `,
  },
  bundle: true,
  write: false,
  outdir: '/fixture',
  format: 'esm',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
});
const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--disable-background-networking'],
});
try {
  const page = await browser.newPage({
    locale: 'zh-CN',
    colorScheme: 'light',
    reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(6000);
  const origin = 'http://127.0.0.1/';
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url === origin)
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html lang="zh" data-chat-host="desktop" data-theme="light"><link rel="stylesheet" href="/stdin.css"><div id="root"></div><script type="module" src="/stdin.js"></script>',
      });
    const file = bundle.outputFiles.find((f) => url === origin + f.path.split('/').pop());
    return file
      ? route.fulfill({
          contentType: url.endsWith('.js') ? 'text/javascript' : 'text/css',
          body: file.text,
        })
      : route.abort();
  });
  await page.goto(origin);
  await page.getByText(/源文件已变更/).click();
  const viewer = page.locator('dialog[open][data-gallery]');
  const retry = viewer.getByRole('button', { name: /暂时无法预览.*重试/ });
  await retry.waitFor({ state: 'visible' });
  assert.equal(await viewer.locator('[data-slot=delivery-version]').count(), 0);
  // The desktop gallery's light surface needs its own foreground color.
  assert.equal(
    await retry.evaluate((b) => getComputedStyle(b).color),
    await viewer.evaluate((d) => getComputedStyle(d).color),
  );
  await page.evaluate(() => {
    window.restore = true;
  });
  await retry.click();
  const image = viewer.locator('img[alt="map.png"]');
  await image.waitFor({ state: 'visible' });
  assert.equal(await image.evaluate((i) => i.naturalWidth), 40);
  assert.equal(await viewer.getByRole('status').textContent(), '交付版本 · ' + sha256.slice(0, 8));
  assert.equal(await retry.count(), 0);
  console.log('PASS broken current PNG exposes a readable retry and reopens the restored original');
} finally {
  await browser.close();
}
