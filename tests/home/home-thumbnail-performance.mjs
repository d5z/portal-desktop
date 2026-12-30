import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { build } from '../../scripts/renderer-build.mjs';

const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
import { createRoot } from 'react-dom/client';
import { FileThumbnail } from './desktop/renderer/shared/components/file-thumbnail';
import { LocalFileAction } from './desktop/renderer/shared/components/local-file-context';
import { WorkAttachmentTile } from './desktop/renderer/work/sessions/attachment';
const root = createRoot(document.querySelector('#root'));
const source = document.createElement('canvas'); source.width = 4096; source.height = 3072;
source.getContext('2d').fillRect(0, 0, source.width, source.height);
const blob = await new Promise(resolve => source.toBlob(resolve));
const bytes = new Uint8Array(await blob.arrayBuffer());
window.previewCalls = 0; window.urls = []; window.revoked = [];
const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
URL.createObjectURL = blob => { const url = create(blob); window.urls.push(url); return url; };
URL.revokeObjectURL = url => { window.revoked.push(url); revoke(url); };
const api = { preview: async () => { window.previewCalls++; return { bytes }; } };
root.render(<FileThumbnail file={{ name: 'large.png', path: 'large.png', size: bytes.length }} source={api} />);
window.localCalls = [];
window.beings = {
  previewLocalFile: async path => { window.localCalls.push(path); return { bytes, id: 'local-preview', url: 'blob:local' }; },
  releaseLocalFilePreview: async id => { window.localCalls.push(id); },
};
window.showLocal = () => root.render(<FileThumbnail file={{ name: 'result.png', path: '/work/result.png', size: bytes.length }} source="local" />);
window.showChangedPdf = () => {
  const file = { name: 'changed.pdf', path: '/work/changed.pdf', size: 1024 * 1024 };
  window.beings.previewLocalFile = async () => ({ id: 'pdf', chunkedSize: file.size });
  window.beings.readLocalFileChunk = async () => {
    window.localCalls.push('failed read');
    throw new Error('File changed');
  };
  root.render(<FileThumbnail file={file} source="local" />);
};
window.showWorkImage = path => {
  window.beings.previewLocalFile = async id => {
    if (id === 'pending.png') await new Promise(resolve => { window.finishPending = resolve; });
    return { id, mime: 'image/png', ...(id === 'large.png' ? { chunkedSize: 8 * 1024 * 1024 + 1 } : { bytes }) };
  };
  window.beings.readLocalFileChunk = async () => { window.localCalls.push('unexpected read'); throw new Error('Unrequested image'); };
  root.render(<LocalFileAction.Provider value={file => window.localCalls.push('open ' + file)}>
    <WorkAttachmentTile source={{type: 'localImage', name: path, path}} endpoint="work" inline />
  </LocalFileAction.Provider>);
};
window.unmount = () => root.unmount();
` }, bundle: true, write: false, jsx: 'automatic', format: 'esm', outfile: 'thumbnail.js', define: { 'process.env.NODE_ENV': '"production"' } });
const worker = await readFile('node_modules/pdfjs-dist/build/pdf.worker.min.mjs');
const server = createServer((req, res) => {
  if (req.url === '/pdf.worker.min.js') {
    res.setHeader('Content-Type', 'text/javascript');
    return res.end(worker);
  }
  const file = bundle.outputFiles.find(file => file.path.replaceAll('\\', '/').endsWith(req.url));
  res.setHeader('Content-Type', file ? req.url.endsWith('.css') ? 'text/css' : 'text/javascript' : 'text/html');
  res.end(file ? file.contents : '<link rel="stylesheet" href="/thumbnail.css"><div id="root" style="margin-top:2000px"></div><script type="module" src="/thumbnail.js"></script>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
try {
  const page = await browser.newPage(); page.setDefaultTimeout(10000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(() => typeof window.unmount === 'function').catch(error => { console.log(errors); throw error; });
  assert.equal(await page.evaluate(() => window.previewCalls), 0, 'Offscreen thumbnails must not fetch');
  await page.locator('#root').scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelector('img')?.naturalWidth > 0);
  const size = await page.locator('img').first().evaluate(image => ({ width: image.naturalWidth, height: image.naturalHeight }));
  assert.ok(size.width <= 208 && size.height <= 152, `Retained thumbnail is bounded: ${JSON.stringify(size)}`);
  assert.equal(await page.evaluate(() => window.previewCalls), 1);
  await page.evaluate(() => window.showLocal());
  await page.waitForFunction(() => window.urls.length === 2 && document.querySelector('img')?.naturalWidth > 0);
  assert.deepEqual(await page.evaluate(() => window.localCalls), ['/work/result.png', 'local-preview']);
  assert.equal(await page.evaluate(() => window.previewCalls), 1, 'Local results do not use the cloud preview API');
  await page.evaluate(() => window.showChangedPdf());
  await page.waitForFunction(() => window.localCalls.includes('pdf'));
  assert.deepEqual(await page.evaluate(() => window.localCalls.slice(-2)), ['failed read', 'pdf'],
    'A failed PDF range must release the thumbnail handle before unmount');
  await page.evaluate(() => { window.localCalls = []; window.showWorkImage('small.png'); });
  await page.locator('button img').click();
  await page.getByRole('dialog').waitFor();
  await page.evaluate(() => window.showWorkImage('pending.png'));
  await page.waitForFunction(() => !!window.finishPending);
  await page.getByRole('dialog').waitFor({state: 'detached'});
  await page.evaluate(() => window.showWorkImage('large.png'));
  await page.getByRole('button', {name: /large\.png/}).waitFor();
  assert.deepEqual(await page.evaluate(() => window.localCalls), ['large.png'],
    'An oversized inline image releases its handle without reading the payload');
  await page.evaluate(() => window.finishPending());
  await page.getByRole('button', {name: /large\.png/}).click();
  assert.deepEqual(await page.evaluate(() => window.localCalls), ['large.png', 'open large.png']);
  assert.equal(await page.locator('img').count(), 0, 'A late thumbnail must not replace the new file');
  await page.evaluate(() => window.showWorkImage('small.png'));
  await page.locator('button img').waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0, 'Changing files must not reopen the lightbox');
  await page.evaluate(() => window.unmount());
  assert.deepEqual(await page.evaluate(() => window.revoked), await page.evaluate(() => window.urls), 'Unmount releases every thumbnail URL');
  assert.deepEqual(errors, []);
  console.log(`PASS: offscreen deferral, 4096x3072 -> ${size.width}x${size.height}, object URL cleanup.`);
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
