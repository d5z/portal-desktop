import assert from 'node:assert/strict';
import path from 'node:path';
import { waitForChatReady } from './desktop.mjs';

export async function runWorkspaceChat(app, page, output, url) {
  const chat = page.locator('#chat-view');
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
  await page.getByRole('button', { name: '篝火', exact: true }).click();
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
  await page.locator('#rail-chat-trigger').click();
  await input.waitFor();
  await place.waitFor({ state: 'hidden' });
  assert.deepEqual(await native(), before);
  assert.equal(await input.innerText(), '未发送的草稿');
  await openInfo();
  assert.deepEqual(await native(), { ...before, visible: false });
  await page.keyboard.press('Escape');
  await info.waitFor({ state: 'hidden' });
  assert.deepEqual(await native(), before);
  await page.evaluate(() => window.beings.browserAction('close'));
  await page.locator('#browser-panel').waitFor({ state: 'hidden' });
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1280, 800),
  );
  await page.locator('#rail-work-trigger').click();
  await place.waitFor();
  await input.waitFor();
  await openInfo();
  await page.screenshot({ path: path.join(output, 'workspace-chat-info.png') });
  await page.mouse.click(30, 350);
  await info.waitFor({ state: 'hidden' });
  await place.waitFor();
  assert.equal(await input.innerText(), '未发送的草稿');
  console.log('PASS chat navigation with native browser, global Being info over browser and Work');
}
