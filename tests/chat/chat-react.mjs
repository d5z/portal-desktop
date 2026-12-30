import { standaloneChat } from '../support/standalone-chat.mjs';
// Exercise the actual bundled React chat against a local protocol fixture.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
const assets = await standaloneChat();
// DOM textContent normalizes line endings; keep the fixture expectation stable
// when the checkout preserves CRLF on Windows.
const markdownSource = (await readFile(new URL('../fixtures/markdown-code.md', import.meta.url), 'utf8')).replace(/\r\n?/g, '\n').trimEnd();
const markdownPrefix = markdownSource.split('\n')[0];
const markdownFence = language => `\`\`\`\`${language}\n${markdownSource}\n\`\`\`\``;
let seq = 1;
const history = [];
const append = (role, content, scene_id = 'desktop-fixture') => history.push({ seq: seq++, role, content, scene_id, at: new Date().toISOString() });
for (let i = 1; i <= 12; i++) {
  append('user', `历史问题 ${i}`);
  // Leave enough rows between the first question and the plan to exceed the reader's buffer.
  if (i === 2) for (let part = 1; part <= 16; part++) append('being', `补充回复 ${part}`);
  append('being', Array.from({ length: 6 }, (_, j) => `第 ${i} 轮回复，第 ${j + 1} 段。`).join('\n\n'));
}
const websitePlanId = 'goal_12345678-abcd-4321-9876-123456789abc';
history.at(-9).proactive = true;
history.at(-9).content = '计划如下，确认后我来安排。\n\n```work-plan\n' + JSON.stringify({
  kind:'goal',title:'河岸手册初稿',summary:'交付两页离线手册',steps:[
    {title:'制作首页',instruction:'交付首页',executor:'',after:0},
    {title:'制作议程',instruction:'交付议程页',executor:'',after:0},
    {title:'检查首页',instruction:'检查首页布局',executor:'',after:1},
    {title:'打包手册',instruction:'汇总两页',executor:'',after:[2,3]},
  ],
  questions:[
    {question:'这条推送应该在哪个范围显示？',options:['全部对话','仅当前场景']},
    {question:'手册需要包含哪些内容？',options:['首页和议程']},
    {question:'手册应如何交付？',options:['离线文件']},
  ],
}) + '\n```\n\n首页和议程页可以并行制作。';
history.at(-8).content = '/work 我已确认以下目标方案，请按此创建：河岸开放日手册\n交付两页离线手册\n【纳入的步骤】\n制作首页\n【原草案名称】\n河岸手册初稿\n【执行方式】\n创建后开工';
history.at(-6).content = `/work 请为 [@产品官网](beings://work/${websitePlanId}#plan) 安排任务`;
history.at(-5).content = '先确认交付范围。\n\n```work-plan\n' + JSON.stringify({
  kind: 'goal', title: '搭建产品官网', summary: '交付可直接在浏览器预览的官网原型。', criteria: ['可离线打开'],
  questions: [
    {question:'官网需要包含哪些页面或板块？',detail:'页面范围决定网站的导航结构和这次交付的内容。',options:['单页落地页','多页面站点','先完成首页与产品介绍']},
    {question:'首要展示什么内容？',options:['产品功能','应用案例']},
    {question:'网站如何交付？',options:['可离线浏览的文件','线上预览地址']},
  ],
  steps: [{title:'制作官网',instruction:'交付静态首页',executor:'',after:0},{title:'检查布局',instruction:'核对移动端布局',executor:'internal',after:1}],
}) + '\n```\n\n确定后我来安排执行。';
history[0].at = '2024-01-02T03:04:05.000Z';
history.at(-3).content = '已生成 **小镇介绍页**。\n\n下面是文件信息： ' + JSON.stringify({type:'being.files',version:1,files:[{
  path:'artifacts/20261104-delivery-v5/index.html',name:'文件交付链路测试',
  url:'https://home.beings.town/v1/me/files/content?path=artifacts/20261104-delivery-v5/index.html',
  size:5446,content_type:'text/html',caption:'云电脑生成 · 自包含 · 无外链'
}]});

