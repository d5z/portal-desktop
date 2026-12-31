// Built Web documents, isolated storage and local responses only.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { preview } from 'vite';
import { chromium } from 'playwright';
import { checkChatTooltip } from './support/chat-tooltip.mjs';

const server = await preview({ configFile: 'vite.web.config.mjs', preview: { host: '127.0.0.1', port: 0 } });
let browser;
try {
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const errors = [];
  let streamRequests = 0;
  const reply = Promise.withResolvers();
  let historyOffline = false;
  const history = [
    { seq: 1, role: 'system', type: 'marker', content: '[breath interrupted]', scene_id: 'web-archived' },
    { seq: 2, role: 'assistant', content: '早期回复', scene_id: 'web-archived' },
    { seq: 3, role: 'system', type: 'marker', content: '[breath interrupted]', scene_id: 'web-stopped' },
    { seq: 4, role: 'user', content: '后续问题', scene_id: 'web-pending' },
    { seq: 5, role: 'being', from: 'partial', content: '部分回复', scene_id: 'web-pending' },
    { seq: 6, role: 'being', from: 'final', proactive: true, content: '主动推送', scene_id: 'web-pending' },
    ...Array.from({length:98}, (_, index) => ({ seq: index + 7, role: 'user', content: '另一条对话', scene_id: 'other' })),
    { seq: 105, role: 'user', scene_id: 'web-main', content: [
      { type: 'text', text: '旧版网页图片' },
      { type: 'image', media_type: 'image/png', data: await readFile('web/public/icons/app-256.png', 'base64') },
    ] },
    { seq: 106, role: 'being', scene_id: 'web-main', content: '```intelligent-ui\n' + JSON.stringify({
      version: 1, title: '食谱', state: {}, body: [
        { id: 'intro', type: 'hero', label: '今天的减脂食谱' },
        { id: 'trend', type: 'chart', variant: 'line', label: '每日摄入量', columns: ['日期', '热量'], rows: [['周一', 1800], ['周二', 2000]] },
      ],
    }) + '\n```' },
    { seq: 107, role: 'user', content: '网页样式检查', scene_id: 'web-main', at: '2026-10-01T08:00:00Z' },
    { seq: 108, role: 'being', content: '主题、布局与 **输入框** 都应正常。\n\n'.repeat(30) + '最后一段仍可见。', scene_id: 'web-main', at: '2026-10-01T08:00:01Z' },
    { seq: 109, role: 'user', content: '升级前的网页对话', scene_id: 'web-old', at: '2026-10-01T08:05:00Z' },
  ];
  page.on('pageerror', error => errors.push(error.message));
  const homeApi = {
    '/web-config.json': {
      mode: 'server', apiBase: '', portalBase: origin + '/', accountBase: origin + '/',
      homeApi: origin + '/', issuer: origin + '/oidc/', clientId: 'web-test',
    },
    '/auth/session': { authenticated: true, expires_at: new Date(Date.now() + 600000).toISOString(), user_id: 'user' },
    '/v1/me': {
      user: { id: 'user' },
      being: { id: 'profile', being_id: 'fixture', display_name: '样式测试' },
      lifecycle: { computer: 'stopped', filesystem: 'enabled' },
    },
    '/v1/me/eligibility': { state: 'active', can_redeem: false },
    '/v1/me/onboarding': { status: 'linked', being_id: 'fixture' },
  };
  await context.routeWebSocket('**/*', socket => socket.close());
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname in homeApi) return route.fulfill({ json: homeApi[url.pathname] });
    if (!url.pathname.startsWith('/v1/')) return route.continue();
    if (!url.pathname.startsWith('/v1/me/heart/chat/')) return route.fulfill({ json: {} });
    if (url.pathname.endsWith('/stream/active')) return route.fulfill({ status: 204 });
    if (url.pathname.endsWith('/chat/stream')) {
      streamRequests++;
      await reply.promise;
      return route.fulfill({ contentType:'text/event-stream',
        body: 'event: content_block_delta\ndata: {"scene_id":"web-old","delta":{"text":"收到续聊"}}\n\nevent: message_stop\ndata: {"scene_id":"web-old"}\n\n' });
    }
    if (url.pathname.endsWith('/history')) {
      if (historyOffline) return route.fulfill({ status: 503, json: { error: 'history offline' } });
      const after = url.searchParams.get('after');
      const limit = Number(url.searchParams.get('limit') || 100);
      return route.fulfill({ json: { messages: after === null ? history.slice(-limit) : history.filter(row => row.seq > Number(after)).slice(0, limit) } });
    }
    return route.fulfill({ json: { being_name: '样式测试', model: 'fixture', sbs_enabled: false, presets: [] } });
  });
  await page.addInitScript(endpoint => {
    const scenes = ['web-main','web-old','web-archived','web-stopped','web-pending'].map(id => ({scene_id:id,scene_meta:{scene_label:id==='web-main'?'主对话':id,client:'town-web'}}));
    if (!localStorage.getItem('town-web:scenes:' + endpoint)) localStorage.setItem('town-web:scenes:' + endpoint, JSON.stringify({active:'web-old',scope:'all',scenes}));
  }, origin + '/account/user/fixture#' + encodeURIComponent(origin + '/'));
  const backfillResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/api/history') && url.searchParams.get('after') === '0' && url.searchParams.get('limit') === '500';
  });
  await page.goto(origin);
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--workspace-rail-width')), '',
    'Web does not load the desktop workspace stylesheet');
  const frame = page.frameLocator('iframe');
  async function checkHistoryImage() {
    const thumbnail = frame.locator('.message.user').filter({ hasText: '旧版网页图片' }).locator('[data-slot=image-thumbnail] img');
    const decode = async img => {
      await img.decode();
      return [img.naturalWidth, img.naturalHeight];
    };
    assert.deepEqual(await thumbnail.evaluate(decode), [256, 256]);
    await thumbnail.click();
    const enlarged = frame.locator('dialog[open] [data-ready] img');
    assert.deepEqual(await enlarged.evaluate(decode), [256, 256]);
    assert((await enlarged.boundingBox()).width > (await thumbnail.boundingBox()).width);
    if (historyOffline) await page.screenshot({ path: 'test-results/web-home-history-image.png' });
    await page.keyboard.press('Escape');
    await enlarged.waitFor({ state: 'hidden' });
  }
  const [backfill] = await Promise.all([
    backfillResponse,
    frame.getByRole('textbox', { name: '消息输入框' }).waitFor({ timeout: 15000 }),
  ]).catch(async error => {
    console.error({ errors, frames: page.frames().map(frame => frame.url()), body: await page.locator('body').innerText() });
    throw error;
  });
  const picker = page.getByRole('button', { name: '查看历史对话' });
  // Existing conversations stay accessible with conversation creation disabled.
  await picker.waitFor();
  const scene = id => page.locator(`button[data-scene-id="${id}"]`);
  assert.equal(await scene('web-main').count(), 0);
  await picker.press('ArrowDown');
  await scene('web-main').and(page.locator(':focus')).waitFor();
  assert.equal(await scene('web-main').getAttribute('aria-current'), 'true');
  assert.equal(backfill.status(),200);
  assert((await backfill.json()).messages.some(row => row.scene_id === 'web-archived' && row.content === '早期回复'));
  await scene('web-stopped').getByText('已停止', { exact: true }).waitFor({state:'attached'});
  assert.equal(await scene('web-archived').textContent(),'web-archived');
  assert.equal(await scene('web-pending').textContent(),'web-pending');
  assert.equal(await scene('web-main').getAttribute('aria-current'), 'true');
  await scene('web-main').press('Escape');
  await scene('web-main').waitFor({ state: 'detached' });
  await frame.getByText('网页样式检查',{exact:true}).waitFor();
  // The wide preview stays open while the user adds a requirement to the draft.
  const home = page.locator('.web-home-trigger');
  const homePanel = page.locator('.web-home-docked');
  await homePanel.waitFor();
  assert.equal(await home.count(), 0);
  await homePanel.getByRole('button', {name:'关闭 Being Home'}).click();
  assert.equal(await home.getAttribute('aria-label'), '打开右侧栏');
  assert.equal(await home.locator('svg').getAttribute('viewBox'), '0 0 18 18');
  await checkHistoryImage();
  const draft = frame.getByRole('textbox', { name: '消息输入框' });
  await draft.fill('/ui');
  await frame.getByRole('option', { name: '查看交互示例', exact: true }).click();
  const examples = frame.locator('[data-slot="ui-examples-panel"]');
  await examples.locator('.iui-segments').getByRole('button', { name: '车架', exact: true }).click();
  await draft.fill('/ui 保留我的要求');
  await examples.getByRole('button', { name: '继续了解这个部件', exact: true }).click();
  await examples.waitFor({ state: 'detached' });
  const returned = await draft.evaluate(el => el.editor.getMarkdown());
  assert.match(returned, /^\/ui\s+保留我的要求\s+请进一步解释我选中的自行车部件/);
  assert.match(returned, /frame|车架/);
  assert.equal(streamRequests, 0, 'Continuing from the example only edits the draft');
  await draft.fill('');
  await page.getByRole('button',{name:'搜索对话',exact:true}).click();
  await page.getByRole('searchbox',{name:'搜索对话记录'}).fill('升级前');
  await page.locator('#chat-search-results').getByRole('button').filter({hasText:'升级前的网页对话'}).click();
  await frame.getByText('升级前的网页对话',{exact:true}).waitFor();
  await frame.locator('#input').fill('继续网页里的旧对话');
  const legacySend = page.waitForRequest(r=>r.method()==='POST' && new URL(r.url()).pathname.endsWith('/chat/stream'));
  await frame.locator('#send-btn').click();
  assert.equal((await legacySend).postDataJSON().scene_id,'web-old');
  await picker.click();
  await scene('web-old').getByText('思考中', { exact: true }).waitFor({state:'attached'});
  await scene('web-old').press('Escape');
  const thinking = page.locator('.web-chat-identity').getByText('思考中', { exact: true });
  await thinking.waitFor();
  await home.click();
  await homePanel.waitFor();
  assert.equal(await home.count(), 0);
  assert.ok(await thinking.isVisible(), 'Opening Home keeps the active conversation status visible');
  await homePanel.getByRole('button', {name:'关闭 Being Home'}).click();
  reply.resolve();
  await frame.locator('.message.being').getByText('收到续聊',{exact:true}).waitFor();
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'对话',exact:true}).click();
  await frame.getByText('网页样式检查',{exact:true}).waitFor();
  await picker.click();
  await scene('web-old').filter({ hasText: /^web-old$/ }).waitFor({ state: 'attached' });
  assert.equal(await scene('web-main').getAttribute('aria-current'), 'true');
  await scene('web-main').press('Escape');
  await mkdir('test-results', { recursive: true });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const navigation = width > 760 ? page.getByRole('navigation', { name: '主导航', exact: true }) : page.locator('#web-mobile-nav');
    for (const [label, preset, theme] of [
      ['浅色', 'light', 'light'],
      ['深色', 'dark', 'dark'],
      ['晨雾', 'mist', 'light'],
      ['夜海', 'sea', 'dark'],
      ['霞光', 'glow', 'light'],
      ['鎏金', 'gold', 'dark'],
    ]) {
      if (width > 760) await navigation.getByRole('button', { name: '客户端设置' }).click();
      else await page.locator('.mobile-menu-trigger').click();
      await navigation.getByRole('button', { name: '设置', exact: true }).click();
      await page.locator('#settings-tab-appearance').click();
      const picker = page.locator('#theme-toggle');
      assert.deepEqual(await picker.locator('option:enabled').evaluateAll(options =>
        options.map(option => option.value)
      ), ['system', 'light', 'dark', 'mist', 'sea', 'glow', 'gold']);
      await picker.selectOption(preset);
      assert.equal(await page.locator('#theme-toggle option:checked').textContent(), label);
      const layout = preset === 'dark' ? 'flow' : 'bubble';
      await page.getByRole('radiogroup', { name: '消息布局' })
        .getByRole('radio', { name: layout === 'flow' ? '对话流' : '气泡' }).click();
      await frame.locator(`[data-chat-layout="${layout}"]`).waitFor({ state: 'attached' });
      assert.equal(await page.locator('.reading-sample p').evaluate(el =>
        getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0)'), layout === 'flow');
      await page.locator('#close-client-settings').click();
      if (width > 760) await navigation.getByRole('button', { name: '对话', exact: true }).click();
      await frame.locator(`html[data-theme="${theme}"][data-dialogue-theme="${preset}"] [data-chat-layout="${layout}"]`).waitFor();
      assert.equal(await page.locator('html').getAttribute('data-dialogue-theme'), preset);
      const surface = await page.locator('html').evaluate(el => el.style.getPropertyValue('--theme-surface'));
      const manifestURL = await page.locator('link[rel="manifest"]').evaluate(link => link.href);
      assert.equal(new URL(manifestURL).pathname, '/manifest.' + preset + '.webmanifest');
      const manifest = await (await context.request.get(manifestURL)).json();
      assert.equal(manifest.background_color, surface);
      assert.equal(manifest.theme_color, surface);
      assert.ok(await page.locator('meta[name="theme-color"]').evaluateAll(
        (tags, color) => tags.length > 0 && tags.every(tag => tag.content === color), surface,
      ));
      const chatPalette = await frame.locator('html').evaluate(el => {
        const style = getComputedStyle(el);
        return ['--dialogue-bubble', '--dialogue-primary', '--dialogue-card']
          .map(key => style.getPropertyValue(key).trim());
      });
      assert.ok(chatPalette.every(Boolean));
      assert.deepEqual(chatPalette, await page.locator('html').evaluate(el => {
        const style = getComputedStyle(el);
        return ['--dialogue-bubble', '--dialogue-primary', '--dialogue-card']
          .map(key => style.getPropertyValue(key).trim());
      }));
      if (layout === 'flow') {
        assert.equal(await draft.evaluate(el => el.editor.getMarkdown()), '保留编辑器布局');
        // Center the question so the chart above it and the long reply below it are both mounted.
        await frame.getByText('网页样式检查', { exact: true }).evaluate(el => el.scrollIntoView({ block: 'center' }));
        await frame.locator('.iui-chart svg').waitFor();
        assert(await frame.locator('#messages').evaluate(el => {
          const style = getComputedStyle(el);
          const available = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
          const answer = [...el.querySelectorAll('.message.being .content')].at(-1);
          const chart = el.querySelector('.iui-chart svg');
          return chart.clientWidth >= available - 60 && Math.abs(chart.clientHeight - chart.clientWidth * 230 / 600) < 2 &&
            Math.abs(answer.clientWidth - available) < 2 && el.scrollWidth <= el.clientWidth + 1 &&
            getComputedStyle(answer).backgroundColor === 'rgba(0, 0, 0, 0)' && getComputedStyle(answer).boxShadow === 'none';
        }), 'Flow replies fill the chat frame without horizontal overflow');
      }
      await frame.getByRole('textbox', { name: '消息输入框' }).fill('保留编辑器布局');
      assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
      assert.equal(await page.locator('.web-app').evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
      assert.equal(await frame.locator('#input-area').evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
      const composer = await frame.locator('#input-area').evaluate(el => el.getBoundingClientRect().toJSON());
      const chatHeight = await frame.locator('html').evaluate(el => el.clientHeight);
      const maxHeight = await draft.evaluate(el => parseFloat(getComputedStyle(el).maxHeight));
      assert.ok(Math.abs(maxHeight - Math.min(240, chatHeight * 0.32)) < 1,
        `${preset} at ${width}px keeps the shared composer height limit`);
      assert.ok(composer.width > 200 && composer.bottom < chatHeight, 'The composer fits inside the chat frame');
      const lastMessage = await frame.locator('#messages').evaluate(el => {
        el.scrollTop = el.scrollHeight;
        return [...el.querySelectorAll('.message.being .content')].at(-1).getBoundingClientRect().bottom;
      });
      assert.ok(lastMessage <= composer.top, 'The final reply is visible above the composer at the bottom of the transcript');
      await page.screenshot({ path: `test-results/web-styles-${width}-${preset}.png` });
      await checkChatTooltip(frame, frame.locator('.composer-add-trigger'));
      await page.mouse.move(0, 0);
    }
    if (width <= 760) {
      await page.locator('.mobile-menu-trigger').click();
      await navigation.locator('.drawer-discover a').first().waitFor();
      assert.ok(await navigation.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      await page.keyboard.press('Escape');
      await navigation.waitFor({ state: 'detached' });
      continue;
    }
    await page.evaluate(() => { location.hash = 'directory'; });
    const toolbar = page.locator('.web-town #town-view[data-module="town"] .town-toolbar');
    await toolbar.waitFor({ timeout: 8000 });
    assert.equal(await toolbar.evaluate(el => getComputedStyle(el).display), 'flex');
    assert.equal(await toolbar.locator('#town-tabs').evaluate(el => getComputedStyle(el).overflowX), 'auto');
    assert.ok(await toolbar.evaluate(el => el.getBoundingClientRect().right <= innerWidth), 'Town controls fit the Web viewport');
    await page.evaluate(() => { location.hash = 'chat'; });
    await frame.locator('#input-area').waitFor();
  }
  // A mobile keyboard changes the visual viewport while layout/dvh stay tall.
  await page.setViewportSize({ width: 375, height: 800 });
  const chat = await (await page.locator('iframe').elementHandle()).contentFrame();
  const card = await chat.locator('#messages .intelligent-ui').evaluate(el => ({
    width: el.clientWidth, row: el.closest('.message-bubble-row').clientWidth, overflow: el.scrollWidth - el.clientWidth,
  }));
  assert.ok(card.width >= card.row * 0.95 && card.overflow <= 1, JSON.stringify(card));
  const input = chat.getByRole('textbox', { name: '消息输入框' });
  const commands = chat.getByRole('listbox', { name: '斜杠功能' });
  await input.fill('/');
  await commands.waitFor();
  try {
    for (const [height, offsetTop, event] of [[350, 0, 'resize'], [350, 70, 'scroll'], [300, 70, 'resize']]) {
      await chat.evaluate(({ height, offsetTop, event }) => {
        Object.defineProperties(visualViewport, {
          height: { configurable: true, value: height },
          offsetTop: { configurable: true, value: offsetTop },
        });
        visualViewport.dispatchEvent(new Event(event));
      }, { height, offsetTop, event });
      await chat.waitForFunction(() => {
        const menu = document.querySelector('.composer-slash-menu').getBoundingClientRect();
        const composer = document.querySelector('#input-area').getBoundingClientRect();
        return menu.top >= visualViewport.offsetTop + 7 && menu.bottom <= composer.top
          && menu.bottom <= visualViewport.offsetTop + visualViewport.height;
      });
      // Both ends of the list remain reachable in the smaller scroll container.
      for (const key of ['ArrowUp', 'ArrowDown']) {
        await input.press(key);
        await chat.waitForFunction(key => {
          const menu = document.querySelector('.composer-slash-menu');
          const options = menu.querySelectorAll('[role="option"]');
          const target = options[key === 'ArrowUp' ? options.length - 1 : 0];
          const bounds = menu.getBoundingClientRect(), option = target.getBoundingClientRect();
          return target.getAttribute('aria-selected') === 'true'
            && option.top >= bounds.top - 1 && option.bottom <= bounds.bottom + 1;
        }, key);
      }
    }
    await commands.getByRole('option', { selected: true }).click();
    assert.equal((await input.evaluate(el => el.editor.getMarkdown())).trim(), '/connector');
    assert.equal(await commands.count(), 0);
  } finally {
    await chat.evaluate(() => {
      delete visualViewport.height; delete visualViewport.offsetTop;
      visualViewport.dispatchEvent(new Event('resize'));
    });
  }
  await page.setViewportSize({width:1280, height:900});
  historyOffline = true;
  assert.equal(await page.evaluate(() => localStorage.getItem('town-web:chat-layout')), 'bubble');
  await page.reload();
  await frame.locator('html[data-dialogue-theme="gold"] [data-chat-layout="bubble"] #messages').waitFor();
  await frame.getByText('网页样式检查',{exact:true}).waitFor();
  await checkHistoryImage();
  await picker.click();
  await scene('web-stopped').getByText('已停止', { exact: true }).waitFor({state:'attached'});
  assert.equal(await scene('web-old').textContent(),'web-old');
  assert.equal(await scene('web-archived').textContent(),'web-archived');
  await scene('web-main').press('Escape');
  // Switching language preserves the actual editor, draft and active frame.
  const editor = frame.getByRole('textbox', { name: '消息输入框' });
  await editor.fill('language draft');
  const original = await editor.elementHandle();
  const desktopNav = page.getByRole('navigation', { name: '主导航', exact: true });
  await desktopNav.getByRole('button', { name: '客户端设置' }).click();
  await desktopNav.getByRole('button', { name: '设置', exact: true }).click();
  const pairing = await context.newPage();
  pairing.on('pageerror', error => errors.push(error.message));
  await pairing.goto(origin + '/#town');
  await pairing.locator('header [aria-label="连接 Town"]').click({timeout:8000});
  const pairingStatus = pairing.locator('#town-auth-state');
  await pairingStatus.filter({hasText:'尚未配对。'}).waitFor({timeout:8000});
  await page.locator('#settings-tab-general').click();
  const language = page.locator('#web-language');
  await language.selectOption('zh');
  assert.equal(await language.inputValue(), 'zh');
  await language.selectOption('system');
  assert.equal(await language.inputValue(), 'system');
  await language.selectOption('en');
  await page.getByRole('combobox', { name: 'Display language', exact: true }).waitFor({ timeout: 8000 });
  // A queued notification from another tab may arrive after this tab saved English.
  await page.evaluate(() => {
    window.dispatchEvent(new StorageEvent('storage', {
      key: 'town.language', newValue: 'zh', storageArea: localStorage,
    }));
  });
  assert.equal(await language.inputValue(), 'en');
  await pairingStatus.filter({hasText:'Not paired.'}).waitFor({timeout:8000});
  await pairing.close();
  assert.equal(await page.locator('html').getAttribute('lang'), 'en-US');
  assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true);
  await page.screenshot({ path: 'test-results/language-web-en.png' });
  await page.locator('#close-client-settings').click();
  await frame.getByRole('textbox', { name: 'Message input', exact: true }).waitFor({ timeout: 8000 });
  assert.equal(await frame.locator('html').getAttribute('lang'), 'en-US');
  assert.equal(await original.evaluate(el => el.isConnected && el.editor.getMarkdown().trim()), 'language draft');
  await page.getByRole('button', { name: 'View conversation history' }).click();
  assert.equal(await scene('web-main').textContent(), 'Main chat');
  assert.equal(await scene('web-old').textContent(), 'web-old');
  await scene('web-main').press('Escape');
  await frame.getByText('网页样式检查', { exact: true }).waitFor();
  const previousRevision = new URL(await page.locator('iframe').getAttribute('src'), origin).searchParams.get('revision');
  await page.reload();
  await frame.getByRole('textbox', { name: 'Message input', exact: true }).waitFor({ timeout: 8000 });
  const chatUrl = page.url();
  // Use the current frame as sender so only the revision distinguishes stale messages.
  await frame.locator('html').evaluate((_, previous) => {
    const revision = new URLSearchParams(location.search).get('revision');
    if (!previous || !revision || previous === revision) throw new Error('Expected a new chat revision after reload');
    parent.postMessage({ type: 'beings:open-settings', revision: previous }, location.origin);
    parent.postMessage({ type: 'beings:open-place', view: 'town' }, location.origin);
    parent.postMessage({ type: 'beings:chat-search', revision }, location.origin);
  }, previousRevision);
  await page.locator('#web-search').waitFor({ timeout: 8000 });
  assert.equal(page.url(), chatUrl, 'Stale and unversioned chat messages cannot navigate the current page');
  assert.deepEqual(errors, []);
  console.log('PASS: Web rejects stale frame messages, retains scene statuses and themes, and lays out chat and Town independently of desktop styles.');
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
