import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { desktopExecutable } from '../support/desktop.mjs';
import { launchDesktop } from '../support/electron-lifecycle.mjs';

// Seed the old cross-origin partition, then exercise the real packaged shell offline.
const profile = await mkdtemp(path.join(os.tmpdir(), 'desktop-chat-upgrade-'));
const options = {
  executablePath: await desktopExecutable(),
  env: {
    ...process.env,
    PORTAL_DESKTOP_USER_DATA: profile,
    PORTAL_DESKTOP_TEST_MOCK_KEYCHAIN: '1',
  },
};
const endpoint = 'http://127.0.0.1:1/archive';
let app, page;
try {
  app = await launchDesktop(options);
  page = await app.firstWindow();
  await page.waitForFunction(() => window.beings);
  const { scene_id } = JSON.parse(await readFile(path.join(profile, 'chat-scene.json'), 'utf8'));
  const [legacy] = await Promise.all([
    page.waitForEvent('framenavigated', (f) => f.url() === 'beings://chat/legacy-storage.html'),
    page.evaluate(() => {
      const frame = document.createElement('iframe');
      frame.src = 'beings://chat/legacy-storage.html';
      document.body.append(frame);
    }),
  ]);
  const seedHistory = async ({ endpoint, scene_id, partial }) => {
    const seed = async (name, stores, fill) => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open(name, 1);
        req.onupgradeneeded = () => {
          for (const [store, keyPath] of Object.entries(stores))
            req.result.createObjectStore(store, { keyPath });
        };
        req.onerror = () => reject(req.error);
        req.onsuccess = () => resolve(req.result);
      });
      const tx = db.transaction(Object.keys(stores), 'readwrite');
      fill(tx);
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
      });
      db.close();
    };
    if (partial) {
      // Simulate a previously committed batch with a more recent local edit.
      await seed(
        'loom-history-' + encodeURIComponent(endpoint),
        { messages: 'seq', meta: 'key' },
        (tx) => {
          tx.objectStore('messages').put({
            seq: 2,
            scene_id,
            role: 'being',
            content: '保留本地更新',
            at: '2026-09-01T12:00:00Z',
          });
        },
      );
      return;
    }
    await seed(
      'loom-history-' + encodeURIComponent(endpoint),
      { messages: 'seq', meta: 'key' },
      (tx) => {
        for (let seq = 1; seq <= 321; seq++)
          tx.objectStore('messages').put({
            seq,
            scene_id,
            role: seq % 2 ? 'user' : 'being',
            at: '2026-09-01T12:00:00Z',
            content:
              seq === 1 ? '最早的离线记录' : seq === 321 ? '升级前最后一条消息' : '普通记录 ' + seq,
          });
        tx.objectStore('meta').put({ key: 'state', lastSeq: 319 });
      },
    );
    await seed('portal-scene-outbox', { sends: 'id' }, (tx) =>
      tx.objectStore('sends').put({
        id: 'historical-send',
        endpoint,
        scene: { sceneId: scene_id },
        text: '需要手动确认',
        createdAt: 1,
        phase: 'failed',
        files: [{ name: 'previous.txt', blob: new Blob(['preserved']) }],
      }),
    );
    localStorage.setItem('beings:scene-sbs:fixture', 'true');
  };
  await legacy.evaluate(seedHistory, { endpoint, scene_id, partial: false });
  await page.evaluate(seedHistory, { endpoint, scene_id, partial: true });
  const credential = await app.evaluate(
    ({ safeStorage }, endpoint) =>
      safeStorage
        .encryptString(
          JSON.stringify({ link: endpoint + '/?token=offline-fixture', directLoom: true }),
        )
        .toString('base64'),
    endpoint,
  );
  await app.close();
  app = undefined;
  await writeFile(
    path.join(profile, 'connection.json'),
    JSON.stringify({
      version: 1,
      settings: { backgroundEnabled: false, autoStart: false, workspace: profile },
      credential,
    }),
  );
  for (const first of [true, false]) {
    app = await launchDesktop(options);
    page = await app.firstWindow();
    page.setDefaultTimeout(12000);
    page.on('pageerror', (e) => console.error(e.message));
    const panel = page.locator('#chat-frame');
    await panel.getByText('升级前最后一条消息', { exact: true }).first().waitFor();
    assert.equal(await page.locator('iframe#chat-frame,iframe[src*="legacy-storage"]').count(), 0);
    const result = await page.evaluate(
      async ({ endpoint, first }) => {
        const read = async (name, store, key) => {
          const db = await new Promise((resolve, reject) => {
            const r = indexedDB.open(name);
            r.onsuccess = () => resolve(r.result);
            r.onerror = () => reject(r.error);
          });
          const tx = db.transaction(store, 'readwrite');
          const request = tx.objectStore(store).get(key);
          if (first && store === 'sends') tx.objectStore(store).delete(key);
          await new Promise((resolve, reject) => {
            tx.oncomplete = resolve;
            tx.onabort = () => reject(tx.error);
          });
          db.close();
          return request.result;
        };
        const history = 'loom-history-' + encodeURIComponent(endpoint);
        const row = await read(history, 'messages', 1);
        const meta = await read(history, 'meta', 'state');
        const send = await read('portal-scene-outbox', 'sends', 'historical-send');
        return [
          row.content,
          (await read(history, 'messages', 2)).content,
          meta.lastSeq,
          send ? await send.files[0].blob.text() : null,
          localStorage.getItem('beings:scene-sbs:fixture'),
        ];
      },
      { endpoint, first },
    );
    assert.deepEqual(result, [
      '最早的离线记录',
      '保留本地更新',
      319,
      first ? 'preserved' : null,
      'true',
    ]);
    if (first) {
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f');
      await page.locator('#chat-search-input').fill('最早的离线记录');
      await page
        .locator('#chat-search-panel button')
        .filter({ hasText: '最早的离线记录' })
        .first()
        .waitFor();
    }
    await app.close();
    app = undefined;
  }
  console.log(
    'PASS: legacy offline history, cursor, search, queued Blob and restart without replay.',
  );
} catch (error) {
  if (page && !page.isClosed())
    console.error(
      await page.evaluate(() => [
        document.querySelector('#chat-frame')?.innerText.slice(-450),
        localStorage.getItem('beings:chat-storage-v1'),
        document.body.innerText.slice(-250),
      ]),
    );
  throw error;
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
