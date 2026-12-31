// pnpm run build:chat && node tests/chat/chat-sessions-electron.mjs --composer-drafts
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { appendFile, copyFile, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from 'playwright';
import { waitForChatReady } from '../support/desktop.mjs';

const sha = data => createHash('sha256').update(data).digest('hex');
const results = process.env.DRAFT_EVIDENCE || 'test-results/composer-drafts';
const trace = path.join(results, 'trace.jsonl');
const log = event => appendFile(trace, JSON.stringify({time:new Date().toISOString(), ...event}) + '\n');
const quote = '甲的未发报价', contract = '乙的未发合同', edit = '甲的未发报价，周四取件';

async function inspectComposer() {
  const request = req => new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const queue = await request(indexedDB.open('portal-scene-outbox'));
  const queued = await request(queue.transaction('sends').objectStore('sends').count());
  queue.close();
  const app = window.fixtureApp;
  const scene = app.snapshot.chatScene.scene_id;
  const scope = new URL(app.chatSource).searchParams.get('chat_cache_scope');
  const image = document.querySelector('.pending-file-preview');
  let preview;
  if (image) {
    await image.decode();
    const bytes = await (await fetch(image.src)).arrayBuffer();
    preview = {width:image.naturalWidth, height:image.naturalHeight,
      sha256:new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).toHex()};
  }
  let sourceToken, documentHash;
  // Read only. Looking up the token in the *warm* main process would itself persist the source.
  if (image && (await indexedDB.databases()).some(db => db.name === 'portal-composer-drafts')) {
    const db = await request(indexedDB.open('portal-composer-drafts'));
    const files = await request(db.transaction('files').objectStore('files').get(JSON.stringify([scope, scene])));
    db.close();
    const document = files?.find(file => file.name === 'terms.txt');
    if (document) {
      sourceToken = document.sourceToken;
      documentHash = new Uint8Array(await crypto.subtle.digest('SHA-256', await document.blob.arrayBuffer())).toHex();
    }
  }
  return {account:app.homeState.accountId, scene, scope, sourceToken, documentHash,
    text:document.querySelector('#input').editor.getMarkdown(), queued, preview,
    attachments:[...document.querySelectorAll('.pending-file .remove')].map(button => button.ariaLabel)};
}

function running(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}

