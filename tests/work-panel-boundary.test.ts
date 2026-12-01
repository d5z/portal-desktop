// A throw in one Work region stays there. The other region keeps drawing, and the log line carries the prefix.
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { afterEach, expect, it } from 'vitest';

// Playwright looks for browsers under HOME. The gate runs with a temporary HOME, so point at the
// copy already installed for this user. Nothing is downloaded or written there.
if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
  const installed = path.join(os.userInfo().homedir, 'Library/Caches/ms-playwright');
  if (existsSync(installed)) process.env.PLAYWRIGHT_BROWSERS_PATH = installed;
}

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

it('shows the fallback only in the region that threw, and writes one [work-render-error] line', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'work-panel-boundary-'));
  roots.push(root);
  const entry = path.join(root, 'entry.tsx');
  await writeFile(entry, `
    import { createElement } from 'react';
    import { createRoot } from 'react-dom/client';
    import { WorkPanelBoundary } from ${JSON.stringify(path.resolve('desktop/renderer/app/components/work-panel-boundary.tsx'))};
    function Ok() { return createElement('p', null, '首页还在'); }
    function Boom() { throw new Error('goal.owner'); }
    createRoot(document.getElementById('root')!).render(createElement('main', null,
      createElement(WorkPanelBoundary, { name: '首页' }, createElement(Ok)),
      createElement(WorkPanelBoundary, { name: '目标', onHome: () => { document.body.dataset.home = '1'; } }, createElement(Boom)),
    ));
  `);
  await build({
    entryPoints: [entry], bundle: true, write: true, format: 'iife', outfile: path.join(root, 'app.js'),
    absWorkingDir: path.resolve('.'), nodePaths: [path.resolve('node_modules')],
    jsx: 'automatic', define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [{
      name: 'scss',
      setup(result) {
        result.onResolve({ filter: /\.scss$/ }, args => ({ path: args.path, namespace: 'scss' }));
        result.onLoad({ filter: /.*/, namespace: 'scss' }, () => ({ contents: 'export default new Proxy({}, { get: (_, key) => String(key) })', loader: 'js' }));
      },
    }],
  });
  await writeFile(path.join(root, 'index.html'), '<!doctype html><meta charset="utf-8"><div id="root"></div><script src="app.js"></script>');
  const server = createServer(async (request, response) => {
    const file = path.join(root, (request.url || '/').replace(/^\//, '') || 'index.html');
    const body = await import('node:fs/promises').then(fs => fs.readFile(file)).catch(() => undefined);
    if (!body) { response.writeHead(404); response.end(); return; }
    response.writeHead(200, { 'Content-Type': file.endsWith('.js') ? 'text/javascript' : 'text/html' });
    response.end(body);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const logged: string[] = [];
    page.on('console', message => { if (message.type() === 'error') logged.push(message.text()); });
    await page.goto(`http://127.0.0.1:${port}/index.html`);
    await page.getByText('这一块没显示出来').waitFor();
    expect(await page.getByText('首页还在').count()).toBe(1);
    const failed = page.locator('[data-panel-error="目标"]');
    expect(await failed.count()).toBe(1);
    expect(await page.locator('[data-panel-error="首页"]').count()).toBe(0);
    expect(await failed.innerText()).toContain('再试一次');
    expect(await failed.innerText()).toContain('回到首页');
    const lines = logged.filter(line => line.includes('[work-render-error]'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('[work-render-error] 目标');
    expect(lines[0]).toContain('goal.owner');
    await failed.getByRole('button', { name: '回到首页' }).click();
    expect(await page.evaluate(() => document.body.dataset.home)).toBe('1');
    expect(await page.getByText('首页还在').count()).toBe(1);
  } finally {
    await browser.close();
    server.close();
  }
});
