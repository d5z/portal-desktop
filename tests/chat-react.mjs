// Exercise the actual bundled React chat against a local protocol fixture.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
const assets = new Map(await Promise.all(['loom.html', 'chat.js', 'chat.css', 'highlight.css'].map(async file => ['/' + file, await readFile('desktop/generated/' + file)])));
// DOM textContent normalizes line endings; keep the fixture expectation stable
// when the checkout preserves CRLF on Windows.
const markdownSource = (await readFile(new URL('./fixtures/markdown-code.md', import.meta.url), 'utf8')).replace(/\r\n?/g, '\n').trimEnd();
const markdownPrefix = markdownSource.split('\n')[0];
const markdownFence = language => `\`\`\`\`${language}\n${markdownSource}\n\`\`\`\``;
let seq = 1;
const history = [];
const append = (role, content, scene_id = 'desktop-fixture') => history.push({ seq: seq++, role, content, scene_id, at: new Date().toISOString() });
for (let i = 1; i <= 12; i++) { append('user', `历史问题 ${i}`); append('being', Array.from({ length: 6 }, (_, j) => `第 ${i} 轮回复，第 ${j + 1} 段。`).join('\n\n')); }
history[0].at = '2024-01-02T03:04:05.000Z';
history[21].content = '已生成 **小镇介绍页**。\n\n下面是文件信息： ' + JSON.stringify({type:'being.files',version:1,files:[{
  path:'artifacts/20261104-delivery-v5/index.html',name:'文件交付链路测试',
  url:'https://home.beings.town/v1/me/files/content?path=artifacts/20261104-delivery-v5/index.html',
  size:5446,content_type:'text/html',caption:'云电脑生成 · 自包含 · 无外链'
}]});

append('being', '打开篝火，然后看 `seeds`。\n\n```javascript\nconst safe = "<script>never()</script>";\n```\n\n`https://example.com/manual`\n\n| 列一 | 列二 |\n| --- | --- |\n| 内容 | 内容 |\n\n[恶意链接](javascript:alert(1))\n\n<img src=x onerror=alert(1)>');
history.at(-1).content += '\n\n' + markdownFence('markdown');
history.at(-1).content += '\n\n```md\n## 第二个文档\n\n独立切换。\n```';
const presets = [{ id: 'a', label: 'Claude Alpha', provider: 'anthropic', model: 'alpha', has_key: true }, { id: 'b', label: 'DeepSeek Beta', provider: 'deepseek', model: 'beta', has_key: false },
  { id: 'local', label: 'Qwen Local', provider: 'self-hosted', model: 'local/qwen-fixture', has_key: false }];
