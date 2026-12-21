// Exercise the installed shell, native menus, settings persistence and inline chat view.
import assert from 'node:assert/strict';
import { selectPluginFixture } from '../support/plugin-fixture.mjs';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { desktopExecutable, waitForChatReady } from '../support/desktop.mjs';
import { launchDesktop } from '../support/electron-lifecycle.mjs';

const executablePath = await desktopExecutable();
const profile = await mkdtemp(path.join(os.tmpdir(), 'town-languages-'));
const env = { ...process.env, PORTAL_DESKTOP_USER_DATA: profile, PORTAL_DESKTOP_TEST_MOCK_KEYCHAIN: '1' };
const scene = 'desktop-language-test';
const original = '保留原文 · original message';
const server = createServer((request, response) => {
  const url = new URL(request.url, 'http://localhost');
  if (url.pathname.endsWith('/api/stream/active')) return response.writeHead(204).end();
  const result = url.pathname.endsWith('/api/history')
    ? { messages: [{ scene_id: scene, seq: 1, role: 'user', content: original, at: '2026-01-02T03:04:05Z' }] }
    : { being_name: 'Willow', model: 'fixture', presets: [], sbs_enabled: false };
  response.writeHead(200, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(result));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const errors = [];
let app;
try {
  await mkdir('test-results', { recursive: true });
  await writeFile(path.join(profile, 'language'), 'zh');
  await writeFile(path.join(profile, 'chat-scene.json'), JSON.stringify({ scene_id: scene }));
  for (const [language, next] of [['zh', 'en'], ['en', 'zh'], ['zh', 'system'], ['system', null]]) {
    app = await launchDesktop({ executablePath, env });
    const page = await app.firstWindow();
    page.on('pageerror', error => errors.push(error.message));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const languages = await app.evaluate(({ app }) => app.getPreferredSystemLanguages());
    const automatic = languages.find(value => /^(en|zh)(-|$)/i.test(value)) || 'en';
    const english = language === 'system' ? /^en/i.test(automatic) : language === 'en';
    const tag = english ? 'en-US' : 'zh-CN';
    await page.locator('#options-trigger').waitFor();
    assert.equal(await page.locator('html').getAttribute('lang'), tag);
    assert.equal(await page.title(), 'Being');
    async function checkMenu(english) {
      if (process.platform === 'win32') return;
      const menu = await app.evaluate(({ Menu }) => Object.fromEntries(
        Menu.getApplicationMenu().items.map(item => [
          item.label, item.submenu?.items.map(child => child.label),
        ]),
      ));
      if (process.platform === 'darwin') assert(menu.Being.includes(english ? 'About Being' : '关于 Being'));
      const commands = english
        ? { Edit: 'Copy', View: 'Zoom In', Window: 'Minimize', Help: 'Check for Updates…' }
        : { 编辑: '复制', 视图: '放大', 窗口: '最小化', 帮助: '检查更新…' };
      for (const [name, command] of Object.entries(commands))
        assert(menu[name]?.includes(command), JSON.stringify(menu));
    }
    await checkMenu(english);
    if (next === 'en') {
      await page.evaluate(settings => window.beings.save(settings), {
        connectionLink: `http://127.0.0.1:${server.address().port}/willow/?token=local-language-test`,
        portalName: 'language-test', workspace: profile, backgroundEnabled: false, autoStart: false, allowExec: false, kitsEnabled: false,
      });
    }
    await waitForChatReady(page);
    if (next === 'en') {
      // Pin once in the fresh profile, then check the same entry across language changes and restarts.
      await page.locator('#rail-more-trigger').click();
      const more = page.getByRole('dialog', { name: '更多功能', exact: true });
      await more.getByRole('button', { name: '固定到左侧：篝火', exact: true }).click();
      await page.keyboard.press('Escape');
      await more.waitFor({ state: 'hidden' });
    }
    const bonfire = page.locator('[data-navigation-key="bonfire"]');
    assert.equal(await bonfire.getAttribute('aria-label'), english ? 'Bonfire' : '篝火');
    const state = await page.evaluate(() => window.beings.snapshot());
    assert.equal(state.chatScene.scene_id, scene);
    assert(!state.notice, state.notice);
    const frame = page.locator('#chat-frame');
    assert.equal(await page.locator('html').getAttribute('lang'), tag);
    await frame.getByRole('textbox', { name: english ? 'Message input' : '消息输入框', exact: true }).waitFor();
    await frame.getByText(original, { exact: true }).first().waitFor();
    await page.screenshot({ animations: 'disabled', scale: 'css', path: 'test-results/language-chat-' + language + '.png' });
    if (language === 'en' || language === 'zh') {
      const review = page.getByRole('dialog', { name: english ? 'Install client plugin' : '安装客户端插件' });
      await selectPluginFixture(app, profile);
      const request = page.evaluate(() => window.beings.plugins.importLocal());
      await review.waitFor();
      const cancel = review.getByRole('button', { name: english ? 'Cancel' : '取消', exact: true });
      assert.equal(await cancel.evaluate(el => el === document.activeElement), true);
      await review.getByRole('button', { name: english ? 'Install and enable' : '安装并启用', exact: true }).waitFor();
      if (english) assert.doesNotMatch(await review.innerText(), /\p{Script=Han}/u);
      await page.screenshot({ animations: 'disabled', scale: 'css', path: 'test-results/language-confirmation-' + language + '.png' });
      await page.keyboard.press('Escape');
      await review.waitFor({ state: 'hidden' });
      assert.equal(await request, undefined);
    }
    const input = frame.locator('#input');
    const draft = '未发送草稿 – ' + language;
    if (next) await input.fill(draft);
    const editor = await input.elementHandle();
    await page.locator('#options-trigger').click();
    await page.locator('#client-settings-button').click();
    await page.getByRole('tab', { name: english ? 'General' : '通用', exact: true }).click();
    const select = page.getByRole('combobox', { name: english ? 'Display language' : '界面语言', exact: true });
    assert.equal(await select.inputValue(), language);
    await page.screenshot({ animations: 'disabled', scale: 'css', path: 'test-results/language-desktop-' + language + '.png' });
    async function checkEnglishSettings() {
      for (const id of ['portal', 'town', 'work-agents', 'models', 'appearance', 'shortcuts', 'apps', 'plugins', 'general']) {
        await page.locator('#settings-tab-' + id).click();
        const panel = page.locator('#settings-panel-' + id);
        await panel.waitFor({ state: 'visible' });
        const text = await panel.innerText();
        assert.doesNotMatch(text.replaceAll('简体中文', ''), /\p{Script=Han}/u, id + ' has untranslated labels: ' + text);
        if (id === 'shortcuts') {
          await panel.getByRole('searchbox', { name: 'Search shortcuts' }).fill('Work and Town');
          await panel.getByRole('heading', { name: 'Work and Town' }).waitFor();
          assert.deepEqual(await panel.locator('.shortcut-settings-row strong').allTextContents(), ['Send Work message', 'Send Town message']);
        }
      }
    }
    if (language === 'en') await checkEnglishSettings();
    await assert.rejects(page.evaluate(() => window.beings.language('invalid')));
    assert.equal(await page.evaluate(() => window.beings.language()), language);
    if (next) {
      await select.selectOption(next);
      await page.waitForFunction(async value => await window.beings.language() === value, next);
      assert.equal(await readFile(path.join(profile, 'language'), 'utf8'), next);
      const nextEnglish = next === 'system' ? /^en/i.test(automatic) : next === 'en';
      const nextTag = nextEnglish ? 'en-US' : 'zh-CN';
      await page.locator('html[lang="' + nextTag + '"]').waitFor();
      await page.getByRole('combobox', { name: nextEnglish ? 'Display language' : '界面语言', exact: true }).waitFor();
      await page.getByRole('tab', { name: nextEnglish ? 'General' : '通用', exact: true }).waitFor();
      await checkMenu(nextEnglish);
      if (next === 'en') await checkEnglishSettings();
      await page.locator('#close-client-settings').click();
      await frame.getByRole('textbox', { name: nextEnglish ? 'Message input' : '消息输入框', exact: true }).waitFor();
      assert.equal(await bonfire.getAttribute('aria-label'), nextEnglish ? 'Bonfire' : '篝火');
      assert.equal(await editor.evaluate(el => el.isConnected), true);
      assert.equal(await input.innerText(), draft);
      assert.equal(await input.getAttribute('data-placeholder'), nextEnglish ? 'Message' : '消息');
      const current = (await page.evaluate(() => window.beings.snapshot())).chatScene;
      assert.equal(current.scene_id, scene);
      const title = nextEnglish ? 'Main chat' : '主对话';
      assert.equal(current.scene_meta.scene_label, title);
      await page.locator('.topbar').getByText(title, { exact: true }).first().waitFor();
      await frame.getByText(original, { exact: true }).first().waitFor();
      if (next === 'en') {
        await page.reload();
        await waitForChatReady(page);
        assert.equal(await page.locator('html').getAttribute('lang'), nextTag);
      }
    }
    await app.close();
    app = undefined;
  }
  assert.deepEqual(errors, []);
  console.log('PASS: packaged client language round trip, menus, settings, chat and preserved user text.');
} finally {
  if (app) await app.close();
  server.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