export async function testComposerDrafts(directory) {
  await mkdir(results, { recursive:true });
  await writeFile(trace, '');
  const image = path.join(directory, 'proof.png'), document = path.join(directory, 'terms.txt');
  await copyFile('resources/branding/logo.png', image);
  await writeFile(document, '报价附件，尚未发送');
  const imageHash = sha(await readFile(image)), docHash = sha(await readFile(document));
  await log({event:'fixtures', 'proof.png':imageHash, 'terms.txt':docHash});
  const errors = [], posts = [];
  let main, originalToken;
  for (const phase of ['warm','cold','after-crash','other-account','original-account']) {
    const account = phase === 'other-account' ? 'bob' : 'alice';
    const app = await electron.launch({ args:[path.join(directory, 'main.cjs'), '--use-mock-keychain'],
      env:{...process.env, FIXTURE_ACCOUNT:account, PORTAL_ATTACHMENT_HEART_BASE_URL:'https://fixture.test',
        PORTAL_ATTACHMENT_GATEWAY_URL:'https://gateway.fixture.test'} });
    const child = app.process();
    let renderer, crash = false;
    try {
      const page = await app.firstWindow();
      page.setDefaultTimeout(25000);
      page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => {
        const route = new URL(request.url()).pathname;
        if (request.method() === 'POST' && ['/api/chat/stream','/api/attachments','/api/attachment-messages'].includes(route))
          posts.push(route);
      });
      await waitForChatReady(page);
      await page.waitForFunction(() => !window.fixtureApp.chatLoading);
      const identity = await app.evaluate(({ app, BrowserWindow }) => ({
        renderer:BrowserWindow.getAllWindows()[0].webContents.getOSProcessId(),
        profile:app.getPath('userData'), electron:process.versions.electron, chrome:process.versions.chrome,
      }));
      renderer = identity.renderer;
      assert.equal(identity.profile, path.join(directory, 'profile'));
      await log({...identity, profile:path.basename(directory), event:'start', phase, account, pid:child.pid});
      const input = page.locator('#chat-frame #input');
      const select = id => page.evaluate(id => window.fixtureApp.changeChatSession('select', id), id);
      const second = 'feishu-shared';
      main ??= await page.evaluate(() => window.fixtureApp.snapshot.chatScene.scene_id);
      async function capture(label, text, files = false) {
        if (text) {
          await page.waitForFunction(({ text, files }) => document.querySelector('#input').editor.getMarkdown() === text &&
            (!files || document.querySelector('.pending-file-preview')?.naturalWidth), { text, files },
            { timeout:4000 }).catch(error => { if (error.name !== 'TimeoutError') throw error; });
        }
        const shot = phase + '-' + label + '.png';
        await page.screenshot({path:path.join(results, shot), animations:'disabled'});
        const { sourceToken, ...actual } = await page.evaluate(inspectComposer);
        const received = await app.evaluate(() => globalThis.fixture.requests.length);
        await log({event:'capture', phase, shot, pid:child.pid, renderer, ...actual, received, posts});
        assert.deepEqual(posts, []);
        assert.equal(actual.account, account);
        assert.equal(actual.queued, 0);
        assert.equal(received, 0);
        assert.equal(actual.scene, label.startsWith('B') ? second : main);
        if (phase !== 'warm' && label !== 'cleared') {
          const ownsSource = account === 'alice' && actual.scene === main;
          if (ownsSource && actual.preview) {
            assert.equal(actual.documentHash, docHash);
            assert.ok(sourceToken);
            originalToken ??= sourceToken;
            assert.ok(originalToken === sourceToken);
          }
          if (originalToken) {
            const source = await app.evaluate((_, token) => globalThis.fixture.source(token), originalToken);
            await log({event:'sourcePaths', phase, account, scene:actual.scene, matchesOriginal:source === document});
            assert.equal(source, ownsSource ? document : null);
          }
        }
        return [actual.text, actual.preview?.sha256, actual.attachments];
      }
      const expected = text => [text, imageHash, ['移除 proof.png','移除 terms.txt']];
      const plain = text => [text, undefined, []];
      if (phase === 'warm') {
        await input.fill(quote);
        await page.locator('#file-input').setInputFiles([image, document]);
        await page.locator('.pending-file-preview').waitFor();
        await select(second);
        assert.deepEqual(await capture('B', ''), plain(''));
        await input.fill(contract);
        assert.deepEqual(await capture('B-written', contract), plain(contract));
        await select(main);
        assert.deepEqual(await capture('A', quote, true), expected(quote));
        const hidden = await app.evaluate(({BrowserWindow}) => {
          const window = BrowserWindow.getAllWindows()[0];
          window.hide();
          return !window.isVisible();
        });
        assert.equal(hidden, true);
        const shown = await app.evaluate(({BrowserWindow}) => {
          const window = BrowserWindow.getAllWindows()[0];
          window.show();
          return {visible:window.isVisible(), renderer:window.webContents.getOSProcessId()};
        });
        await log({event:'hide-show', pid:child.pid, hidden, ...shown});
        assert.deepEqual(shown, {visible:true, renderer});
        assert.deepEqual(await capture('shown', quote, true), expected(quote));
      } else {
        const other = account === 'bob';
        const text = phase === 'cold' ? quote : edit;
        const first = await capture('A', other ? '' : text, !other);
        await select(second);
        const next = await capture('B', other ? '' : contract);
        assert.deepEqual(first, other ? plain('') : expected(text));
        assert.deepEqual(next, plain(other ? '' : contract));
        await select(main);
        if (other) {
          await input.fill('另一个账号的草稿');
          assert.deepEqual(await capture('own', '另一个账号的草稿'), plain('另一个账号的草稿'));
        } else {
          await page.locator('.pending-file-open').click();
          await page.locator('dialog[open] img[alt="proof.png"]').waitFor();
          await page.screenshot({path:path.join(results, phase + '-preview.png'), animations:'disabled'});
          await page.keyboard.press('Escape');
        }
        if (phase === 'cold') {
          await input.fill(edit);
          assert.deepEqual(await capture('edited', edit, true), expected(edit));
          crash = true;
        }
        if (phase === 'original-account') {
          await page.locator('.pending-file .remove').first().click();
          await page.locator('.pending-file .remove').click();
          await input.fill('');
          await page.reload();
          await waitForChatReady(page);
          assert.deepEqual(await capture('cleared', ''), plain(''));
        }
      }
      assert.deepEqual(errors, []);
    } finally {
      const exit = once(child, 'exit');
      if (crash) child.kill('SIGKILL');
      else await app.close();
      const [code, signal] = await exit;
      for (let i = 0; renderer && running(renderer) && i < 100; i++) await delay(25);
      const stopped = !running(child.pid) && (!renderer || !running(renderer));
      await log({event:'exit', phase, pid:child.pid, renderer, code, signal, stopped});
      assert.equal(stopped, true);
      if (crash) assert.equal(signal, 'SIGKILL');
      else assert.equal(code, 0);
    }
    if (crash) {
      await unlink(image);
      await log({event:'removed-original-image', name:path.basename(image)});
    }
  }
  console.log('PASS desktop drafts: scene switch, hide/show, process exit, account isolation, crash recovery, no delivery');
}