let config = { model: 'alpha', presets, thinking: 'medium', temperature: 0.7, sbs_enabled: false };
const requests = [], patches = [];
let active = null, heldResponse = null, rejectConfig = false, requireKey = false, stopCount = 0, oauthRequests = 0;
let markdownResponse = null;
let rollbackSelfHosted = false;
let rejectStop = false;
let activeReads = 0;
let liveStream = null;
const event = (response, name, data) => {
  if (liveStream?.response === response && name !== 'meta') {
    liveStream.events.push({ seq: liveStream.next_seq++, event: name, data });
  }
  return response.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
};
async function waitUntil(check, description) {
  const deadline = Date.now() + 10000;
  while (!check() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(check(), description);
}
const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  const json = (data, status = 200) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(data)); };
  if (url.pathname === '/api/history') return json({ messages: history });
  if (url.pathname === '/api/status') return json({ being_name: 'Willow', description: '本地 React 测试', tools: 7, memory: { nodes: 12 } });
  if (url.pathname === '/health') { response.end('OK fixture'); return; }
  if (url.pathname === '/api/llm/config') {
    if (request.method !== 'PATCH') return json(config);
    let body = ''; for await (const chunk of request) body += chunk;
    const patch = JSON.parse(body); patches.push(patch);
    if (rejectConfig) return json({ error: 'fixture rejected config' }, 500);
    if (requireKey && !patch.api_key) return json({ needs_key: true, error: 'fixture needs key' });
    if (rollbackSelfHosted && patch.provider === 'self-hosted') return json({ ok: true, rolled_back: true, config });
    config = { ...config, ...patch, sbs_enabled: patch.sbs_enabled ? patch.sbs_enabled === 'on' : config.sbs_enabled };
    return json({ ok: true, config });
  }
  if (url.pathname === '/api/llm/routes') return json({ error: 'Legacy fixture has no catalog' }, 404);
  if (url.pathname.startsWith('/api/llm/oauth')) { oauthRequests++; return json({ status: 'portal_required' }, 503); }
  if (url.pathname === '/api/stop') { stopCount++; if (rejectStop) return json({ ok: false }, 503); heldResponse?.end(); heldResponse = null; return json({ ok: true }); }
  if (url.pathname === '/api/stream/active') {
    activeReads++;
    // Focus/health reconciliation must see the same live task as the SSE
    // transport. Returning 204 here incorrectly tells the client to retire it.
    if (liveStream) {
      const { response: transport, ...snapshot } = liveStream;
      const after = Number(url.searchParams.get('after') || 0);
      return json({ ...snapshot, events: snapshot.events.filter(item => item.seq > after) });
    }
    if (!active) { response.writeHead(204); response.end(); return; }
    if (url.searchParams.has('after')) {
      const after = Number(url.searchParams.get('after'));
      const events = active.events.filter(item => item.seq > after);
      const result = { ...active, events, finished: true };
      append('being', active.reply); active = null; return json(result);
    }
    return json({ ...active, events: active.events.slice(0, 1), finished: false });
  }
  if (url.pathname === '/api/chat/stream') {
    let body = ''; for await (const chunk of request) body += chunk;
    const input = JSON.parse(body); requests.push(input); append('user', input.message, input.scene_id);
    if (input.message.includes('Work 首页拒绝发送')) return json({ error: 'fixture request failed' }, 400);
    if (heldResponse) return json({ spliced: true }, 202);
    if (input.message === 'http-error') return json({ error: 'fixture request failed' }, 400);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    liveStream = { response, stream_id: 'stream-' + requests.length, scene_id: input.scene_id,
      origin: 'human', finished: false, events: [], next_seq: 1 };
    response.once('close', () => { if (liveStream?.response === response) liveStream = null; });
    event(response, 'meta', { stream_id: 'stream-' + requests.length });
    if (input.message === 'markdown-stream') {
      markdownResponse = response;
      event(response, 'content_block_delta', { delta: { text: '````md\n' + markdownPrefix } });
      return;
    }
    event(response, 'thinking', { text: '检查 React 状态与协议' });
    if (input.message === 'hold' || input.message.startsWith('/work 请安排核对活动议程')) { heldResponse = response; return; }
    if (input.message.startsWith('/work 补充验收要求')) {
      event(response, 'content_block_delta', { delta: { text: '验收要求已收到。' } });
      append('being', '验收要求已收到。', input.scene_id);
      event(response, 'message_stop', { session_id: 'session-fixture' }); response.end();
      return;
    }
    event(response, 'content_block_delta', { delta: { text: '开始回复。' } });
    const continuation = input.message === 'continuation';
    if (continuation) {
      event(response, 'message_stop', {});
      append('being', '开始回复。', input.scene_id);
    }
    setTimeout(() => {
      event(response, 'tool_use', { name: 'read_file', input: { path: '/tmp/fixture.txt' } });
      event(response, 'tool_result', { name: 'read_file', summary: 'fixture file read', content: 'Full tool output\n<script>window.toolInjected = true</script>\nfinal diagnostic', is_error: false, exit_code: 0, duration_ms: 1250, total_output_bytes: 240 });
      if (input.message === 'activity summary layout') {
        event(response, 'tool_use', { id: 'failed-tool', name: 'read_file' });
        event(response, 'tool_result', { toolCallId: 'failed-tool', is_error: true, content: 'fixture permission denied' });
        event(response, 'tool_use', { id: 'pending-tool', name: 'read_file' });
      }
      event(response, 'content_block_delta', { delta: { text: '\n\n**React 回复完成**。查看花园与篝火。' } });
      append('being', continuation ? '**React 回复完成**。查看花园与篝火。' : '开始回复。\n\n**React 回复完成**。查看花园与篝火。', input.scene_id);
      event(response, 'message_stop', { session_id: 'session-fixture' }); response.end();
    }, 150);
    return;
  }
  if (assets.has(url.pathname)) {
    response.setHeader('Content-Type', url.pathname.endsWith('.js') ? 'text/javascript' : url.pathname.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8');
    response.end(assets.get(url.pathname)); return;
  }
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  response.end(`<!doctype html><html><meta charset="utf-8"><style>body{margin:0}iframe{border:0;width:100vw;height:100vh}</style><iframe id="chat" src="/loom.html?revision=fixture&scene_id=desktop-fixture&scene_label=Desktop"></iframe><script>
    window.received=[];
    window.addEventListener('message', event => {
      if(event.source!==document.querySelector('iframe').contentWindow) return;
      window.received.push(event.data);
      if(event.data.type==='beings:scene-capture') event.source.postMessage({type:'beings:scene-captured',id:event.data.id},location.origin);
    });
  </script></html>`);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
testRun: {
try {
  browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : { channel: 'chrome' }) });
  const page = await browser.newPage({ viewport: { width: 1100, height: 850 } });
  page.setDefaultTimeout(10000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const origin = 'http://127.0.0.1:' + server.address().port;
  await page.goto(origin);
  const frame = page.frameLocator('#chat');
  const child = () => page.frames().find(frame => frame.url().includes('/loom.html'));
  const post = data => page.evaluate(data => document.querySelector('iframe').contentWindow.postMessage(data, location.origin), data);
  await frame.locator('.message.user').nth(11).waitFor();
  const deliveredFile = frame.getByRole('button', {name:'预览文件：文件交付链路测试',exact:true});
  await deliveredFile.waitFor();
  const deliveryMessage = deliveredFile.locator('xpath=ancestor::div[contains(concat(" ", normalize-space(@class), " "), " message ")][1]');
  assert(!(await deliveryMessage.innerText()).includes('\"type\"'));
  assert((await deliveryMessage.innerText()).includes('下面是文件信息'));
  await mkdir('test-results', {recursive:true});
  await deliveryMessage.screenshot({animations:'disabled',path:'test-results/chat-being-files-mixed.png'});
  assert.equal(await frame.locator('a[href*="/v1/me/files/content"]').count(),0);
  await mkdir('test-results', {recursive:true});
  await deliveredFile.screenshot({animations:'disabled',path:'test-results/chat-being-files.png'});

  await child().evaluate(() => {
    document.querySelector('#input').addEventListener('keydown', event => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') event.stopPropagation();
    });
  });
  // Function selection stays in the add menu, without adding controls to the action row.
  await frame.getByRole('button', { name: '添加附件和工具', exact: true }).click();
  await frame.getByRole('menuitem', { name: /智能 UI/ }).click();
  await frame.getByRole('menu', { name: '添加附件和工具', exact: true }).waitFor({state:'hidden'});
  await mkdir('test-results', { recursive: true });
  await frame.locator('#input-area').screenshot({ path: 'test-results/chat-composer-compact.png' });
  const actionBounds = await Promise.all([
    frame.getByRole('button', { name: '添加附件和工具', exact: true }).boundingBox(),
    frame.locator('#send-btn').boundingBox(),
  ]);
  assert.ok(Math.abs(actionBounds[0].y + actionBounds[0].height / 2 - actionBounds[1].y - actionBounds[1].height / 2) < 2);
  // Edit rendered Markdown directly; JSON/source mode retains native text editing.
  const jsonDraft = '{"标题":"聚餐","人数":4,"id":9007199254740993123}';
  const editor = frame.locator('[data-slot="rich-composer"]');
  const input = frame.locator('#input');
  await input.press('ControlOrMeta+a');
  await input.press('Backspace');
  await input.pressSequentially('3. ');
  assert.equal(await input.locator('ol').getAttribute('start'), '3');
  const assertNoPlaceholder = async () => {
    assert.equal(await input.getAttribute('data-empty'), 'false');
    assert.equal(await input.evaluate(el => getComputedStyle(el, '::before').content), 'none');
  };
  await assertNoPlaceholder();
  await input.press('ArrowLeft');
  await input.press('ArrowRight');
  await frame.locator('#send-btn').focus();
  await input.focus();
  await assertNoPlaceholder();
  await frame.locator('#input-area').screenshot({ path: 'test-results/chat-numbered-list-placeholder.png' });
  await input.pressSequentially('第三项');
  assert.match(await input.innerText(), /第三项/);
  await input.press('ControlOrMeta+a');
  await input.press('Backspace');
  assert.equal(await input.getAttribute('data-empty'), 'true');
  const pasteDraft = async text => {
    await input.press('ControlOrMeta+a');
    await input.press('Backspace');
    await input.evaluate((el, text) => {
      const clipboardData = new DataTransfer(); clipboardData.setData('text/plain', text);
      el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
    }, text);
  };
  const paint = editor.locator('[data-slot="composer-highlight"]');
  await pasteDraft(jsonDraft);
  assert.equal(await editor.locator('[data-slot="composer-format"]').count(), 0);
  assert.equal(await paint.locator('.hljs-attr').count(), 3);
  assert.equal(await paint.textContent(), jsonDraft + '\n');
  assert.equal(await frame.locator('.draft-preview').count(), 0);
  await input.press('End');
  await input.press('ArrowLeft');
  await input.press('Backspace');
  assert.equal(await input.inputValue(), jsonDraft.slice(0, -2) + '}');
  assert.equal(await paint.textContent(), await input.inputValue() + '\n');
  await pasteDraft(jsonDraft);
  await mkdir('test-results', { recursive: true });
  await frame.locator('#input-area').screenshot({ path: 'test-results/chat-rich-draft.png' });
  const richDraft = '# 标题\n\n1. **每个事件单行完整**，保留 `JSON` 代码\n2. **支持嵌套**，所有节点平铺\n\n| 名称 | 人数 |\n| --- | --- |\n| 聚餐 | 4 |';
  await pasteDraft(richDraft);
  await input.locator('strong').first().waitFor();
  assert.equal(await input.locator('ol li').count(), 2);
  assert.equal(await input.locator('table').count(), 1);
  assert.ok(!(await input.textContent()).includes('**'));
  assert.equal(await editor.locator('[data-slot="composer-format"]').count(), 0, 'Typing Markdown must not reveal a toolbar');
  await input.locator('strong').first().waitFor();
  await frame.locator('#input-area').screenshot({ path: 'test-results/chat-markdown-editor.png' });
  await input.press('Control+End');
  await input.press('Shift+Enter');
  await page.keyboard.insertText('继续编辑');
  assert.ok((await input.textContent()).includes('继续编辑'));
  await input.press('ControlOrMeta+z');
  assert.ok(!(await input.textContent()).includes('继续编辑'));

  const longDraft = Array.from({ length: 30 }, (_, i) => JSON.stringify({ index: i, text: '长内容，检查自动换行与光标位置。'.repeat(3) })).join('\n');
  await pasteDraft(longDraft);
  await input.press('Control+End');
  await frame.locator('#input-area[data-long-draft]').waitFor();
  const scrollTops = await editor.evaluate(el => {
    const textarea = el.querySelector('textarea'), highlight = el.querySelector('pre');
    textarea.scrollTop = textarea.scrollHeight;
    textarea.dispatchEvent(new Event('scroll'));
    return [textarea.scrollTop, highlight.scrollTop];
  });
  assert.equal(scrollTops[0], scrollTops[1]);
  await page.setViewportSize({ width: 390, height: 844 });
  await child().evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await pasteDraft('{"op":"state","initial":"家常小聚"}\n{"op":"commit"}');
  await frame.locator('#input-area').screenshot({ path: 'test-results/chat-rich-draft-dark-mobile.png' });
  assert.equal(await frame.locator('#input-area').evaluate(el => el.scrollWidth <= el.clientWidth), true);
  const metrics = await editor.evaluate(el => {
    const input = el.querySelector('textarea'), paint = el.querySelector('pre');
    const a = getComputedStyle(input), b = getComputedStyle(paint);
    return { input: [a.fontFamily, a.fontSize, a.lineHeight, a.padding, input.clientWidth], paint: [b.fontFamily, b.fontSize, b.lineHeight, b.padding, paint.clientWidth] };
  });
  assert.deepEqual(metrics.input, metrics.paint);
  assert.equal(await frame.locator('#input-row').evaluate(el => {
    const editor = el.querySelector('[data-slot="rich-composer"]').getBoundingClientRect();
    const send = el.querySelector('#send-btn').getBoundingClientRect();
    return send.top >= editor.bottom;
  }), true, 'Send button stays below the editor without obscuring text');
  await page.setViewportSize({ width: 1100, height: 850 });
  await child().evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await pasteDraft(richDraft);
  await input.locator('strong').first().waitFor();
  await input.evaluate(el => el.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter',keyCode:229,isComposing:true,bubbles:true,cancelable:true})));
  assert.equal(await input.locator('strong').count(),2,'IME confirmation does not send');
  await input.press('ControlOrMeta+a');
  await input.press('Backspace');
  assert.equal(await input.textContent(), '', 'Select-all clears the entire rich document');
  if (process.argv.includes('--rich-text-only')) {
    await pasteDraft(richDraft);
    await input.locator('strong').first().waitFor();
    await input.press('Enter');
    await waitUntil(() => requests.length > 0, 'Rich text sends Markdown source');
    assert.ok(requests.at(-1).message.includes(richDraft), JSON.stringify(requests.at(-1).message));
    await frame.locator('.message.user').last().locator('strong').first().waitFor();
    await frame.locator('.message.being').last().getByText('React 回复完成', {exact:true}).waitFor();
    assert.equal(await input.textContent(), '', 'Successful send clears the rich editor');
    await input.press('ControlOrMeta+z');
    assert.equal(await input.textContent(), '', 'Undo cannot restore another draft after send');
    assert.deepEqual(errors, []);
    console.log('PASS: inline editable Markdown/JSON/JSONL, source preservation, format selection, scroll alignment and narrow layout.');
    break testRun;
  }
  await frame.locator('#input').focus();
  await page.keyboard.press('Control+f');
  await page.waitForFunction(() => window.received.some(item => item.type === 'beings:chat-search'));
  await post({type:'beings:search-request',query:'历史'});
  await page.waitForFunction(()=>window.received.some(item=>item.type==='beings:search-index' && item.query==='历史' && item.loading===false));
  const searchResults=await page.evaluate(()=>window.received.filter(item=>item.type==='beings:search-index').at(-1).entries);
  assert.ok(searchResults.some(entry=>entry.role==='user'));
  await post({type:'beings:search-request',query:'回复'});
  await page.waitForFunction(()=>window.received.some(item=>item.type==='beings:search-index' && item.query==='回复' && item.loading===false));
  const replyResult=await page.evaluate(()=>window.received.filter(item=>item.type==='beings:search-index' && item.query==='回复').at(-1).entries.find(entry=>entry.role==='being'));
  assert.ok(replyResult);
  await post({type:'beings:search-jump',id:replyResult.id});
  await frame.locator('.message.index-target').waitFor();
  for (const modifier of ['Control', 'Meta']) {
    await page.evaluate(() => { window.received = []; });
    await frame.locator('#input').press(`${modifier}+Shift+P`);
    await page.waitForFunction(() => window.received.some(item => item.type === 'beings:plugin-commands'));
  }
  assert.equal(await frame.locator('#messages .message').count(), 25);
  const messageFor = text => frame.getByText(text, { exact: true }).locator('xpath=ancestor::div[contains(concat(" ", normalize-space(@class), " "), " message ")][1]');
  assert.equal(await frame.locator('.message .meta time').count(),0,'Bubble metadata no longer repeats timestamps');
  assert.ok(await frame.locator('.message-time-divider').count()>=2,'Calendar gaps retain timeline labels');
  await messageFor('历史问题 1').locator('.message-bubble-body').click({button:'right'});
  assert.match(await frame.locator('[role="menu"][aria-label="消息操作"] time').getAttribute('title'),/2024/,'Full time stays available in the message menu');
  await page.keyboard.press('Escape');
  assert.equal(await frame.locator('#messages img').count(), 0);
  assert.equal(await frame.locator('#messages a[href^="javascript:"]').count(), 0);
  assert.ok(await frame.locator('.hljs-keyword').count());
  assert.equal(await frame.locator('code.lang-javascript').first().textContent(), 'const safe = "<script>never()</script>";');
  const historyMarkdown = frame.locator('.markdown-code-block').first();
  const otherMarkdown = frame.locator('.markdown-code-block').nth(1);
  assert.equal(await historyMarkdown.getByRole('button', { name: '预览', exact: true }).getAttribute('aria-pressed'), 'true');
  assert.equal(await historyMarkdown.getByRole('heading', { name: '客户端 Markdown 验证', exact: true }).count(), 1);
  assert.equal(await historyMarkdown.locator('table').count(), 1);
  assert.equal(await historyMarkdown.locator('.markdown-preview strong').first().textContent(), '完整显示');
  assert.equal(await historyMarkdown.locator('.markdown-preview script, .markdown-preview img').count(), 0);
  await historyMarkdown.getByRole('button', { name: '源码', exact: true }).click();
  assert.equal(await historyMarkdown.locator('code.lang-markdown').textContent(), markdownSource, 'History retains the entire fenced Markdown source');
  assert.equal(await frame.locator('code.lang-markdown script, code.lang-markdown a, code.lang-markdown table').count(), 0);
  assert.equal(await otherMarkdown.getByRole('button', { name: '预览', exact: true }).getAttribute('aria-pressed'), 'true', 'Each Markdown block keeps its own mode');
  await mkdir('test-results', { recursive: true });
  await historyMarkdown.screenshot({ path: 'test-results/chat-markdown-source-light.png' });
  await historyMarkdown.getByRole('button', { name: '预览', exact: true }).focus();
  await page.keyboard.press('Enter');
  assert.equal(await historyMarkdown.getByRole('heading', { name: '客户端 Markdown 验证', exact: true }).count(), 1);
  await historyMarkdown.screenshot({ path: 'test-results/chat-markdown-preview-light.png' });
  assert.equal(await frame.locator('.chat-code-link').getAttribute('href'), 'https://example.com/manual');
  await frame.getByRole('button', { name: '打开篝火', exact: true }).click();
  await page.waitForFunction(() => window.received.some(item => item.type === 'beings:open-place' && item.view === 'bonfire'));
  await pasteDraft('保留草稿');
  assert.equal(await frame.locator('#chat-index').count(),1);
  await frame.locator('.chat-index-tick').first().hover();
  await frame.locator('#chat-index-preview').waitFor();
  await frame.locator('.chat-index-tick').first().click();
  await frame.locator('.message.index-target').waitFor();
  assert.equal(await frame.locator('#input').evaluate(el => el instanceof HTMLTextAreaElement ? el.value : el.textContent), '保留草稿');
  await frame.locator('#messages').evaluate(el=>{el.scrollTop=0;el.dispatchEvent(new Event('scroll'));});
  await frame.locator('#chat-jump-latest').waitFor();
  assert.match(await frame.locator('#chat-jump-latest').getAttribute('aria-description'), /^下方还有[1-9]\d*条消息$/);
  await frame.locator('#chat-jump-latest').click();
  await child().waitForFunction(()=>{const el=document.querySelector('#messages');return el.scrollHeight-el.scrollTop-el.clientHeight<2;});
  await frame.locator('#chat-jump-latest').waitFor({state:'hidden'});
  assert.equal(await frame.locator('#input').evaluate(el => el instanceof HTMLTextAreaElement ? el.value : el.textContent), '保留草稿');
  assert.equal(await frame.locator('#chat-places').count(),0);
  assert.equal(await frame.locator('#messages').evaluate(el => getComputedStyle(el).scrollbarWidth),'none');
  await post({ type: 'beings:chat-action', action: 'model' });
  await frame.locator('#settings-panel.active').waitFor();
  await frame.locator('#llm-current').getByText('Claude Alpha', { exact: true }).waitFor();
  assert.equal(await frame.locator('#oauth-section').count(), 0);
  assert.equal(await frame.locator('.provider-group-label').first().textContent(), '自部署');
  await frame.getByRole('searchbox', { name: '搜索模型' }).fill('自部署');
  assert.equal(await frame.locator('.llm-item').count(), 1);
  assert.match(await frame.locator('.llm-item').textContent(), /Qwen Local.*无需密钥/);
  await frame.getByRole('searchbox', { name: '搜索模型' }).fill('');
  await frame.locator('#settings-panel').screenshot({ path: 'test-results/chat-self-hosted-light.png', animations: 'disabled' });
  await post({ type: 'beings:appearance', theme: 'dark' });
  await child().waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await frame.locator('#settings-panel').screenshot({ path: 'test-results/chat-self-hosted-dark.png', animations: 'disabled' });
  await post({ type: 'beings:appearance', theme: 'light' });
  await frame.getByRole('searchbox', { name: '搜索模型' }).fill('missing-provider');
  await frame.getByText('没有匹配的模型，试试其他名称。').waitFor();
  await frame.getByRole('searchbox', { name: '搜索模型' }).fill('deepseek');
  assert.equal(await frame.locator('.llm-item').count(), 1);
  await frame.getByRole('searchbox', { name: '搜索模型' }).fill('');
  await frame.locator('.llm-custom-link').click();
  await frame.locator('#s2-model').fill('custom-test'); await frame.locator('#s2-provider').fill('custom'); await frame.locator('#s2-base-url').fill('https://example.com/v1');
  rejectConfig = true; await frame.locator('#s2-apply').click(); await frame.locator('#s2-error').getByText(/fixture rejected/).waitFor();
  assert.equal(await frame.locator('#s2-model').inputValue(), 'custom-test');
  rejectConfig = false; await frame.locator('.step2-back').click(); await frame.getByRole('button', { name: /^DeepSeek Beta/ }).click();
  assert.equal(await frame.locator('#s2-provider').evaluate(el => el.readOnly), true);
  await frame.locator('#s2-api-key').fill('official-provider-key');
  await frame.locator('#s2-route [data-val="openrouter"]').click();
  assert.equal(await frame.locator('#s2-api-key').inputValue(), '', 'Changing providers must not reuse the previous provider key');
  assert.equal(await frame.locator('#s2-base-url').inputValue(), 'https://openrouter.ai/api/v1');
  await frame.locator('#s2-route [data-val="official"]').click();
  requireKey = true; await frame.locator('#s2-apply').click(); await frame.locator('#s2-error').getByText('fixture needs key').waitFor();
  await frame.locator('#s2-api-key').fill('fixture-key'); await frame.locator('#s2-apply').click();
  await frame.locator('#llm-current').getByText('DeepSeek Beta', { exact: true }).waitFor();
  assert.equal(patches.at(-1).api_key, 'fixture-key'); requireKey = false;
  const selfHosted = frame.getByRole('button', { name: /^Qwen Local/ });
  rejectConfig = true;
  await selfHosted.click(); await frame.locator('#cfg-status').getByText(/fixture rejected/).waitFor();
  assert.match(await frame.locator('#llm-current').textContent(), /DeepSeek Beta/);
  assert.equal(await frame.locator('#llm-step2').count(), 0, 'Self-hosted selection skips the provider/key form');
  rejectConfig = false; rollbackSelfHosted = true;
  await selfHosted.click(); await frame.locator('#cfg-status').getByText('已恢复上次可用配置').waitFor();
  assert.match(await frame.locator('#llm-current').textContent(), /DeepSeek Beta/);
  rollbackSelfHosted = false; requireKey = true;
  await selfHosted.click(); await frame.locator('#cfg-status').getByText('fixture needs key').waitFor();
  assert.match(await frame.locator('#llm-current').textContent(), /DeepSeek Beta/);
  requireKey = false;
  await selfHosted.click(); await frame.locator('#llm-current').getByText('Qwen Local', { exact: true }).waitFor();
  assert.deepEqual(patches.at(-1), { model: 'local/qwen-fixture', provider: 'self-hosted', base_url: 'http://115.190.110.33:7860/v1' });
  assert.match(await frame.locator('#llm-current .model-detail').textContent(), /自部署/);
  assert.equal(await selfHosted.count(), 0, 'The confirmed current model is removed from alternatives');
  await frame.locator('.model-parameters summary').click();
  await frame.locator('#cfg-thinking [data-val="high"]').click(); await frame.locator('#cfg-thinking [data-val="high"].active').waitFor();
  await frame.locator('#cfg-temperature').focus(); await page.keyboard.press('Home');
  await frame.locator('#cfg-temperature-val').getByText('0.0', { exact: true }).waitFor();
  assert.equal(patches.at(-1).temperature, 0);
  await frame.getByRole('button', { name: '恢复上次可用配置' }).click();
  await frame.locator('#cfg-status').getByText('设置已更新').waitFor();
  assert.equal(patches.at(-1).rollback, 'true');
  assert.equal(oauthRequests, 0, 'Unsupported account authorization must never be requested');
  await frame.getByRole('button', { name: '关闭模型设置' }).click();
  await post({ type: 'beings:chat-action', action: 'being' }); await frame.locator('#soul-card.active').waitFor();
  assert.match(await frame.locator('#soul-stats').innerText(), /7/);
  await frame.getByRole('button', { name: '关闭 Being 信息' }).click();
  await post({ type: 'beings:chat-action', action: 'privacy' }); await frame.locator('#privacy-panel.active').waitFor(); await frame.getByRole('button', { name: '关闭隐私说明' }).click();
  assert.equal(await frame.locator('#input').evaluate(el => el instanceof HTMLTextAreaElement ? el.value : el.textContent), '保留草稿');
  await child().evaluate(() => {
    const readAsDataURL = FileReader.prototype.readAsDataURL;
    FileReader.prototype.readAsDataURL = function (file) {
      setTimeout(() => readAsDataURL.call(this, file), 500);
    };
  });
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  await frame.locator('#file-input').setInputFiles({ name: 'pixel.png', mimeType: 'image/png', buffer: image });
  await frame.locator('#pending-files.active').waitFor();
  await frame.getByText(/pixel\.png.*正在读取/).waitFor();
  await pasteDraft('send-test'); await frame.locator('#send-btn').click();
  await frame.getByText('React 回复完成', { exact: true }).waitFor().catch(async error => {
    console.error('Attachment send state', JSON.stringify({ requests: requests.length, errors,
      draft: await frame.locator('#input').evaluate(el => el.value ?? el.editor.getMarkdown()),
      transcript: await frame.locator('#messages').innerText() }));
    throw error;
  });
  assert.equal(await frame.locator('.run-activity').count(), 0, 'Detailed reasoning is hidden by default');
  assert.equal(await frame.locator('.quiet-activity').count(), 0, 'Successful turns leave no thinking indicator');
  await post({type:'beings:reasoning-display',show:true});
  await frame.locator('.run-activity[data-outcome="done"]').waitFor();
  assert.equal(requests.length, 1); assert.equal(requests[0].attachments[0].media_type, 'image/png'); assert.equal(requests[0].attachments[0].data, image.toString('base64'));
  assert.equal(await frame.locator('.run-activity').count(), 1, 'One process record per completed turn');
  assert.equal(await frame.locator('.run-activity.running').count(), 0);
  await frame.locator('.run-activity > summary').click(); assert.match(await frame.locator('.run-list').innerText(), /fixture.txt/);
  assert.equal(await frame.locator('.run-tool-details pre').count(), 0, 'Collapsed tool details do not mount full output');
  await frame.locator('.run-entry[data-tool] > summary').click();
  assert.match(await frame.locator('.run-tool-details').innerText(), /fixture file read/);
  await frame.locator('.run-tool-details pre').filter({hasText:'final diagnostic'}).waitFor();
  assert.match(await frame.locator('.run-tool-details').innerText(), /退出码\s*0/);
  assert.match(await frame.locator('.run-tool-details').innerText(), /1.25 秒/);
  assert.equal(await child().evaluate(() => window.toolInjected), undefined, 'Tool output is rendered as text');
  await frame.locator('.run-activity').screenshot({path:'test-results/chat-tool-details-light.png'});
  await page.setViewportSize({width:390,height:844});
  await post({type:'beings:appearance',theme:'dark'});
  await child().waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await frame.locator('.run-activity').screenshot({path:'test-results/chat-tool-details-dark-mobile.png'});
  assert.equal(await frame.locator('.run-tool-details').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
  await page.setViewportSize({width:1100,height:850});
  await post({type:'beings:appearance',theme:'light'});
  await frame.locator('.run-activity > summary').click();
  await frame.locator('.run-tool-details pre').first().waitFor({state:'detached'});
  assert.equal(await frame.locator('.run-tool-details pre').count(), 0);
  const toolReply = frame.locator('.message.being').filter({ hasText: 'React 回复完成' });
  assert.equal(await toolReply.count(), 1, 'Tool-separated speech belongs in one bubble');
  assert.match(await toolReply.innerText(), /开始回复。/);
  const repliesBeforeContinuation = await frame.locator('.message.being:not(.thinking-indicator)').count();
  await pasteDraft('continuation'); await frame.locator('#send-btn').click();
  await page.waitForFunction(() => window.received.some(item => item.type === 'beings:scene-result' && item.ok));
  await frame.locator('.message.being:not(.thinking-indicator)').nth(repliesBeforeContinuation + 1).waitFor();
  await frame.locator('.run-activity.running').waitFor({ state: 'hidden' });
  const continuationReplies = await frame.locator('.message.being:not(.thinking-indicator)').allTextContents();
  assert.equal(continuationReplies.length, repliesBeforeContinuation + 2,
    `A reply boundary must split continuation bubbles: ${JSON.stringify(continuationReplies.slice(-4))}`);
  await post({type:'beings:reasoning-display',show:false});
  await pasteDraft('hold'); await frame.locator('#send-btn').click(); await frame.locator('#send-btn.stop').waitFor();
  await frame.locator('.thinking-dots').waitFor();
  assert.equal(await frame.locator('.run-activity').count(), 0);
  await frame.locator('.thinking-bubble').screenshot({path:'test-results/thinking-dots.png'});
  const lightBubble = await frame.locator('.thinking-bubble').evaluate(el => getComputedStyle(el).backgroundColor);
  await post({type:'beings:appearance',theme:'dark'});
  await child().waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  assert.notEqual(await frame.locator('.thinking-bubble').evaluate(el => getComputedStyle(el).backgroundColor),lightBubble);
  await frame.locator('.thinking-bubble').screenshot({path:'test-results/thinking-dots-dark.png'});
  await page.emulateMedia({reducedMotion:'reduce'});
  assert.equal(await frame.locator('.thinking-dots i').first().evaluate(el => getComputedStyle(el).animationName),'none');
  await page.emulateMedia({reducedMotion:'no-preference'});
  await post({type:'beings:appearance',theme:'light'});

  await post({type:'beings:reasoning-display',show:true});
  const thinkingSummary = frame.locator('.run-activity.running > summary');
  const thinkingSpinner = thinkingSummary.locator('.run-icon');
  const restingBackground = await thinkingSummary.evaluate(el => getComputedStyle(el).backgroundColor);
  await thinkingSpinner.hover();
  assert.notEqual(await thinkingSummary.evaluate(el => getComputedStyle(el).backgroundColor), restingBackground);
  assert.equal(await thinkingSpinner.evaluate(el => {
    const icon = el.getBoundingClientRect();
    const summary = el.closest('summary').getBoundingClientRect();
    return icon.left > summary.left && icon.right < summary.right &&
      Math.abs((icon.top + icon.bottom) - (summary.top + summary.bottom)) <= 2;
  }), true, 'The spinner is centered inside the summary hover target');

  // Release the first token only after inspecting the waiting state. Sending it
  // with `thinking` made the screenshot race an intentionally removed indicator.
  event(heldResponse, 'content_block_delta', {delta:{text:'正在核对本轮请求。'}});
  await frame.getByText('正在核对本轮请求。',{exact:true}).waitFor();
  await frame.locator('.thinking-bubble').waitFor({state:'detached'});
  event(heldResponse, 'tool_use', {id:'after-commentary',name:'read_file',input:{path:'/tmp/current-turn.txt'}});
  await frame.locator('.run-activity[data-status="working"]').waitFor();
  const activityAfterCommentary = () => frame.locator('#messages').evaluate(el => {
    const commentary = [...el.querySelectorAll('.message.being')].find(message=>message.textContent.includes('正在核对本轮请求。'));
    const activity = el.querySelector('.quiet-activity, .run-activity[data-status="working"]');
    return !!commentary && !!activity && !!(commentary.compareDocumentPosition(activity) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  assert.equal(await activityAfterCommentary(),true,'the live tool belongs after the commentary');
  await post({type:'beings:reasoning-display',show:false});
  await frame.locator('.quiet-activity[data-status="working"]').waitFor();
  assert.equal(await activityAfterCommentary(),true,'quiet progress uses the same position');
  event(heldResponse, 'tool_result', {toolCallId:'after-commentary',content:'current turn checked'});
  await frame.locator('.quiet-activity[data-status="thinking"]').waitFor();
  await post({type:'beings:reasoning-display',show:true});

  assert.equal(await frame.locator('.run-stop').count(), 0, 'Stop belongs in the composer');
  await pasteDraft('   ');
  assert.equal(await frame.locator('#send-btn').getAttribute('aria-label'), '停止处理');
  await pasteDraft('继续补充');
  assert.equal(await frame.locator('#send-btn').getAttribute('aria-label'), '引导');
  await pasteDraft('');
  await frame.getByRole('button', {name:'停止处理',exact:true}).waitFor();
  await frame.locator('#file-input').setInputFiles({ name: 'splice.txt', mimeType: 'text/plain', buffer: Buffer.from('splice attachment') });
  await frame.locator('#pending-files.active').waitFor();
  await child().waitForFunction(() => !document.querySelector('#send-btn').disabled);
  assert.equal(await frame.locator('#send-btn').isEnabled(), true, 'Attachments can be sent without text after reading completes');
  await pasteDraft('additional input'); await frame.locator('#send-btn').click();
  await waitUntil(() => requests.at(-1)?.message === 'additional input', 'The interrupting message reaches the server');
  assert.equal(requests.at(-1).attachments[0].data, Buffer.from('splice attachment').toString('base64'));
  assert.equal(await frame.getByText(/消息已送达/).count(), 0, 'Interrupting a reply does not add a system bubble to the conversation');
  rejectStop = true;
  const activeDuringHold = await (await fetch(origin + '/api/stream/active')).json();
  assert.equal(activeDuringHold.stream_id, liveStream.stream_id);
  assert.equal(activeDuringHold.finished, false);
  assert.ok(activeDuringHold.events.some(item => item.event === 'content_block_delta'));
  await frame.locator('#send-btn.stop').click();
  await frame.getByRole('alert').filter({hasText:'停止请求尚未确认'}).waitFor({state:'attached'});
  await frame.getByRole('button', {name:'再次停止',exact:true}).waitFor();
  // Recheck the live task after the attention debounce, as a slow CI run does.
  await page.waitForTimeout(1600);
  const readsBeforeAttention = activeReads;
  await child().evaluate(() => window.dispatchEvent(new Event('focus')));
  await waitUntil(() => activeReads > readsBeforeAttention, 'Focus rechecks the still-active task after a failed stop');
  event(heldResponse, 'content_block_delta', {delta:{text:'停止失败后仍继续接收进展'}});
  await frame.getByText(/停止失败后仍继续接收进展/).waitFor();
  rejectStop = false;
  await frame.getByRole('button', {name:'再次停止',exact:true}).click();
  await frame.locator('.run-activity[data-outcome="stopped"]').waitFor(); assert.equal(stopCount, 2);
  await pasteDraft('http-error'); await frame.locator('#send-btn').click(); await frame.getByRole('alert').filter({hasText:'fixture request failed'}).waitFor({state:'attached'});
  assert.equal(await frame.locator('.run-activity.running').count(), 0);
  assert.equal(await frame.locator('.run-activity').last().getAttribute('data-outcome'), 'error');
  await pasteDraft('');
  const workRequestCount = requests.length;
  await post({ type: 'beings:scene-draft', id: 'work-draft', sceneId: 'desktop-fixture',
    reference: false, text: '/work 帮我创建一个任务：', expiresAt: Date.now() + 10000 });
  await frame.locator('#input [data-command="work"]').waitFor();
  await frame.locator('#input').getByText('帮我创建一个任务：', { exact: false }).waitFor();
  await child().waitForFunction(() => document.activeElement?.id === 'input');
  await page.keyboard.insertText('生成一份可筛选的议程 HTML');
  await frame.locator('#input').getByText('帮我创建一个任务：生成一份可筛选的议程 HTML', { exact: false }).waitFor();
  assert.equal(requests.length, workRequestCount);
  await pasteDraft('');
  const draft = { type: 'beings:scene-draft', id: 'draft1', text: '一起看：以下是引用内容：fixture', expiresAt: Date.now() + 10000 };
  await post(draft); await child().waitForFunction(() => (document.querySelector('#input').value ?? document.querySelector('#input').textContent).includes('fixture'));
  await post({ ...draft, id: 'draft2', text: '不得覆盖已有草稿' });
  await page.waitForFunction(() => window.received.some(item => item.type === 'beings:scene-draft-result' && item.id === 'draft2' && item.ok === false));
  await frame.locator('#send-btn').click();
  await page.waitForFunction(() => window.received.some(item => item.type === 'beings:scene-result' && item.hasSceneDraft && item.ok));
  await frame.locator('.run-activity.running').waitFor({ state: 'hidden' });
  // A fresh React root catches up using replay sequence numbers without duplicating deltas.
  active = { stream_id: 'replay-fixture', origin: 'human', next_seq: 4, reply: 'replay-once-complete', events: [
    { seq: 1, event: 'content_block_delta', data: { delta: { text: 'replay-once-' } } },
    { seq: 2, event: 'content_block_delta', data: { delta: { text: 'complete' } } },
    { seq: 3, event: 'message_stop', data: {} },
  ] };
  await page.reload(); await frame.getByText('replay-once-complete', { exact: true }).waitFor();
  assert.equal(await frame.getByText('replay-once-complete', { exact: true }).count(), 1);
  await frame.locator('#messages').evaluate(el=>{el.scrollTop=0;el.dispatchEvent(new Event('scroll'));});
  await frame.locator('#chat-jump-latest').click();
  await frame.locator('#chat-jump-latest').waitFor({state:'hidden'});
  await mkdir('test-results', { recursive: true }); await page.screenshot({ path: 'test-results/chat-react-light.png' });
  await post({ type: 'beings:appearance', theme: 'dark' }); await post({ type: 'beings:reading', size: 19 });
  await child().waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await page.setViewportSize({ width: 420, height: 740 });
  assert.equal(await child().evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({ path: 'test-results/chat-react-dark-mobile.png' });
  // Keep a Markdown fence open across actual streamed React updates, then reload it from history.
  await pasteDraft('markdown-stream'); await frame.locator('#send-btn').click();
  const streamedMarkdown = frame.locator('.markdown-code-block').last();
  await streamedMarkdown.getByRole('heading', { name: markdownPrefix.slice(2), exact: true }).waitFor();
  assert.equal(await streamedMarkdown.locator('h1').textContent(), markdownPrefix.slice(2), 'An unfinished Markdown fence is previewed during streaming');
  await post({ type: 'beings:history-scope', scope: 'all', revision: 'fixture' });
  await page.waitForFunction(() => window.received.some(item => item.type === 'beings:history-scope-state' && item.scope === 'all'));
  await streamedMarkdown.getByRole('button', { name: '源码', exact: true }).click();
  assert.equal(await streamedMarkdown.locator('code.lang-md').textContent(), markdownPrefix);
  const markdownSplit = markdownSource.indexOf('## 验收标准');
  event(markdownResponse, 'content_block_delta', { delta: { text: markdownSource.slice(markdownPrefix.length, markdownSplit) } });
  await child().waitForFunction(() => document.querySelector('code.lang-md')?.textContent.includes('console.log(message)'));
  assert.equal(await streamedMarkdown.getByRole('button', { name: '源码', exact: true }).getAttribute('aria-pressed'), 'true', 'Streaming updates preserve the selected mode');
  await post({ type: 'beings:history-scope', scope: 'current', revision: 'fixture' });
  await child().waitForFunction(() => !document.querySelector('.message-scene'));
  assert.equal(await streamedMarkdown.getByRole('button', { name: '源码', exact: true }).getAttribute('aria-pressed'), 'true', 'Returning to the current scene preserves the active stream and Markdown mode');
  await streamedMarkdown.getByRole('button', { name: '预览', exact: true }).click();
  assert.equal(await streamedMarkdown.locator('table').count(), 1);
  event(markdownResponse, 'content_block_delta', { delta: { text: markdownSource.slice(markdownSplit) + '\n````' } });
  append('being', markdownFence('md'));
  event(markdownResponse, 'message_stop', { session_id: 'session-fixture' });
  markdownResponse.end(); markdownResponse = null;
  await frame.locator('.run-activity.running').waitFor({ state: 'hidden' });
  assert.equal(await child().evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  // Keep the final line mounted when history reconciliation replaces the
  // live row in the narrow timeline.
  await page.setViewportSize({ width: 420, height: 1400 });
  const finalLine = streamedMarkdown.locator('.markdown-preview').getByText('末尾校验：全文结束。', { exact: true });
  await finalLine.waitFor();
  assert.equal(await finalLine.count(), 1);
  await streamedMarkdown.screenshot({ path: 'test-results/chat-markdown-preview-dark-mobile.png' });
  await streamedMarkdown.getByRole('button', { name: '源码', exact: true }).click();
  assert.equal(await streamedMarkdown.locator('code.lang-md').textContent(), markdownSource, 'Finishing the fence retains all source text');
  await streamedMarkdown.screenshot({ path: 'test-results/chat-markdown-source-dark-mobile.png' });
  await page.setViewportSize({ width: 420, height: 740 });
  await page.reload();
  await streamedMarkdown.locator('.markdown-preview h1').waitFor();
  await streamedMarkdown.getByRole('button', { name: '源码', exact: true }).click();
  assert.equal(await streamedMarkdown.locator('code.lang-md').textContent(), markdownSource, 'History reload preserves the streamed Markdown');

  const lead = '请检查下面的长 JSON ';
  const rawJSON = JSON.stringify({ token: 'x'.repeat(512), events: Array.from({ length: 120 }, (_, seq) => ({
    seq, data: { delta: { text: '｜DSML｜ `literal` **a  b** \\ </footer>' } },
  })) }, null, 2);
  await input.click();
  await page.keyboard.insertText(lead);
  await input.evaluate((el, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', text);
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
  }, rawJSON);
  assert.equal(await input.inputValue(), lead + rawJSON);
  assert.equal(await input.evaluate(el => el.selectionStart), lead.length + rawJSON.length);
  // Make a temporarily invalid edit, then restore valid JSON in the same draft.
  await input.press('Backspace');
  await page.keyboard.insertText(',\n  "edited": true\n}');
  const expectedJSONMessage = lead + rawJSON.slice(0, -1) + ',\n  "edited": true\n}';
  assert.equal(await input.inputValue(), expectedJSONMessage);
  const jsonBubble = frame.locator('.message.user').filter({ hasText: lead.trim() });
  await frame.locator('#send-btn').click();
  await jsonBubble.waitFor();
  assert.equal(await jsonBubble.locator('.content').textContent(), expectedJSONMessage);
  await waitUntil(() => requests.at(-1)?.message === expectedJSONMessage, 'JSON is sent without rewriting');
  const jsonSeq = history.find(row => row.content === expectedJSONMessage).seq;
  const replySeq = jsonSeq + 1;
  await waitUntil(() => history.some(row => row.seq === replySeq && row.role === 'being'), 'JSON reply is persisted');
  await frame.locator('.message.being').filter({ hasText: 'React 回复完成' }).last().waitFor();
  await page.reload();
  await frame.locator(`.message.being[data-history-seq="${replySeq}"]`).waitFor();
  assert.equal(await jsonBubble.count(), 1);
  assert.equal(await jsonBubble.getAttribute('data-history-seq'), String(jsonSeq));
  assert.equal(await jsonBubble.locator('.content').textContent(), expectedJSONMessage);
  assert.equal(await jsonBubble.locator('.content').evaluate(bubble => bubble.scrollWidth <= bubble.clientWidth), true);
  assert.deepEqual(await frame.locator(`.message[data-history-seq="${jsonSeq}"], .message[data-history-seq="${replySeq}"]`)
    .evaluateAll(items => items.map(item => Number(item.dataset.historySeq))), [jsonSeq, replySeq]);

  await page.setViewportSize({width:390,height:844});
  await post({type:'beings:reasoning-display',show:true});
  await input.fill('activity summary layout');
  await frame.locator('#send-btn').click();
  const activitySummary = frame.locator('.run-activity[data-outcome="done"] > summary').filter({hasText:'1 次结果未确认'});
  assert.match(await activitySummary.innerText(), /用时 .+秒\s+1 次工具调用失败\s+1 次结果未确认/);
  assert.equal(await activitySummary.evaluate(el => {
    const items = Array.from(el.querySelectorAll('.run-elapsed, .run-failures, :scope > span:not([class])'));
    const centers = items.map(item => {
      const rect = item.getBoundingClientRect();
      return rect.top + rect.height / 2;
    });
    return items.length === 3 && Math.max(...centers) - Math.min(...centers) <= 1 &&
      el.scrollWidth <= el.clientWidth + 1 &&
      items.every(item => getComputedStyle(item).whiteSpace === 'nowrap' && item.scrollWidth <= item.clientWidth + 1);
  }), true, 'Elapsed time, failed calls and unconfirmed calls fit on one line');

  await post({type:'beings:reasoning-display',show:false});
  await activitySummary.waitFor({state:'detached'});
  const failedRun = frame.locator('.run-activity[data-outcome="done"]').filter({hasText:'1 次工具调用失败'});
  await failedRun.locator(':scope > summary').click();
  await failedRun.locator('.run-entry-title').getByText('read_file', {exact:true}).waitFor();
  await failedRun.locator('.run-tool-details pre').getByText('fixture permission denied', {exact:true}).waitFor();
  assert.equal(await failedRun.locator('.run-entry').count(), 1);
  await input.fill('follow up after failed tool');
  await frame.locator('#send-btn').click();
  await waitUntil(() => history.some(row => row.content === 'follow up after failed tool' && history.some(reply => reply.seq === row.seq + 1 && reply.role === 'being')), 'Follow-up reply is persisted');
  await frame.locator('.message.being').filter({hasText:'React 回复完成'}).last().waitFor();
  await failedRun.locator('.run-tool-details pre').getByText('fixture permission denied', {exact:true}).waitFor();

  await child().evaluate(() => {
    navigator.clipboard.writeText = async text => { window.copiedConversation = text; };
  });
  const selectedMessage = frame.locator('.message.user').filter({hasText:'activity summary layout'});
  await selectedMessage.locator('.message-bubble-body').hover();
  await selectedMessage.getByRole('button', {name:'更多消息操作', exact:true}).click();
  await frame.getByRole('menuitem', {name:'复制对话流 JSON', exact:true}).press('Enter');
  const exported = await child().evaluate(() => JSON.parse(window.copiedConversation));
  assert.equal(exported.version, 1);
  assert.deepEqual(exported.timeline.filter(item => item.role === 'user').map(item => item.text), ['activity summary layout']);
  assert(exported.timeline.some(item => item.role === 'being' && item.text.includes('React 回复完成')));
  const trace = exported.timeline.find(item => item.kind === 'run').entries;
  assert(trace.some(entry => entry.type === 'think' && entry.text.includes('检查 React 状态与协议')));
  assert(trace.some(entry => entry.error && entry.toolCallId === 'failed-tool' && entry.resultDetail === 'fixture permission denied'));

  await input.fill('保留主对话草稿');
  const homeRequest = '请安排核对活动议程';
  const sentFromHome = page.waitForResponse(response => new URL(response.url()).pathname === '/api/chat/stream' &&
    response.request().postDataJSON()?.message.includes('请安排核对活动议程'));
  await post({ type: 'beings:work-home-send', id: 'work-home-fixture', revision: 'fixture', sceneId: 'desktop-fixture',
    text: homeRequest, expiresAt: Date.now() + 8000 });
  await page.waitForFunction(() => window.received.some(item => item.type === 'beings:work-home-send-result' && item.id === 'work-home-fixture' && item.ok));
  const homeResponse = await sentFromHome;
  assert.equal(homeResponse.status(), 200);
  assert.equal(homeResponse.request().postDataJSON().scene_id, 'desktop-fixture');
  assert(homeResponse.request().postDataJSON().message.startsWith('/work ' + homeRequest));
  assert.match(homeResponse.request().postDataJSON().message, /@work create/);
  await frame.locator('.message.user').filter({hasText:homeRequest}).locator('[data-command="work"]').waitFor();
  assert(heldResponse && !heldResponse.writableEnded, 'Home acknowledges acceptance while the reply is still streaming');
  assert.equal(await input.textContent(), '保留主对话草稿');
  await post({ type: 'beings:work-home-send', id: 'work-home-queued', revision: 'fixture', sceneId: 'desktop-fixture',
    text: '补充验收要求', expiresAt: Date.now() + 8000 });
  await page.waitForFunction(() => window.received.some(item => item.type === 'beings:work-home-send-result' && item.id === 'work-home-queued' && item.ok === true));
  assert(!requests.some(request => request.message.startsWith('/work 补充验收要求')));
  const queuedReply = frame.locator('.message.being').filter({hasText:'验收要求已收到'});
  assert.equal(await queuedReply.count(), 0);
  event(heldResponse, 'content_block_delta', { delta: { text: '验收安排已经开始。' } });
  append('being', '验收安排已经开始。');
  event(heldResponse, 'message_stop', { session_id: 'session-fixture' });
  heldResponse.end();
  heldResponse = null;
  await queuedReply.waitFor();
  assert.equal(await input.textContent(), '保留主对话草稿');
  await post({ type: 'beings:work-home-send', id: 'work-home-rejected', revision: 'fixture', sceneId: 'desktop-fixture',
    text: 'Work 首页拒绝发送', expiresAt: Date.now() + 8000 });
  await page.waitForFunction(() => window.received.some(item => item.type === 'beings:work-home-send-result' && item.id === 'work-home-rejected' && item.ok === false));
  assert.equal(await input.textContent(), '保留主对话草稿');

  // The standalone browser build exposes its own React settings controls.
  await page.goto(origin + '/loom.html');
  await page.getByRole('button', { name: '模型设置', exact: true }).click();
  await page.locator('#settings-panel.active').waitFor();
  await page.locator('.llm-item').first().waitFor();
  assert.equal(await page.locator('.llm-item').first().evaluate(button => {
    const name = button.querySelector('.model-option-name').getBoundingClientRect();
    const detail = button.querySelector('.model-option-detail').getBoundingClientRect();
    return detail.top >= name.bottom && button.scrollWidth <= button.clientWidth;
  }), true, 'Narrow model cards keep names and hints on separate rows');
  assert.equal(await page.locator('#settings-panel').evaluate(panel => panel.scrollWidth <= panel.clientWidth), true);
  await page.getByRole('button', { name: '关闭模型设置' }).click();
  assert.deepEqual(errors, []);
  console.log('PASS: React history/index/Markdown, searchable model settings without unsupported OAuth, API keys and parameters, attachments, live and spliced streams, stop/error cleanup, scene drafts, replay, dark/narrow layout.');
} finally {
  heldResponse?.end(); markdownResponse?.end(); await browser?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
}
}
