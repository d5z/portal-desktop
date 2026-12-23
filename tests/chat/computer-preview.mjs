import assert from 'node:assert/strict';

// Exercise the packaged preload and chat renderer with synthetic window frames.
// Neither the fixture nor the screenshot reads the user's desktop.
export async function checkComputerPreview({ app, page, endpoint, sceneId }) {
  const [first, updated, portrait] = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 760;
    canvas.height = 480;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 760, 480);
    ctx.fillStyle = '#f2f3f5';
    ctx.fillRect(0, 0, 760, 55);
    ['#fb5f58', '#fdbd2d', '#28c840'].forEach((color, index) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(25 + index * 24, 27, 7, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.fillStyle = '#45474a';
    ctx.font = '18px system-ui';
    ctx.fillText('设计周会.txt', 327, 34);
    ctx.fillStyle = '#191b20';
    ctx.font = 'bold 33px system-ui';
    ctx.fillText('设计周会', 48, 130);
    ctx.font = '24px system-ui';
    ctx.fillText('10:00    上周回顾', 48, 205);
    ctx.fillText('10:15    原型演示', 48, 259);
    const initial = canvas.toDataURL('image/jpeg');
    ctx.fillText('10:30    问题讨论', 48, 313);
    ctx.fillStyle = '#007aff';
    ctx.fillRect(249, 289, 2, 28);
    const edited = canvas.toDataURL('image/jpeg');
    canvas.width = 360;
    canvas.height = 720;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return [initial, edited, canvas.toDataURL('image/jpeg')];
  });
  const shell = await app.browserWindow(page);
  const send = (frame) =>
    shell.evaluate((win, value) => {
      win.webContents.send('beings:computer-preview', value);
    }, frame);
  const preview = page.locator('[data-computer-preview]');
  const reveal = preview.locator('button[data-preview-reveal]');
  const marker = preview.locator('[data-computer-pointer]');
  const checkPointer = async ({ x, y, kind }) => {
    await marker.waitFor();
    const position = await marker.evaluate((node) => {
      const image = node.closest('button').querySelector('img');
      const bounds = image.getBoundingClientRect();
      const point = node.getBoundingClientRect();
      const scale = Math.min(bounds.width / image.naturalWidth, bounds.height / image.naturalHeight);
      const width = image.naturalWidth * scale;
      const height = image.naturalHeight * scale;
      return {
        kind: node.dataset.computerPointer,
        x: point.x - bounds.x - (bounds.width - width) / 2,
        y: point.y - bounds.y - (bounds.height - height) / 2,
        width, height,
        through: getComputedStyle(node).pointerEvents === 'none',
      };
    });
    assert.equal(position.kind, kind);
    assert(position.through, 'The virtual pointer must let the user click the preview');
    assert(Math.abs(position.x - x * position.width) < 1, 'Pointer overlaps horizontal gutters');
    assert(Math.abs(position.y - y * position.height) < 1, 'Pointer lost its vertical position');
  };
  const messageArea = page.locator('#chat-frame #messages');
  const frame = {
    id: 'preview-fixture',
    endpoint,
    sceneId,
    appName: '文本编辑',
    image: first,
    live: false,
  };
  for (const other of [{ endpoint: endpoint + '-other' }, { sceneId: sceneId + '-other' }]) {
    await send({ ...frame, ...other });
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    assert.equal(await preview.count(), 0, 'A frame reached the wrong conversation');
  }
  const before = await messageArea.boundingBox();
  await send(frame);
  await preview.locator('img').waitFor();
  assert.equal(await preview.getAttribute('data-live'), 'false');
  assert.equal(await reveal.count(), 0, 'A still image must not offer to focus an app');
  assert.equal(await preview.locator('img').getAttribute('src'), first);
  await page.locator('#toast').waitFor({ state: 'hidden' });
  const pointer = { x: 249 / 760, y: 303 / 480, seq: 1, kind: 'click' };
  await send({ ...frame, image: updated, live: true, pointer });
  await page.waitForFunction((image) => {
    const img = document.querySelector('[data-computer-preview][data-live="true"] img');
    return img?.src === image && img.complete && img.naturalWidth === 760;
  }, updated);
  await checkPointer(pointer);
  assert.equal(await reveal.isVisible(), true);
  assert.match(await reveal.getAttribute('aria-label'), /^(查看应用|View app)$/);
  const box = await preview.boundingBox();
  assert(
    before.x + before.width - box.x - box.width >= 0 &&
      before.x + before.width - box.x - box.width <= 24,
    'Preview must float at the chat right edge',
  );
  assert(
    box.y >= before.y && box.y < before.y + before.height / 4,
    'Preview must align to the chat top edge',
  );
  assert.deepEqual(await messageArea.boundingBox(), before, 'Preview displaced the message flow');
  await page.screenshot({
    path: 'test-results/portal-computer-preview.png',
    scale: 'css',
  });
  await reveal.press('Enter');
  assert.equal(await preview.getAttribute('data-expanded'), 'false', 'Viewing an app must not zoom the preview');
  await marker.waitFor({ state: 'detached', timeout: 5000 });
  // A new JPEG of the same action must not replay its pointer animation.
  await send({ ...frame, live: true, pointer });
  await page.waitForFunction((image) => document.querySelector('[data-computer-preview] img')?.src === image, first);
  assert.equal(await marker.count(), 0);
  const empty = { ...frame, image: '' };
  const status = preview.getByRole('status');
  await send({ ...empty, paused: true });
  await status.waitFor();
  assert.match(await status.innerText(), /恢复共享|resume sharing/);
  assert.equal(await preview.locator('img').count(), 0);
  assert.equal(await reveal.count(), 0);
  await send({ ...frame, image: updated, live: true });
  await preview.locator('img').waitFor();
  assert.equal(await preview.getAttribute('data-live'), 'true');
  assert.equal(await marker.count(), 0);
  for (const reason of ['window', 'stream', 'protected', 'locked', 'timeout', 'transport', 'permission']) {
    await send({ ...empty, id: 'failure-' + reason, unavailable: true, reason, appName: reason });
    await status.filter({ hasText: reason }).waitFor();
    assert.equal(/录屏权限|Screen Recording/.test(await status.innerText()), reason === 'permission');
    assert.equal(await preview.locator('img').count(), 0);
  }
  await send(null);
  await preview.waitFor({ state: 'detached' });
  // Tall windows have gutters. Their marker must follow the contained pixels
  // both before and after zoom, even when sequence numbers restart.
  const next = { ...frame, id: 'another-operation', image: portrait, live: true,
    pointer: { x: 0.8, y: 0.25, seq: 1, kind: 'input' } };
  await send(next);
  await checkPointer(next.pointer);
  const expand = preview.locator('button[data-preview-expand]');
  await expand.press('Enter');
  await page.locator('[data-computer-preview][data-expanded="true"]').waitFor();
  await page.waitForFunction(
    (width) =>
      document.querySelector('[data-computer-preview]').getBoundingClientRect().width > width,
    box.width,
  );
  const enlarged = await preview.boundingBox();
  assert(Math.abs(enlarged.x + enlarged.width - box.x - box.width) < 1);
  await checkPointer(next.pointer);
  await preview.press('Escape');
  await page.locator('[data-computer-preview][data-expanded="false"]').waitFor();
  await expand.click();
  await page.locator('[data-computer-preview][data-expanded="true"]').waitFor();
  await expand.click();
  await page.locator('[data-computer-preview][data-expanded="false"]').waitFor();
  await preview.locator('button[data-preview-close]').click();
  await preview.waitFor({ state: 'detached' });
  await send({ ...next, pointer: { ...pointer, seq: 2 } });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await preview.count(), 0, 'A later action reopened the dismissed preview');
  await send(null);
  await shell.dispose();
  console.log(
    'PASS: packaged chat isolates local frames and tracks pointer position, zoom, expiry and dismissal.',
  );
}
