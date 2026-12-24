import assert from 'node:assert/strict';
import path from 'node:path';

export const report = [
  '## 导出报告时的空指针异常',
  '导出任务在后台读取用户资料时，账户可能已被删除。日志显示，失败的请求都在获取作者姓名后中断。只要在入队后、生成文件前删除账户，就能稳定复现这个问题。',
  '### 触发条件',
  '| 操作 | 读取结果 | 导出结果 |\n| --- | --- | --- |\n| 正常导出 | 作者存在 | 成功 |\n| 导出前删除账户 | 找不到作者 | 空指针异常 |',
  '### 修复建议',
  '在生成报告时允许作者缺失，保留历史记录，并给出可读的占位名称。这样即使队列中的任务延迟执行，也能正常生成文件。',
  '```ts\nconst author = await users.findById(report.authorId);\nreturn buildReport({ title: report.title, authorName: author?.displayName ?? "已注销用户", entries: report.entries });\n```',
].join('\n\n');

export async function runMessageLayout(page, output) {
  const capture = (name) =>
    page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => window.workApp.closePlace());
  const chat = page.locator('#chat-frame');
  const reply = chat.locator('.message.being .chat-message-body');
  await reply.locator('pre').waitFor();
  const messages = chat.locator('#messages');
  const copy = messages.locator('.message.user [data-copy-message]');
  await messages.press('Tab');
  const focused = el => [el === document.activeElement, getComputedStyle(el).outlineStyle];
  const sentBubble = messages.locator('.message.user .message-bubble-body');
  assert.deepEqual(await sentBubble.evaluate(focused), [true, 'none']);
  await page.keyboard.press('Tab');
  assert.deepEqual(await copy.evaluate(focused), [true, 'none']);
  await page.keyboard.press('Shift+Tab');
  assert.deepEqual(await sentBubble.evaluate(focused), [true, 'none']);
  const draft = chat.locator('#input');
  await draft.fill('补一个回归测试');
  const bubbleColors = (el) => {
    const { color, backgroundColor } = getComputedStyle(el);
    return { color, backgroundColor };
  };
  const sent = chat.locator('.message.user .content');
  const colors = {};
  for (const theme of ['dark', 'light']) {
    await page.evaluate(theme => window.workApp.setTheme(theme), theme);
    await page.locator('#chat-frame[data-theme="' + theme + '"]').waitFor();
    colors[theme] = await sent.evaluate(bubbleColors);
  }
  const bubble = await reply.boundingBox();
  assert.ok(bubble.width <= 645, JSON.stringify(bubble));
  assert(await reply.locator('pre').evaluate((el) => el.scrollWidth > el.clientWidth));
  await capture('message-bubble');
  await page.evaluate(() => window.workApp.openClientSettings());
  await page.getByRole('tab', { name: '外观与阅读', exact: true }).click();
  const group = page.getByRole('radiogroup', { name: '消息布局' });
  const original = group.getByRole('radio', { name: '气泡' });
  assert(await original.isChecked());
  const flow = group.getByRole('radio', { name: '对话流' });
  const sample = page.locator('.reading-sample p');
  const sampleBubble = await sample.boundingBox();
  await capture('message-settings-bubble');
  await original.press('ArrowRight');
  assert(await flow.isChecked());
  assert((await sample.boundingBox()).width > sampleBubble.width);
  const measure = (element) => {
    const scroll = element.closest('#messages, [data-work-scroll="conversation"]');
    const style = getComputedStyle(scroll);
    return {
      width: element.clientWidth,
      height: element.clientHeight,
      available:
        scroll.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
      background: getComputedStyle(element).backgroundColor,
      shadow: getComputedStyle(element).boxShadow,
      overflow: scroll.scrollWidth - scroll.clientWidth,
    };
  };
  const full = await reply.evaluate(measure);
  assert(full.width > 1000 && full.height < bubble.height);
  const checkFlow = (metrics) => {
    assert.equal(metrics.background, 'rgba(0, 0, 0, 0)');
    assert.equal(metrics.shadow, 'none');
    assert(
      Math.abs(metrics.width - metrics.available) < 2 && metrics.overflow <= 1,
      JSON.stringify(metrics),
    );
  };
  checkFlow(full);
  await capture('message-settings');
  // Check the same mounted reply by the next paint, with settings still open.
  const mounted = await reply.elementHandle();
  const switchLayout = (button, element) =>
    button.evaluate(async (control, message) => {
      control.click();
      await new Promise(requestAnimationFrame);
      if (!message.isConnected) throw new Error('Layout switch replaced the message');
      return message.getBoundingClientRect().width;
    }, element);
  assert.equal(await switchLayout(original, mounted), bubble.width);
  assert.equal(await switchLayout(flow, mounted), full.width);
  await page.keyboard.press('Escape');
  await group.waitFor({ state: 'hidden' });
  assert.equal(await draft.innerText(), '补一个回归测试');
  assert(await reply.locator('pre').evaluate((el) => el.scrollWidth <= el.clientWidth));
  assert(
    await chat.locator('.message.user .content').evaluate((el) => {
      const row = el.closest('.message-bubble-row').getBoundingClientRect();
      const body = el.getBoundingClientRect();
      return Math.abs(body.right - row.right) < 1 && body.width < row.width / 2;
    }),
  );
  await capture('message-flow');
  await page.setViewportSize({ width: 390, height: 800 });
  checkFlow(await reply.evaluate(measure));
  assert(await reply.locator('pre').evaluate((el) => el.scrollWidth > el.clientWidth));
  await capture('message-flow-narrow');
  const action = chat.locator('.message.being .message-action-space button').first();
  await action.focus();
  assert(
    await action.evaluate((el) => {
      const row = el.closest('.message-bubble-row');
      const body = row.querySelector('.message-bubble-body').getBoundingClientRect();
      const button = el.getBoundingClientRect();
      return (
        button.top >= body.bottom &&
        button.right <= row.getBoundingClientRect().right &&
        getComputedStyle(el.closest('.message-hover-actions')).opacity === '1'
      );
    }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await page.locator('#chat-frame[data-chat-layout="flow"] #messages pre').waitFor();
  await page.evaluate(async () => {
    const app = window.workApp;
    app.chatSplitOpen = false;
    await app.work.refresh();
    app.work.select('sub_report');
    app.changed();
  });
  const conversation = page.locator('[data-work-scroll="conversation"]');
  const workReply = conversation
    .getByLabel('Subagent 的消息', { exact: true })
    .locator('.chat-message-body');
  await workReply.locator('pre').waitFor();
  const work = await workReply.evaluate(measure);
  checkFlow(work);
  assert(work.width > 760);
  const request = conversation.getByLabel('你的消息', { exact: true }).locator('.chat-message-body');
  const link = request.getByRole('button', { name: '发运清单', exact: true });
  await link.waitFor();
  await workReply.getByRole('button', { name: '预览文件：Work preview.html', exact: true }).waitFor();
  assert.equal(await request.locator('[data-slot="file-card"]').count(), 0);
  for (const theme of ['dark', 'light']) {
    await page.evaluate(theme => window.workApp.setTheme(theme), theme);
    await page.locator('html[data-theme="' + theme + '"]').waitFor({ state: 'attached' });
    assert.deepEqual(await request.evaluate(bubbleColors), colors[theme]);
    assert.equal((await link.evaluate(bubbleColors)).color, colors[theme].color);
    assert.equal((await request.locator('code').evaluate(bubbleColors)).color, colors[theme].color);
    await request.screenshot({ path: path.join(output, 'work-request-' + theme + '.png') });
  }
  await capture('message-flow-work');
  const mountedWork = await workReply.elementHandle();
  await page.evaluate(() => window.workApp.openClientSettings());
  await page.getByRole('tab', { name: '外观与阅读', exact: true }).click();
  const readingWidth = await mountedWork.evaluate(el =>
    parseFloat(getComputedStyle(el).getPropertyValue('--work-reading-width')),
  );
  assert.equal(await switchLayout(original, mountedWork), readingWidth);
  assert.ok(readingWidth < work.width);
  assert(Math.abs((await switchLayout(flow, mountedWork)) - work.width) < 1);
  assert(await group.isVisible());
  await page.keyboard.press('Escape');
  await group.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 390, height: 800 });
  await request.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await link.focus();
  assert((await request.evaluate(measure)).overflow <= 1);
  await capture('message-flow-work-narrow');
  await link.press('Enter');
  await page.frameLocator('iframe[title="HTML 文件预览"]').getByRole('heading', { name: '工作报告预览' }).waitFor();
  await page.getByRole('button', { name: '关闭文件预览', exact: true }).click();
  console.log('PASS message layout, keyboard, draft, reload, narrow code and Work');
}