append('being', '打开篝火，然后看 `seeds`。\n\n```javascript\nconst safe = "<script>never()</script>";\n```\n\n`https://example.com/manual`\n\n| 列一 | 列二 |\n| --- | --- |\n| 内容 | 内容 |\n\n[恶意链接](javascript:alert(1))\n\n<img src=x onerror=alert(1)>');
history.at(-1).content += '\n\n' + markdownFence('markdown');
history.at(-1).content += '\n\n```md\n## 第二个文档\n\n独立切换。\n```';
const lastHistorySeq = history.at(-1).seq;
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
    const input = JSON.parse(body); requests.push(input);
    append('user', input.message ?? input.content.find(part => part.type === 'text')?.text ?? '', input.scene_id);
    history.at(-1).scene_meta = input.scene_meta;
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
    if (input.message === 'activity summary layout') {
      event(response, 'reasoning', { text: ' [rs1:test-' });
      event(response, 'reasoning', { delta: 'fragment] 完成' });
    }
    if (input.message === 'hold') { heldResponse = response; return; }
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
  response.end(`<!doctype html><html><meta charset="utf-8"><style>body{margin:0}iframe{border:0;width:100vw;height:100vh}</style><iframe id="chat" src="/chat.html?revision=fixture&scene_id=desktop-fixture&scene_label=Desktop"></iframe><script>
    window.received=[];
    window.addEventListener('message', event => {
      if(event.source!==document.querySelector('iframe').contentWindow) return;
      window.received.push(event.data);
      if(event.data.type==='beings:scene-capture') event.source.postMessage({type:'beings:scene-captured',id:event.data.id,revision:event.data.revision},location.origin);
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
  const child = () => page.frames().find(frame => frame.url().includes('/chat.html'));
  const post = data => page.evaluate(data => document.querySelector('iframe').contentWindow.postMessage({revision:'fixture', ...data}, location.origin), data);
  await frame.locator(`[data-history-seq="${lastHistorySeq-2}"]`).waitFor();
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

  const plan = frame.getByRole('region',{name:'Being 工作计划'});
  const submittedPlan = frame.getByRole('region',{name:'已提交的方案'});
  await frame.locator('.chat-index-tick').nth(8).click();
  await submittedPlan.getByRole('heading',{name:'河岸开放日手册'}).waitFor();
  assert.equal(await submittedPlan.getByRole('button',{name:/创建/}).count(),0);
  await frame.getByText('先确认交付范围。',{exact:true}).waitFor();
  await frame.getByText('确定后我来安排执行。',{exact:true}).waitFor();
  await plan.scrollIntoViewIfNeeded();
  const bubbleGaps=card=>card.evaluate(el=>{
    const bounds=el.getBoundingClientRect();
    return [bounds.top-el.previousElementSibling.getBoundingClientRect().bottom,el.nextElementSibling.getBoundingClientRect().top-bounds.bottom];
  });
  const gaps=await bubbleGaps(plan);
  assert(gaps.every(gap=>gap>=14),JSON.stringify(gaps));
  await submittedPlan.locator('..').screenshot({path:'test-results/chat-submitted-plan-spacing.png'});
  assert.deepEqual(await bubbleGaps(submittedPlan),gaps);
  const sectionButton=plan.getByRole('button',{name:/^初始任务/});
  const scopeButton=plan.getByRole('button',{name:/^范围选择/});
  const detailsMode=plan.getByRole('button',{name:'编辑目标',exact:true});
  const briefMode=plan.getByRole('button',{name:'返回简要',exact:true});
  assert.equal(await detailsMode.getAttribute('aria-expanded'),'false');
  assert(await sectionButton.isHidden());
  assert.equal(await plan.getByRole('textbox').count(),0);
  await plan.getByText('交付可直接在浏览器预览的官网原型。',{exact:true}).waitFor();
  assert.deepEqual(await plan.getByRole('list',{name:'初始任务预览'}).getByRole('listitem').allTextContents(),['1制作官网由 Being 选择','2检查布局内置 Subagent · 等待任务 1']);
  assert(await plan.getByRole('button',{name:'创建并开工',exact:true}).isEnabled());
  await plan.screenshot({path:'test-results/work-plan-goal-brief.png'});
  await page.setViewportSize({width:390,height:720});
  assert.deepEqual(await bubbleGaps(submittedPlan),await bubbleGaps(plan));
  await submittedPlan.locator('..').screenshot({path:'test-results/chat-submitted-plan-spacing-narrow.png'});
  assert(await plan.evaluate(el=>el.scrollWidth===el.clientWidth));
  await plan.screenshot({path:'test-results/work-plan-goal-brief-narrow.png'});
  await frame.locator('.chat-index-tick').nth(7).click();
  const push = frame.locator('.message-push-bubble').filter({has:submittedPlan});
  await push.getByText('主动推送',{exact:true}).waitFor();
  await submittedPlan.getByRole('button',{name:'编辑原草案'}).click();
  const reopenedPlan = frame.locator('.message-push-bubble').getByRole('region',{name:'Being 工作计划'});
  const reopenedScope = reopenedPlan.getByRole('button',{name:/^范围选择/});
  for (const width of [1100, 300]) {
    await page.setViewportSize({width,height:850});
    const {card, message, overflow} = await reopenedPlan.evaluate(el=>({
      card:el.getBoundingClientRect().width,
      message:el.closest('.message-bubble-body').getBoundingClientRect().width,
      overflow:el.scrollWidth-el.clientWidth,
    }));
    assert(card >= message - 40 && overflow <= 1, JSON.stringify({width, card, message, overflow}));
    assert(await reopenedScope.locator('strong').evaluate(el=>{
      const text = document.createRange();
      text.selectNodeContents(el);
      return text.getClientRects().length === 1;
    }), `范围选择应保持单行（${width}px）`);
    await reopenedPlan.screenshot({path:`test-results/work-plan-proactive-${width}.png`,animations:'disabled'});
  }
  await reopenedPlan.getByRole('button',{name:'全部对话',exact:true}).click();
  await reopenedPlan.getByRole('button',{name:'下一题 · Q2'}).click();
  const agendaAnswer = reopenedPlan.getByRole('button',{name:'首页和议程',exact:true});
  await agendaAnswer.click();
  assert.equal(await agendaAnswer.getAttribute('aria-pressed'),'true');
  await reopenedPlan.getByRole('button',{name:'Q1',exact:true}).click();
  assert.equal(await reopenedPlan.getByRole('button',{name:'全部对话',exact:true}).getAttribute('aria-pressed'),'true');
  await reopenedPlan.getByRole('button',{name:/^初始任务/}).click();
  await reopenedPlan.getByRole('button',{name:'依赖关系'}).click();
  const graph = reopenedPlan.getByLabel('任务依赖图');
  await graph.getByRole('button',{name:/等待任务 2、3.*打包手册/}).waitFor();
  assert.equal(await graph.locator('path[data-relation="dependency"]').count(),3);
  for (const width of [510, 1200]) {
    await page.setViewportSize({width,height:850});
    await reopenedPlan.locator('[data-direction="'+(width===510?'vertical':'horizontal')+'"]').waitFor();
    await graph.screenshot({animations:'disabled',path:`test-results/work-plan-multi-${width}.png`});
    assert(await graph.evaluate(el=>{
      const svg=el.querySelector('svg');
      if(svg.clientHeight!==svg.parentElement.clientHeight)return false;
      const cards=[...el.querySelectorAll('button')].map(b=>b.getBoundingClientRect());
      return [...el.querySelectorAll('path[data-relation]')].every(path=>{
        const matrix=path.getScreenCTM();
        for(let i=0;i<path.getTotalLength();i+=4){
          const {x,y}=path.getPointAtLength(i).matrixTransform(matrix);
          if(cards.some(r=>x>r.left+1 && x<r.right-1 && y>r.top+1 && y<r.bottom-1))return false;
        }
        return true;
      });
    }),`依赖线被裁剪或穿过卡片（${width}px）`);
  }
  await reopenedPlan.getByRole('button',{name:'任务清单'}).click();
  await reopenedPlan.getByRole('button',{name:'2. 制作议程'}).click();
  await reopenedPlan.getByRole('button',{name:'删除此项'}).click();
  await reopenedPlan.getByText('等待「检查首页」',{exact:true}).waitFor();
  await reopenedPlan.getByRole('button',{name:'返回提交记录'}).click();
  await submittedPlan.getByRole('heading',{name:'河岸开放日手册'}).waitFor();
  await page.setViewportSize({width:1100,height:1200});
  await detailsMode.press('Enter');
  assert.equal(await briefMode.getAttribute('aria-expanded'),'true');
  assert(await briefMode.evaluate(button=>document.activeElement===button));
  assert.equal(await plan.getByLabel('目标名称',{exact:true}).inputValue(),'搭建产品官网');
  assert.equal(await plan.getByLabel('预期结果').inputValue(),'交付可直接在浏览器预览的官网原型。');
  assert(await sectionButton.isVisible());
  const originalFooter=await plan.getByRole('button',{name:'创建目标',exact:true}).elementHandle();
  await plan.screenshot({path:'test-results/work-plan-inline-website.png',animations:'disabled'});
  await page.setViewportSize({width:1100,height:850});
  assert(await plan.getByRole('button',{name:'下一题 · Q2'}).isDisabled());
  await plan.getByRole('button',{name:/单页落地页/}).click();
  await plan.getByRole('button',{name:'下一题 · Q2'}).click();
  await plan.getByLabel('自定义答案').fill('优先展示使用案例');
  await plan.getByRole('button',{name:'下一题 · Q3'}).click();
  await plan.getByRole('button',{name:'Q1',exact:true}).click();
  assert.equal(await plan.getByRole('button',{name:/单页落地页/}).getAttribute('aria-pressed'),'true');
  await page.setViewportSize({width:390,height:720});
  assert(await plan.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  assert((await plan.boundingBox()).width>=320);
  await plan.screenshot({path:'test-results/work-plan-questions-narrow.png'});
  await page.setViewportSize({width:1100,height:850});
  await sectionButton.click();
  assert(await plan.getByRole('button',{name:/2. 检查布局/}).isVisible());
  assert(await plan.getByRole('button',{name:'Q1',exact:true}).isVisible());
  await scopeButton.click();
  const savedAnswer=plan.getByRole('button',{name:/Q2.*优先展示使用案例/});
  await savedAnswer.click();
  assert.equal(await plan.getByLabel('自定义答案').inputValue(),'优先展示使用案例');
  await scopeButton.click();
  assert(await savedAnswer.isVisible());
  assert(await plan.getByRole('button',{name:'创建目标',exact:true}).evaluate((el,footer)=>el===footer,originalFooter));
  await plan.locator('..').screenshot({animations:'disabled',path:'test-results/work-plan-conversation.png'});
  await plan.getByLabel('预期结果').fill('交付可离线浏览的产品官网。');
  await briefMode.click();
  await plan.getByText('交付可离线浏览的产品官网。',{exact:true}).waitFor();
  // Scrolling a plan out of the virtual window must not discard edits or answers.
  await frame.locator('.chat-index-tick').first().click();
  await plan.waitFor({state:'detached'});
  await frame.locator('.chat-index-tick').nth(9).click();
  await plan.getByText('交付可离线浏览的产品官网。',{exact:true}).waitFor();
  assert.equal(await plan.getByRole('textbox').count(),0);
  await detailsMode.click();
  assert(await savedAnswer.isVisible());
  await plan.getByRole('button',{name:/2. 检查布局/}).click();
  const stepForm=plan.getByRole('form',{name:'编辑初始任务'});
  assert.equal(await frame.locator('dialog[open]').count(),0);
  assert(await stepForm.evaluate(form=>form.closest('li')?.textContent.includes('检查布局')));
  await stepForm.getByLabel('执行器',{exact:true}).selectOption('codex');
  await stepForm.getByLabel('交付要求',{exact:true}).fill('检查手机和桌面布局并附截图');
  await briefMode.click();
  assert(await plan.getByRole('button',{name:'创建目标',exact:true}).isDisabled());
  await detailsMode.click();
  assert.equal(await stepForm.getByLabel('交付要求',{exact:true}).inputValue(),'检查手机和桌面布局并附截图');
  await plan.getByRole('region',{name:'初始任务'}).screenshot({path:'test-results/work-plan-inline-edit.png'});
  await stepForm.getByRole('button',{name:'保存',exact:true}).click();
  await plan.getByRole('button',{name:/添加任务/}).click();
  await stepForm.getByLabel('任务名称').fill('临时步骤');
  assert.equal(await stepForm.getByRole('button',{name:'保存'}).isEnabled(),false);
  await stepForm.getByRole('button',{name:'取消'}).click();
  assert.equal(await plan.getByRole('button',{name:/临时步骤/}).count(),0);
  await plan.getByRole('button',{name:/添加任务/}).click();
  await stepForm.getByLabel('任务名称').fill('发布预览');
  await stepForm.getByLabel('交付要求').fill('提供预览地址');
  const prerequisites=stepForm.getByRole('group',{name:'前置任务'});
  assert.equal(await prerequisites.getByRole('checkbox',{checked:true}).count(),0);
  await prerequisites.getByLabel('2. 检查布局').check();
  await prerequisites.getByLabel('1. 制作官网').check();
  await stepForm.getByRole('button',{name:'保存'}).click();
  const layout=plan.getByLabel('纳入任务 2 检查布局');
  await layout.uncheck();
  await plan.getByText(/「发布预览」依赖任务 2/).waitFor();
  assert(await plan.getByRole('button',{name:'创建并开工'}).isDisabled());
  await layout.check();
  assert(await plan.getByRole('button',{name:'创建并开工'}).isEnabled());
  await plan.locator('summary').filter({hasText:'验收标准'}).click();
  await plan.getByRole('button',{name:/可离线打开/}).click();
  const criterionForm=plan.getByRole('form',{name:'编辑验收标准'});
  await criterionForm.getByLabel('通过条件').fill('断网打开首页后可跳转至案例');
  await criterionForm.getByLabel('验证方式').selectOption('human');
  await criterionForm.getByLabel('必选标准').uncheck();
  await criterionForm.screenshot({path:'test-results/work-plan-criterion.png'});
  await criterionForm.getByRole('button',{name:'保存'}).click();
  await plan.locator('summary').filter({hasText:'验收标准'}).click();
  await page.setViewportSize({width:390,height:670});
  const narrowPlan=await plan.boundingBox();
  assert(narrowPlan.width<=390);
  assert(await plan.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await plan.screenshot({path:'test-results/work-plan-inline-narrow.png'});
  await plan.locator('summary').filter({hasText:'验收标准'}).click();
  await plan.getByRole('button',{name:/添加验收标准/}).click();
  await criterionForm.getByLabel('标准标题').fill('临时标准');
  await criterionForm.getByRole('button',{name:'保存',exact:true}).click();
  await plan.getByRole('button',{name:/临时标准/}).click();
  await criterionForm.getByRole('button',{name:'删除此项'}).click();
  assert.equal(await plan.getByRole('button',{name:/临时标准/}).count(),0);
  await page.setViewportSize({width:1100,height:850});
  assert(await plan.getByRole('button',{name:'创建并开工',exact:true}).isVisible());
  await briefMode.click();
  assert(await plan.getByRole('button',{name:'创建目标',exact:true}).isVisible());
  assert(await plan.getByRole('list',{name:'初始任务预览'}).getByText('发布预览',{exact:false}).isVisible());
  await detailsMode.click();
  assert(await plan.getByRole('button',{name:'创建并开工',exact:true}).isVisible());
  await briefMode.click();
  await plan.getByRole('button',{name:'放入草稿',exact:true}).click();
  await plan.getByRole('status').waitFor();
  const preparedPlan = await frame.locator('#input').innerText();
  assert.match(preparedPlan,/搭建产品官网/);
  assert.equal(await frame.locator('#input').getByText('@产品官网',{exact:true}).count(),1);
  assert.match(preparedPlan,/交付可离线浏览的产品官网/);
  assert.match(preparedPlan,/发布预览｜由 Being 选择｜等待任务 1、2/);
  assert.match(preparedPlan,/可选，人工确认/);
  assert.match(preparedPlan,/断网打开首页后可跳转至案例/);
  assert.match(preparedPlan,/已选：单页落地页/);
  assert.match(preparedPlan,/自定义：优先展示使用案例/);
  assert.match(preparedPlan,/已跳过/);
  assert.match(preparedPlan,/Codex｜等待任务 1/);
  assert.match(preparedPlan,/检查手机和桌面布局并附截图/);
  assert.match(preparedPlan,/先建成待办，等我确认后再开工/);
  // A goal can delegate task discovery, while explicit exclusions and real dependencies remain binding.
  await detailsMode.click();
  await plan.getByLabel('纳入任务 1 制作官网',{exact:true}).uncheck();
  assert(await plan.getByRole('button',{name:'创建目标',exact:true}).isDisabled());
  await plan.getByLabel('纳入任务 2 检查布局',{exact:true}).uncheck();
  await plan.getByLabel('纳入任务 3 发布预览',{exact:true}).uncheck();
  assert(await plan.getByRole('button',{name:'创建目标',exact:true}).isEnabled());
  await frame.locator('#input').press('ControlOrMeta+a');
  await frame.locator('#input').press('Backspace');
  await plan.getByRole('button',{name:'放入草稿',exact:true}).click();
  const deferredTasks = await frame.locator('#input').innerText();
  assert.match(deferredTasks,/【纳入的任务】\s+由 Being 根据目标与已有任务动态拓展/);
  assert.match(deferredTasks,/【未纳入的任务】\s+制作官网/);
  assert.match(deferredTasks,/保留明确排除项和执行约束/);
  for (const title of ['发布预览','检查布局','制作官网']) {
    await plan.getByRole('button',{name:new RegExp(title)}).click();
    await stepForm.getByRole('button',{name:'删除此项'}).click();
  }
  await briefMode.click();
  assert(await plan.getByRole('button',{name:'创建目标',exact:true}).isEnabled());
  await frame.locator('#input').press('ControlOrMeta+a');
  await frame.locator('#input').press('Backspace');
  await plan.getByRole('button',{name:'放入草稿',exact:true}).click();
  const goalOnly = await frame.locator('#input').innerText();
  assert.match(goalOnly,/我已确认/);
  assert.match(goalOnly,/初始任务不代表固定流程/);
  assert.match(goalOnly,/断网打开首页后可跳转至案例/);
  assert.doesNotMatch(goalOnly,/【未纳入的任务】|完善目标计划|发布预览/);
  await plan.screenshot({path:'test-results/work-plan-dynamic-goal.png'});
  await frame.locator('#input').press('ControlOrMeta+a');
  await frame.locator('#input').press('Backspace');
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
  const isMac = await page.evaluate(() => /Mac/i.test(navigator.platform));
  for (const modifier of isMac ? ['Control', 'Meta'] : ['Control']) {
    await page.evaluate(() => { window.received = []; });
    await frame.locator('#input').press(`${modifier}+Shift+P`);
    await page.waitForFunction(() => window.received.some(item => item.type === 'beings:plugin-commands'));
  }
  await frame.locator('.chat-index-tick').first().click();
  await frame.locator('[data-history-seq="1"]').waitFor();
  assert.equal(await frame.locator(`[data-history-seq="${lastHistorySeq}"]`).count(),0);
  const messageFor = text => frame.getByText(text, { exact: true }).locator('xpath=ancestor::div[contains(concat(" ", normalize-space(@class), " "), " message ")][1]');
  assert.equal(await frame.locator('.message .meta time').count(),0,'Bubble metadata no longer repeats timestamps');
  assert.ok(await frame.locator('.message-time-divider').count()>=2,'Calendar gaps retain timeline labels');
  await messageFor('历史问题 1').locator('.message-bubble-body').click({button:'right'});
  assert.match(await frame.locator('[role="menu"][aria-label="消息操作"] time').getAttribute('title'),/2024/,'Full time stays available in the message menu');
  await page.keyboard.press('Escape');
  await frame.locator('#chat-jump-latest').click();
  await frame.locator(`[data-history-seq="${lastHistorySeq}"]`).waitFor();
  assert.equal(await frame.locator('#messages img').count(), 0);
  assert.equal(await frame.locator('#messages a[href^="javascript:"]').count(), 0);
  assert.ok(await frame.locator('.hljs-keyword').count());
  assert.equal(await frame.locator('code.lang-javascript').first().textContent(), 'const safe = "<script>never()</script>";');
  const historyMarkdown = frame.locator('.markdown-code-block').first();
  const otherMarkdown = frame.locator('.markdown-code-block').nth(1);
  assert.equal(await historyMarkdown.getByRole('tab', { name: '预览', exact: true }).getAttribute('aria-selected'), 'true');
  assert.equal(await historyMarkdown.getByRole('heading', { name: '客户端 Markdown 验证', exact: true }).count(), 1);
  assert.equal(await historyMarkdown.locator('table').count(), 1);
  assert.equal(await historyMarkdown.locator('.markdown-preview strong').first().textContent(), '完整显示');
  assert.equal(await historyMarkdown.locator('.markdown-preview script, .markdown-preview img').count(), 0);
  await historyMarkdown.getByRole('tab', { name: '源码', exact: true }).click();
  assert.equal(await historyMarkdown.locator('code.lang-markdown').textContent(), markdownSource, 'History retains the entire fenced Markdown source');
  assert.equal(await frame.locator('code.lang-markdown script, code.lang-markdown a, code.lang-markdown table').count(), 0);
  assert.equal(await otherMarkdown.getByRole('tab', { name: '预览', exact: true }).getAttribute('aria-selected'), 'true', 'Each Markdown block keeps its own mode');
  await mkdir('test-results', { recursive: true });
  await historyMarkdown.screenshot({ path: 'test-results/chat-markdown-source-light.png' });
  await historyMarkdown.getByRole('tab', { name: '预览', exact: true }).focus();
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
  await frame.getByText('没有匹配的模型').waitFor();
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
  await post({ type: 'beings:chat-action', action: 'being' }); await frame.locator('#soul-card:modal').waitFor();
  assert.match(await frame.locator('#soul-stats').innerText(), /7/);
  await frame.getByRole('button', { name: '关闭 Being 信息' }).click();
  await post({ type: 'beings:chat-action', action: 'privacy' }); await frame.locator('#privacy-panel.active').waitFor(); await frame.getByRole('button', { name: '关闭隐私说明' }).click();
  await frame.locator('#input:focus').waitFor();
  assert.equal(await frame.locator('#input').evaluate(el => el instanceof HTMLTextAreaElement ? el.value : el.textContent), '保留草稿');
  await frame.locator('#file-input').setInputFiles(['first.txt', 'second.txt', 'third.txt'].map(name => ({
    name, mimeType: 'text/plain', buffer: Buffer.from(name),
  })));
  const removeThirdFile = frame.getByRole('button', { name: '移除 third.txt', exact: true });
  await removeThirdFile.waitFor();
  await frame.getByRole('button', { name: '移除 second.txt', exact: true }).press('Enter');
  await removeThirdFile.and(frame.locator(':focus')).waitFor();
  await page.keyboard.press('Enter');
  await frame.getByRole('button', { name: '移除 first.txt', exact: true }).and(frame.locator(':focus')).waitFor();
  await page.keyboard.press('Enter');
  await frame.locator('#input:focus').waitFor();
  assert.equal(await frame.locator('#pending-files .pending-file').count(), 0);
  // Hold the read until after the click so Playwright cannot simply wait for an enabled button.
  const resumeImageRead = await child().evaluateHandle(() => {
    const readAsDataURL = FileReader.prototype.readAsDataURL;
    let resume;
    FileReader.prototype.readAsDataURL = function (file) {
      FileReader.prototype.readAsDataURL = readAsDataURL;
      resume = () => readAsDataURL.call(this, file);
    };
    return () => resume();
  });
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  await frame.locator('#file-input').setInputFiles({ name: 'pixel.png', mimeType: 'image/png', buffer: image });
  await frame.locator('#pending-files.active').waitFor();
  await frame.getByText(/pixel\.png.*正在读取/).waitFor();
  await pasteDraft('send-test');
  assert.ok(await frame.locator('#send-btn').isEnabled(), 'Send accepts a draft while reading the image');
  await frame.locator('#send-btn').click();
  assert.equal(requests.length, 0, 'Sending waits for the image bytes');
  await resumeImageRead.evaluate(resume => resume());
  await resumeImageRead.dispose();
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
  assert.equal(requests.length, 1);
  assert.equal(requests[0].attachments, undefined);
  assert.deepEqual(requests[0].content, [
    {type:'text', text:'send-test'},
    {type:'image', media_type:'image/png', data:image.toString('base64')},
  ]);
  assert.equal(await frame.locator('.run-activity').count(), 1, 'One process record per completed turn');
  assert.equal(await frame.locator('.run-activity.running').count(), 0);
  const chevronGap = summary => summary.evaluate(el =>
    el.querySelector('.run-chevron').getBoundingClientRect().left -
    el.querySelector('.run-elapsed').getBoundingClientRect().right);
  assert.equal(await chevronGap(frame.locator('.run-activity > summary')), 8, 'The hidden scene leaves no space after the duration');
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
  await pasteDraft('continuation'); await frame.locator('#send-btn').click();
  await page.waitForFunction(() => window.received.some(item => item.type === 'beings:scene-result' && item.ok));
  await frame.locator('.message.user').filter({ hasText: 'continuation' }).waitFor();
  await frame.locator('.message.being').filter({ hasText: 'React 回复完成' }).filter({ hasNotText: '开始回复。' }).last().waitFor();
  await frame.locator('.run-activity.running').waitFor({ state: 'hidden' });
  const continuationReplies = await frame.locator('.message.being:not(.thinking-indicator)').allTextContents();
  assert.ok(continuationReplies.at(-2).includes('开始回复。') && !continuationReplies.at(-2).includes('React 回复完成') &&
    continuationReplies.at(-1).includes('React 回复完成') && !continuationReplies.at(-1).includes('开始回复。'),
    `A reply boundary must split continuation bubbles: ${JSON.stringify(continuationReplies.slice(-4))}`);
  await post({type:'beings:reasoning-display',show:false});
  await pasteDraft('hold'); await frame.locator('#send-btn').click(); await frame.locator('#send-btn.stop').waitFor();
  const waitingButterfly = frame.locator('.thinking-bubble img');
  await waitingButterfly.waitFor();
  assert.ok(await waitingButterfly.evaluate(async img => {
    await img.decode();
    return img.currentSrc !== img.src && img.naturalWidth === 42;
  }));
  assert.equal(await frame.locator('.run-activity').count(), 0);
  assert.equal(await frame.locator('.quiet-activity').textContent(), 'Desktop', 'Quiet progress shows the scene beside the thinking indicator');
  await frame.locator('.thinking-bubble').screenshot({path:'test-results/thinking-bubble.png'});
  const waitingLayout = () => waitingButterfly.evaluate(img => {
    const icon = img.getBoundingClientRect();
    const scene = img.closest('.quiet-activity').querySelector('.quiet-activity-scene').getBoundingClientRect();
    return icon.width === 26 && icon.height === 26 && icon.right <= scene.left &&
      Math.abs((icon.top + icon.bottom) - (scene.top + scene.bottom)) <= 2;
  });
  assert.ok(await waitingLayout(), 'The compact butterfly is centered beside the scene name');
  await post({type:'beings:appearance',theme:'dark'});
  await child().waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  assert.ok(await waitingLayout(), 'Dark mode keeps the same butterfly size and position');
  await frame.locator('.thinking-bubble').screenshot({path:'test-results/thinking-bubble-dark.png'});
  await page.emulateMedia({reducedMotion:'reduce'});
  await child().waitForFunction(() => {
    const img = document.querySelector('.thinking-bubble img');
    return img?.complete && img.naturalWidth === 42 && img.currentSrc === img.src;
  });
  await page.emulateMedia({reducedMotion:'no-preference'});
  await post({type:'beings:appearance',theme:'light'});

  await post({type:'beings:reasoning-display',show:true});
  const thinkingSummary = frame.locator('.run-activity.running > summary');
  assert.equal(await thinkingSummary.locator('.message-scene').textContent(), 'Desktop');
  assert.equal(await chevronGap(thinkingSummary), 8, 'The chevron follows the live timer');
  const thinkingIcon = thinkingSummary.locator('.run-icon img');
  assert.ok(await thinkingIcon.evaluate(async img => {
    await img.decode();
    return img.currentSrc !== img.src && getComputedStyle(img.closest('.run-icon'), '::before').content === 'none';
  }));
  const restingBackground = await thinkingSummary.evaluate(el => getComputedStyle(el).backgroundColor);
  await thinkingIcon.hover();
  assert.notEqual(await thinkingSummary.evaluate(el => getComputedStyle(el).backgroundColor), restingBackground);
  assert.equal(await thinkingIcon.evaluate(el => {
    const icon = el.getBoundingClientRect();
    const summary = el.closest('summary').getBoundingClientRect();
    return icon.left > summary.left && icon.right < summary.right &&
      Math.abs((icon.top + icon.bottom) - (summary.top + summary.bottom)) <= 2;
  }), true, 'The butterfly is centered inside the summary hover target');

  // Release the first token only after inspecting the waiting state. Sending it
  // with `thinking` made the screenshot race an intentionally removed indicator.
  event(heldResponse, 'content_block_delta', {delta:{text:'正在核对本轮请求。'}});
  await frame.getByText('正在核对本轮请求。',{exact:true}).waitFor();
  await frame.locator('.thinking-bubble').waitFor({state:'detached'});
  event(heldResponse, 'tool_use', {id:'after-commentary',name:'read_file',input:{path:'/tmp/current-turn.txt'}});
  await frame.locator('.run-activity[data-status="working"]').waitFor();
  const activityBeforeCommentary = () => frame.locator('#messages').evaluate(el => {
    const commentary = [...el.querySelectorAll('.message.being')].find(message=>message.textContent.includes('正在核对本轮请求。'));
    const activity = el.querySelector('.quiet-activity, .run-activity[data-status="working"]');
    return !!commentary && !!activity && !!(activity.compareDocumentPosition(commentary) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  assert.equal(await activityBeforeCommentary(),true,'the live tool stays above the first commentary');
  await post({type:'beings:reasoning-display',show:false});
  await frame.locator('.quiet-activity[data-status="working"]').waitFor();
  assert.equal(await activityBeforeCommentary(),true,'quiet progress uses the same position');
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
  // Attachments queue until the active reply finishes. Text can still interrupt it.
  await frame.locator('#file-input').setInputFiles({ name: 'splice.txt', mimeType: 'text/plain', buffer: Buffer.from('splice attachment') });
  await frame.locator('#pending-files.active').waitFor();
  await child().waitForFunction(() => !document.querySelector('#send-btn').disabled);
  assert.equal(await frame.locator('#send-btn').isEnabled(), true, 'Attachments can be sent without text after reading completes');
  const beforeQueue = requests.length;
  await pasteDraft('send later'); await frame.locator('#send-btn').click();
  const queued = frame.locator('.composer-queue-item').filter({hasText:'send later'});
  await queued.waitFor();
  assert.equal(requests.length, beforeQueue);
  await pasteDraft('additional input'); await input.press('Enter');
  await waitUntil(() => requests.at(-1)?.message === 'additional input', 'The interrupting message reaches the server');
  assert.equal(requests.at(-1).attachments, undefined);
  await queued.hover();
  await queued.getByRole('button', {name:/取消排队/}).click();
  await queued.waitFor({state:'detached'});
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
  // Capture the first committed Work draft, before the bridge's next-frame focus.
  await input.evaluate(el => {
    const observer = new MutationObserver(() => {
      if (!el.querySelector('[data-command="work"]')) return;
      const { doc, selection } = el.editor.state;
      window.workDraftCaretAtEnd = selection.eq(selection.constructor.atEnd(doc));
      observer.disconnect();
    });
    observer.observe(el, { childList: true, subtree: true });
  });
  await post({ type: 'beings:scene-draft', id: 'work-draft', sceneId: 'desktop-fixture',
    reference: false, text: '/work 帮我创建一个任务：', expiresAt: Date.now() + 10000 });
  await frame.locator('#input [data-command="work"]').waitFor();
  await frame.locator('#input').getByText('帮我创建一个任务：', { exact: false }).waitFor();
  assert.equal(await child().evaluate(() => window.workDraftCaretAtEnd), true, 'The new Work draft is ready for the first keystroke');
  await child().waitForFunction(() => document.activeElement?.id === 'input');
  await page.keyboard.insertText('生成一份可筛选的议程 HTML');
  await frame.locator('#input').getByText('帮我创建一个任务：生成一份可筛选的议程 HTML', { exact: false }).waitFor();
  assert.equal(requests.length, workRequestCount);
  // Let the Work draft's queued focus finish before selecting all for the next case.
  await child().evaluate(() => new Promise(requestAnimationFrame));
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
  await streamedMarkdown.getByRole('tab', { name: '源码', exact: true }).click();
  assert.equal(await streamedMarkdown.locator('code.lang-md').textContent(), markdownPrefix);
  const markdownSplit = markdownSource.indexOf('## 验收标准');
  event(markdownResponse, 'content_block_delta', { delta: { text: markdownSource.slice(markdownPrefix.length, markdownSplit) } });
  await child().waitForFunction(() => document.querySelector('code.lang-md')?.textContent.includes('console.log(message)'));
  assert.equal(await streamedMarkdown.getByRole('tab', { name: '源码', exact: true }).getAttribute('aria-selected'), 'true', 'Streaming updates preserve the selected mode');
  await post({ type: 'beings:history-scope', scope: 'current', revision: 'fixture' });
  await child().waitForFunction(() => !document.querySelector('.message-scene'));
  assert.equal(await streamedMarkdown.getByRole('tab', { name: '源码', exact: true }).getAttribute('aria-selected'), 'true', 'Returning to the current scene preserves the active stream and Markdown mode');
  await streamedMarkdown.getByRole('tab', { name: '预览', exact: true }).click();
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
  await finalLine.waitFor(); // Strict locator verifies a single visible match in the same render.
  await streamedMarkdown.screenshot({ path: 'test-results/chat-markdown-preview-dark-mobile.png' });
  await streamedMarkdown.getByRole('tab', { name: '源码', exact: true }).click();
  assert.equal(await streamedMarkdown.locator('code.lang-md').textContent(), markdownSource, 'Finishing the fence retains all source text');
  await streamedMarkdown.screenshot({ path: 'test-results/chat-markdown-source-dark-mobile.png' });
  await page.setViewportSize({ width: 420, height: 740 });
  await page.reload();
  await streamedMarkdown.locator('.markdown-preview h1').waitFor();
  await streamedMarkdown.getByRole('tab', { name: '源码', exact: true }).click();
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
  const failedTurn = frame.locator('.message.user').filter({hasText:'activity summary layout'});
  const failedRun = failedTurn.locator('xpath=../following-sibling::div[1]/div[@class="chat-run"]').locator('.run-activity[data-outcome="done"]');
  const activitySummary = failedRun.locator(':scope > summary');
  assert.match(await activitySummary.innerText(), /^用时 .+秒$/);

  await activitySummary.click();
  const thought = failedRun.locator('.run-entry:not([data-tool])');
  assert.equal(await thought.locator('.run-entry-chip').innerText(), '检查 React 状态与协议 … 完成');
  await thought.locator('summary').click();
  assert.equal(await thought.locator('.run-entry-detail p').innerText(), '检查 React 状态与协议 … 完成');
  assert.equal(await failedRun.locator('.run-metrics').innerText(), '3 次工具调用');
  assert.doesNotMatch(await failedRun.innerText(), /调用失败|次失败/);
  assert.equal(await failedRun.getByText('结果未确认').count(), 0);
  const toolEntries = failedRun.locator('.run-entry[data-tool]');
  assert.equal(await toolEntries.count(), 3);
  assert.equal(await toolEntries.nth(1).locator('small, .run-tool-mark').count(), 0);
  assert.equal(await toolEntries.last().locator('small, .run-tool-mark').count(), 0);
  for (const [theme, amber] of [['light', 'rgb(143, 97, 15)'], ['dark', 'rgb(233, 182, 107)']]) {
    await post({type:'beings:appearance',theme});
    await child().waitForFunction(value => document.documentElement.dataset.theme === value, theme);
    const colors = await toolEntries.locator('.run-entry-icon, .run-entry-title').evaluateAll(elements =>
      elements.map(element => getComputedStyle(element).color));
    assert.deepEqual(colors.map(color => color === amber), [false, false, true, true, false, false],
      `Only the flagged tool icon and name use amber in ${theme} mode`);
  }

  await post({type:'beings:reasoning-display',show:false});
  await failedRun.locator('.run-entry-title').getByText('read_file', {exact:true}).waitFor();
  const permissionHint = '无法读取文档。请向文档所有者申请查看权限，再发送链接。';
  await failedRun.locator('.run-tool-details pre').getByText(permissionHint, {exact:true}).waitFor();
  assert.equal(await failedRun.locator('.run-entry').count(), 1);
  assert.equal(await failedRun.locator('.run-tool-details h5').last().innerText(), '返回结果');
  await input.fill('follow up after failed tool');
  await frame.locator('#send-btn').click();
  await waitUntil(() => history.some(row => row.content === 'follow up after failed tool' && history.some(reply => reply.seq === row.seq + 1 && reply.role === 'being')), 'Follow-up reply is persisted');
  await frame.locator('.message.being').filter({hasText:'React 回复完成'}).last().waitFor();
  await failedRun.locator('.run-tool-details pre').getByText(permissionHint, {exact:true}).waitFor();

  await child().evaluate(() => {
    navigator.clipboard.writeText = async text => { window.copiedConversation = text; };
  });
  const selectedMessage = frame.locator('.message.user').filter({hasText:'activity summary layout'});
  // Jumping back to a turn pauses live-tail scrolling before we interact with its menu.
  await frame.getByRole('button', {name:/^跳转到提问 \d+：activity summary layout$/}).click();
  await selectedMessage.locator('.message-action-space').hover();
  await selectedMessage.getByRole('button', {name:'更多消息操作', exact:true}).click();
  await frame.getByRole('menuitem', {name:'复制对话流 JSON', exact:true}).press('Enter');
  await child().waitForFunction(() => !!window.copiedConversation);
  const copied = await child().evaluate(() => window.copiedConversation);
  assert.ok(copied.includes('[rs1:test-fragment]'));
  const exported = JSON.parse(copied);
  assert.equal(exported.version, 1);
  assert.deepEqual(exported.timeline.filter(item => item.role === 'user').map(item => item.text), ['activity summary layout']);
  assert(exported.timeline.some(item => item.role === 'being' && item.text.includes('React 回复完成')));
  const trace = exported.timeline.find(item => item.kind === 'run').entries;
  assert.equal(trace.find(entry => entry.type === 'think').text, '检查 React 状态与协议 [rs1:test-fragment] 完成');
  assert(trace.some(entry => entry.error && entry.toolCallId === 'failed-tool' && entry.resultDetail === permissionHint));
  assert(trace.some(entry => entry.toolCallId === 'pending-tool' && !entry.done && !entry.error));

  await input.fill('保留主对话草稿');
  const goalDraft = '帮我把需求整理成一个目标，并拆成任务。';
  await post({ type: 'beings:scene-draft', id: 'work-goal-draft', revision: 'fixture', sceneId: 'desktop-fixture',
    text: '/work ' + goalDraft, reference: false, append: true, expiresAt: Date.now() + 2500 });
  await page.waitForFunction(() => window.received.some(item => item.type === 'beings:scene-draft-result' && item.id === 'work-goal-draft' && item.ok));
  assert.equal(await input.evaluate(el=>el.editor.getMarkdown()), '/work 保留主对话草稿\n\n' + goalDraft);
  assert(!requests.some(request => request.message?.includes(goalDraft)));

  // The plan is now outside the mounted rows. Return to its question.
  const websiteQuestion = frame.getByRole('button',{name:/跳转到提问 .*产品官网.*安排任务/});
  await websiteQuestion.click();
  // The desktop publishes verified models for this scene. Confirm through the card
  // and inspect the actual stream request, independently of the composer's draft.
  await post({
    type: 'beings:work-splits', revision: 'fixture', sceneId: 'desktop-fixture',
    progress: { records: [], targets: [], subagentModels: [
      { id: 'profile-review', name: '布局检查', models: [{ id: 'review-v2', name: '移动端审查' }] },
    ] },
  });
  await detailsMode.click();
  await sectionButton.click();
  await plan.getByRole('button', { name: /2. 检查布局/ }).click();
  const executor = stepForm.getByLabel('执行器', { exact: true });
  const stepModel = stepForm.getByLabel('Subagent 模型', { exact: true });
  assert.equal(await executor.inputValue(), 'internal');
  assert.equal(await stepModel.inputValue(), '');
  await stepModel.selectOption({ label: '移动端审查' });
  await executor.selectOption('codex');
  assert.equal(await stepModel.count(), 0);
  await executor.selectOption('internal');
  assert.equal(await stepModel.inputValue(), '', 'Switching executors clears the previous model');
  await stepModel.selectOption({ label: '移动端审查' });
  await stepForm.getByRole('button', { name: '保存', exact: true }).click();
  await briefMode.click();
  await plan.getByRole('list', { name: '初始任务预览' }).getByText(/review-v2/).waitFor();
  const beforePlan = requests.length;
  await plan.getByRole('button', { name: '创建并开工', exact: true }).click();
  await waitUntil(() => requests.length > beforePlan, 'Confirmed plan reaches /api/chat/stream');
  const confirmation = requests[beforePlan];
  assert.equal(confirmation.scene_id, 'desktop-fixture');
  assert.match(confirmation.message, /^\/work 我已确认.*搭建产品官网/);
  assert.match(confirmation.message, /2\. 检查布局｜内置 Subagent｜等待任务 1\n核对移动端布局\n[^\n]+modelSelection=/);
  assert.deepEqual(
    [...confirmation.message.matchAll(/modelSelection=(\{[^\n]+\})/g)].map(match => JSON.parse(match[1])),
    [{ provider: 'profile-review', model: 'review-v2' }],
  );
  assert.match(confirmation.message, /按这个方案开工/);
  await frame.locator('#send-btn.stop').waitFor({state:'hidden'});
  await websiteQuestion.click();
  await submittedPlan.getByRole('heading', { name: '搭建产品官网' }).waitFor();
  assert.equal(requests.length, beforePlan + 1);
  assert.equal(await input.evaluate(el => el.editor.getMarkdown()), '/work 保留主对话草稿\n\n' + goalDraft);

  // The standalone browser build exposes its own React settings controls.
  await page.goto(origin + '/chat.html');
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
