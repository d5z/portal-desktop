// node tests/attachments/delivery-download-ui.mjs [before|after]
// Browser download events, saved bytes and live preview text are measured separately.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { build } from '../../scripts/renderer-build.mjs';

const phase = process.argv[2] ?? 'latest';
assert(['before', 'after', 'latest'].includes(phase));
const output = 'test-results/pb93-v2/download/' + phase;
await mkdir(output, { recursive: true });
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const versions = ['QA-NORTH-V1\n合成件 北岸 第一版', 'QA-NORTH-V2\n合成件 北岸 第二版'];
const [a, b] = versions.map(sha);
const file = {
  path: 'north/note.txt',
  name: 'note.txt',
  size: Buffer.byteLength(versions[0]),
  url: 'https://home.beings.town/v1/me/files/content?path=north%2Fnote.txt',
  content_type: 'text/plain',
  sha256: a,
};
assert.equal(file.size, Buffer.byteLength(versions[1]));
assert.notEqual(a, b);
const bundle = await build({
  stdin: {
    loader: 'tsx',
    resolveDir: process.cwd(),
    contents: `
      import { createRoot } from 'react-dom/client';
      import { ChatMessageMarkdown } from './desktop/renderer/shared/components/markdown';
      import { HomeFileLink } from './desktop/renderer/shared/components/being-files';
      import { WebFilePreviews } from './web/file-previews';
      import './desktop/renderer/chat/document.scss';
      import './web/chat.scss';
      const portal = { api: location.origin + '/', home: location.origin + '/', clientId: 'fixture' };
      const connection = { endpoint: 'fixture', name: 'fixture', beingId: 'chat', portalAccount: { user: 'A', portal } };
      const file = ${JSON.stringify(file)};
      if (location.search === '?unknown') delete file.sha256;
      const receipt = {type:'being.files', version:1, files:[file]};
      createRoot(document.querySelector('#root')).render(
        <WebFilePreviews connection={connection}>
          <div className="chat-root">
            {location.search === '?plain'
              ? <HomeFileLink path={file.path}>{file.name}</HomeFileLink>
              : <ChatMessageMarkdown content={JSON.stringify(receipt)}/>}
          </div>
        </WebFilePreviews>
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
const results = { browser: browser.version(), errors: [], unexpected: [], records: [] };
try {
  for (const lang of ['zh', 'en']) {
    const page = await browser.newPage({
      locale: lang,
      serviceWorkers: 'block',
      acceptDownloads: true,
      viewport: { width: 1040, height: 720 },
      reducedMotion: 'reduce',
    });
    page.setDefaultTimeout(8000);
    page.on('pageerror', (error) => results.errors.push(error.message));
    // Intercept the entire page, including assets. No live Home, personal profile or socket.
    const origin = 'http://127.0.0.1:7123';
    let disk, reads;
    await page.route('**/*', (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === origin) {
        if (url.pathname === '/')
          return route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><html lang="${lang}"><link rel="stylesheet" href="/stdin.css"><div id="root"></div><script type="module" src="/stdin.js"></script>`,
          });
        const asset = bundle.outputFiles.find((item) => item.path.endsWith(url.pathname));
        if (asset)
          return route.fulfill({
            contentType: url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript',
            body: Buffer.from(asset.contents),
          });
        if (request.headers()['x-being-expected-user'] === 'A') {
          if (url.pathname === '/v1/me')
            return route.fulfill({
              json: {
                user: { id: 'A' },
                being: { id: 'profile', being_id: 'chat' },
                lifecycle: { filesystem: 'enabled' },
                files_enabled: true,
                storage_enabled: true,
                storage: { status: 'ready' },
              },
            });
          if (
            url.pathname === '/v1/me/files/content' &&
            url.searchParams.get('path') === file.path
          ) {
            reads.push(sha(versions[disk]));
            return route.fulfill({ contentType: 'text/plain', body: versions[disk] });
          }
        }
      }
      results.unexpected.push(url.pathname);
      return route.abort();
    });
    for (const mode of ['delivered', 'cached', 'changed', 'unknown', 'plain']) {
      const id = lang + '-' + mode;
      disk = ['delivered', 'cached'].includes(mode) ? 0 : 1;
      reads = [];
      await page.goto(origin + '/?' + mode);
      if (mode === 'plain') await page.locator('[data-slot=home-file-link]').click();
      else {
        const card = page.locator('[data-slot=file-card]');
        await card
          .getByText(mode === 'changed' ? /源文件已变更|Source file changed/ : /QA-NORTH-V/)
          .first()
          .waitFor();
        if (mode === 'cached') disk = 1;
        await card.locator('[data-slot=file-card-open]').click();
      }
      const modal = page.locator('.web-file-dialog[open]');
      const text = await modal.locator('.client-file-body pre').innerText();
      const notice = (await modal.locator('[data-slot=delivery-version]').allInnerTexts()).join('');
      const button = modal.locator('header button').first();
      const label = await button.innerText();
      const current = mode === 'changed' || mode === 'unknown';
      const expectedLabel = current
        ? lang === 'zh'
          ? '下载当前版本'
          : 'Download current version'
        : lang === 'zh'
          ? '下载原件'
          : 'Download original';
      const expected = ['delivered', 'cached'].includes(mode) ? a : b;
      const expectedNotice = {
        delivered: lang === 'zh' ? '交付版本' : 'Delivered version',
        cached: lang === 'zh' ? '交付版本' : 'Delivered version',
        changed: lang === 'zh' ? '当前显示的是现稿' : 'Showing the current file',
        unknown: lang === 'zh' ? '交付时未提供摘要' : 'No delivery checksum',
      }[mode];
      const noticeOK =
        mode === 'plain'
          ? !notice
          : notice.includes(expectedNotice) &&
            (mode === 'unknown' || notice.includes(a.slice(0, 8))) &&
            (mode !== 'changed' || notice.includes(b.slice(0, 8)));
      await page.screenshot({ path: output + '/' + id + '.png', animations: 'disabled' });
      const diskAtOpen = sha(versions[disk]);
      // Change the path after rendering. Download must save this modal's snapshot.
      disk = expected === a ? 1 : 0;
      const count = reads.length;
      const event = page.waitForEvent('download');
      await button.click();
      const download = await event;
      const saved = output + '/' + id + '.txt';
      await download.saveAs(saved);
      const bytes = await readFile(saved);
      const checks = {
        notice: noticeOK,
        label: label === expectedLabel,
        rendered: sha(text) === expected,
        filename: download.suggestedFilename() === file.name,
        downloaded: sha(bytes) === expected,
        sameBytes: Buffer.from(text).equals(bytes),
        noReread: count === reads.length,
      };
      const row = {
        id,
        receipt: ['plain', 'unknown'].includes(mode) ? null : a,
        diskAtOpen,
        diskAtDownload: sha(versions[disk]),
        reads,
        text,
        notice,
        label,
        expectedLabel,
        expected,
        rendered: sha(text),
        downloaded: sha(bytes),
        filename: download.suggestedFilename(),
        checks,
        pass: Object.values(checks).every(Boolean),
      };
      results.records.push(row);
      console.log(
        row.pass ? 'PASS' : 'FAIL',
        id,
        label,
        row.rendered,
        row.downloaded,
        JSON.stringify(checks),
      );
    }
    await page.close();
  }
  assert.equal(results.records.length, 10);
  assert.deepEqual(results.errors, []);
  assert.deepEqual(results.unexpected, []);
  assert.deepEqual(
    results.records.filter((r) => !r.pass).map((r) => r.id),
    [],
  );
} finally {
  await browser.close();
  await writeFile(output + '/downloads.json', JSON.stringify(results, null, 2) + '\n');
}
