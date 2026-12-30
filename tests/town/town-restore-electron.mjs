// Real Electron preload, trusted IPC, Town client and disk. Home and Town are local fixtures.
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import electronPath from 'electron';
import { build } from 'esbuild';
import { launchDesktop } from '../support/electron-lifecycle.mjs';

const directory = await mkdtemp(path.join(os.tmpdir(), 'town-restore-'));
const profile = path.join(directory, 'profile');
const main = path.join(directory, 'main.cjs');
const preload = path.join(directory, 'preload.cjs');
const options = { bundle: true, platform: 'node', external: ['electron'] };

async function run(environment, reopening) {
  const define = { PORTAL_DESKTOP_ENVIRONMENT: JSON.stringify(environment) };
  await build({ ...options, define, entryPoints: ['desktop/preload/preload.ts'], outfile: preload });
  await build({ ...options, define, outfile: main, stdin: { resolveDir: process.cwd(), contents: `
    import { app, BrowserWindow, safeStorage } from 'electron';
    import { createDesktopTown } from './desktop/main/town/desktop';
    import { createTrustedHandler } from './desktop/main/app/ipc';
    import { MutationQueue } from './desktop/main/app/mutations';
    import { ENVIRONMENT } from './desktop/shared/environment';

    const profile = process.env.PORTAL_DESKTOP_USER_DATA;
    app.setPath('userData', profile);
    app.setPath('sessionData', profile);
    const calls = globalThis.calls = [];
    const errorLog = { info() {}, report(channel, error) { return String(error); } };
    const store = {
      connectionAllowed: false,
      savedConnection: { homeAccountId: 'owner', endpoint: 'https://example.test/willow', being: 'willow' },
      settings: { being: 'willow' },
      get connection() { return this.connectionAllowed ? this.savedConnection : null; },
    };
    const token = 'town-fixture-only-' + ENVIRONMENT;
    const town_id = 't_' + ENVIRONMENT;
    async function fetcher(input, init) {
      const url = new URL(input);
      calls.push(url.pathname);
      if (url.pathname === '/api/client/pair/confirm')
        return Response.json({ ok: true, token, town_id });
      if (url.pathname === '/api/client/stream' && url.searchParams.get('token') === token) {
        const hello = JSON.stringify({ anonymous: false, token_kind: 'client', town_id });
        return new Response(new ReadableStream({ start(controller) {
          controller.enqueue(new TextEncoder().encode('event: hello\\ndata: ' + hello + '\\n\\n'));
        }}), { headers: { 'Content-Type': 'text/event-stream' } });
      }
      if (url.pathname === '/api/scrolls' && new Headers(init.headers).get('Authorization') === 'Bearer ' + token)
        return Response.json({ scrolls: [] });
      return Response.json({ error: 'missing credentials' }, { status: 401 });
    }
    app.whenReady().then(async () => {
      const secretStorage = app.commandLine.hasSwitch('use-mock-keychain') ? safeStorage : {
        isEncryptionAvailable: () => true,
        encryptString: value => Buffer.from(value).reverse(),
        decryptString: value => value.reverse().toString(),
      };
      const town = await createDesktopTown({
        directory: profile, store, legacyConnection: store.savedConnection, secretStorage, fetcher, errorLog,
        accountId: () => store.savedConnection.homeAccountId, publish() {}, notify() {}, open() {},
      });
      globalThis.townStarted = Boolean(town);
      globalThis.select = async (allowed, account = 'owner', being = 'willow') => {
        store.connectionAllowed = allowed;
        store.savedConnection = { homeAccountId: account, being, endpoint: 'https://example.test/' + being };
        await town.connectionChanged();
      };
      app.on('before-quit', () => town?.dispose());
      const win = new BrowserWindow({ show: false, webPreferences: { preload: ${JSON.stringify(preload)} } });
      const handle = createTrustedHandler({
        window: () => win, shellURL: () => 'about:blank', isQuitting: () => false,
        recoveryBlocked: () => false, errorLog,
      });
      town?.registerIpc(handle, new MutationQueue().run);
      await win.loadURL('about:blank');
    });
  ` } });
  const app = await launchDesktop({
    executablePath: electronPath, args: [main],
    env: { ...process.env, PORTAL_DESKTOP_USER_DATA: profile, PORTAL_DESKTOP_TEST_MOCK_KEYCHAIN: '1' },
  });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.beings);
    const select = (...args) => app.evaluate((_, args) => globalThis.select(...args), args);
    const calls = () => app.evaluate(() => globalThis.calls);
    if (environment === 'cn') {
      assert.equal(await app.evaluate(() => globalThis.townStarted), false);
      assert.equal(await page.evaluate(() => typeof window.beings.town), 'undefined');
      assert.deepEqual(await calls(), []);
      console.log('PASS cn left Town disabled and sent no requests');
      return;
    }
    const read = () => page.evaluate(() => window.beings.town({ kind: 'scrolls' }));
    const checkConnected = async () => {
      await page.waitForFunction(async () => (await window.beings.townLive()).phase === 'connected');
      assert.equal(await page.evaluate(async () => (await window.beings.townAuth()).beingId), 't_' + environment);
      assert.equal((await read()).ok, true);
    };
    assert.equal((await read()).code, 'restoring');
    assert.equal(await page.evaluate(async () => (await window.beings.townAuth()).restoring), true);
    assert.deepEqual(await calls(), []);
    await select(true);
    if (!reopening) {
      assert.equal((await read()).code, 'unpaired');
      assert.deepEqual(await calls(), []);
      await page.evaluate(() => window.beings.pairTown({ beingId: 'willow', code: 'ABC123' }));
    }
    await checkConnected();
    const beforeSwitch = await calls();
    await select(false);
    assert.equal((await read()).code, 'restoring');
    await select(true, 'other');
    assert.equal((await read()).code, 'unpaired');
    await select(true, 'owner', 'river');
    assert.equal((await read()).code, 'unpaired');
    assert.deepEqual(await calls(), beforeSwitch);
    await select(true);
    await checkConnected();
    assert.deepEqual((await calls()).slice(beforeSwitch.length), ['/api/client/stream', '/api/scrolls']);
    if (environment === 'dev' && reopening) {
      await page.evaluate(() => window.beings.saveTownToken(''));
      await select(false);
      await select(true);
      assert.equal((await read()).code, 'unpaired');
    }
    console.log('PASS', environment, reopening ? 'reopened' : 'paired', 'and restored the original Being');
  } finally {
    await app.close();
  }
}

try {
  await run('pre', false);
  await run('dev', false);
  // Even a forced shared test profile must remain untouched by the CN build.
  const files = async () => (await readdir(profile)).filter(file => file.startsWith('town-credential')).sort();
  const names = await files();
  assert.equal(names.length, 2);
  const copies = await Promise.all(names.map(name => readFile(path.join(profile, name))));
  await run('cn', false);
  assert.deepEqual(await files(), names);
  for (const [index, name] of names.entries())
    assert.ok(copies[index].equals(await readFile(path.join(profile, name))));
  await run('dev', true);
  await run('pre', true);
} finally {
  await rm(directory, { recursive: true, force: true });
}
