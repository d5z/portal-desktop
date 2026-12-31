import assert from 'node:assert/strict';
import path from 'node:path';
import { waitForChatReady } from './desktop.mjs';

export async function runWorkspaceChat(app, page, output, url) {
  const chat = page.locator('#chat-view');
  const messages = chat.locator('#messages');
  const latestReply = messages.locator('[data-history-seq="40"]');
  const chatButton = page.locator('#rail-chat-trigger');
  const place = page.locator('#place-panel');
  const info = page.locator('#soul-card:modal');
  const openInfo = async () => {
    await page.locator('#options-trigger').click();
    await page.locator('#options-help').click();
    await page.locator('[data-chat-action="being"]').click();
    await info.getByText('willow-test').waitFor();
    await page.locator('.options-menu').waitFor({ state: 'hidden' });
    assert.ok(
      await info.evaluate((dialog) => {
        const bounds = dialog.getBoundingClientRect();
        return (
          Math.abs(bounds.x + bounds.width / 2 - innerWidth / 2) < 1 &&
          Math.abs(bounds.y + bounds.height / 2 - innerHeight / 2) < 1 &&
          dialog.contains(document.elementFromPoint(bounds.right - 16, innerHeight / 2))
        );
      }),
      'Being info is centered and hit-testable across the workspace',
    );
  };
  const native = async () => {
    // Browser layout publishes native bounds on the next frame after a modal changes.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    return app.evaluate(async ({ BrowserWindow }) => {
      const view = BrowserWindow.getAllWindows()[0].contentView.children.find(
        (view) => view.webContents,
      );
      return {
        visible: view.getVisible(),
        id: view.webContents.id,
        value: await view.webContents.executeJavaScript('document.querySelector("input").value'),
      };
    });
  };
  await waitForChatReady(page);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(920, 640),
  );
  const input = chat.locator('#input');
  await input.fill('未发送的草稿');
  await place.waitFor();
  await page.evaluate((url) => window.beings.openBrowser(url), url);
  await page.locator('#browser-title').filter({ hasText: 'Workspace browser' }).waitFor();
  await chat.waitFor({ state: 'hidden' });
  await page.locator('#browser-panel:not([data-animating])').waitFor();
  await place.waitFor();
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]
      .contentView.children.find((view) => view.webContents)
      .webContents.executeJavaScript('document.querySelector("input").value = "retained"'),
  );
  const before = await native();
  assert.equal(before.visible, true);
  await chatButton.click();
  await input.waitFor();
  await place.waitFor({ state: 'hidden' });
  assert.deepEqual(await native(), before);
  assert.equal(await input.innerText(), '未发送的草稿');
  await openInfo();
  assert.deepEqual(await native(), { ...before, visible: false });
  await page.keyboard.press('Escape');
  await info.waitFor({ state: 'hidden' });
  assert.deepEqual(await native(), before);
  await chatButton.click();
  await page.locator('#browser-panel').waitFor({ state: 'hidden' });
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1280, 800),
  );
  const fullWidth = (await chat.boundingBox()).width;
  for (const layout of ['bubble', 'flow']) {
    await page.evaluate((value) => window.workApp.setChatLayout(value), layout);
    await page.locator('#rail-work-trigger').click();
    await page.locator('#place-panel:not([data-animating]) [data-things-surface]').waitFor();
    // Sample the real transition at fixed times so the check is independent of the frame rate.
    const samples = await chatButton.evaluate(async (button) => {
      const view = document.querySelector('#chat-view');
      const place = document.querySelector('#place-panel');
      const row = view.querySelector('[data-history-seq="40"]');
      const input = view.querySelector('#input-area');
      button.click();
      await new Promise(requestAnimationFrame);
      const motions = [view, place].flatMap((node) => node.getAnimations());
      for (const motion of motions) motion.pause();
      const samples = [0, 50, 100, 200, 320].map((time) => {
        for (const motion of motions) motion.currentTime = time;
        const pane = view.getBoundingClientRect();
        const composer = input.getBoundingClientRect();
        return {
          width: pane.width,
          reply: row.clientWidth,
          fits: composer.left >= pane.left && composer.right <= pane.right,
        };
      });
      for (const motion of motions) motion.finish();
      return samples;
    });
    assert.ok(samples[0].width < samples[1].width && samples[1].width < samples.at(-1).width);
    assert.ok(
      samples.every((sample) => sample.fits),
      'Composer stays inside the expanding pane',
    );
    await place.waitFor({ state: 'detached' });
    assert.equal((await chat.boundingBox()).width, fullWidth);
    const width = await latestReply.evaluate((row) => row.clientWidth);
    assert.ok(
      samples.every((sample) => sample.reply === width),
      layout + ' lays out the reply once',
    );
    assert.ok(
      await messages.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop <= 2),
    );
  }
  await page.locator('#toggle-being-info').click();
  await page.locator('#being-info').waitFor();
  await page.locator('#rail-work-trigger').click();
  await place.waitFor();
  await input.waitFor();
  await openInfo();
  await page.screenshot({ path: path.join(output, 'workspace-chat-info.png') });
  await page.mouse.click(30, 350);
  await info.waitFor({ state: 'hidden' });
  await place.waitFor();
  assert.ok((await chat.boundingBox()).width < fullWidth);
  const composer = await input.elementHandle();
  await chatButton.click();
  await place.waitFor({ state: 'hidden' });
  await page.locator('#being-info').waitFor({ state: 'hidden' });
  assert.equal((await chat.boundingBox()).width, fullWidth);
  assert.ok(
    await composer.evaluate((node) => node === document.querySelector('#chat-frame #input')),
  );
  assert.equal(await input.innerText(), '未发送的草稿');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => {
    const state = async () => ({
      authenticated: true,
      binding: 'matched',
      viewer: 'page',
      computer: { status: 'running' },
    });
    window.workApp.api.home = {
      state,
      refresh: state,
      subscribe: () => () => {},
      bounds: async () => {},
    };
  });
  await page.locator('#toggle-being-info').click();
  await page.locator('#being-computer-tab').click();
  await page.getByRole('button', { name: '放大展示云端浏览器' }).click();
  const cloud = page.locator('.cloud-browser-pane');
  await cloud.waitFor();
  await chatButton.click();
  await cloud.waitFor({ state: 'hidden' });
  await page.locator('#toggle-being-info').click();
  await page.locator('#being-profile-panel').waitFor();
  assert.ok(await cloud.isHidden());
  await chatButton.click();

  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(760, 700),
  );
  await page.locator('#rail-work-trigger').click();
  await page.locator('#place-panel:not([data-animating]) [data-things-surface]').waitFor();
  await messages.evaluate((el) => {
    el.scrollTop -= 280;
  });
  // Only measure after the chat has left bottom-follow in the stacked layout.
  await chat.locator('#chat-jump-latest').waitFor();
  const latest = await latestReply.elementHandle();
  const readingTop = (await latest.boundingBox()).y;
  await page.locator('#toggle-split-chat').click();
  await chat.waitFor({ state: 'hidden' });
  assert.equal(await chatButton.getAttribute('aria-keyshortcuts'), null);
  const mainChat = page.locator('.rail-being');
  assert.match(await mainChat.getAttribute('aria-keyshortcuts'), /Control\+1/);
  await chatButton.press('Enter');
  await input.waitFor();
  await place.waitFor();
  assert.ok(
    await latest.evaluate((node) => node.isConnected),
    'Restoring chat keeps the rendered reply',
  );
  assert.ok(
    Math.abs((await latest.boundingBox()).y - readingTop) < 2,
    'Restoring chat keeps the reading position',
  );
  await page.locator('#toggle-split-chat').click();
  await chat.waitFor({ state: 'hidden' });
  await page.keyboard.press('Control+1');
  await input.waitFor();
  assert.ok(await mainChat.isDisabled(), 'The main chat is already visible');
  await place.waitFor();
  await page.evaluate(() => {
    window.workApp.work.views.start('new');
    window.workApp.work.views.updateDraft({ name: '保留未保存的视图' });
  });
  const unsaved = page.getByRole('dialog', { name: '保存视图修改？' });
  await chatButton.click();
  await unsaved.getByRole('button', { name: '继续编辑' }).click();
  await place.waitFor();
  await chatButton.press('Enter');
  await unsaved.getByRole('button', { name: '保存', exact: true }).click();
  await place.waitFor({ state: 'hidden' });
  assert.equal(await input.innerText(), '未发送的草稿');
  console.log('PASS chat rail restores full width from Work and browser, retaining the draft');
}
