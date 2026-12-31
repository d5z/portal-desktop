// Real desktop shell, isolated browser storage and synthetic services.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

const server = spawn(process.execPath, ['tests/app/workspace-layout.mjs'], {
  env: { ...process.env, PORTAL_LAYOUT_PREVIEW: '1', PORTAL_LAYOUT_PORT: '0' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let browser;
try {
  const origin = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Preview startup timed out')), 20000);
    let output = '';
    server.stdout.on('data', (chunk) => {
      output += chunk;
      const match = output.match(/Layout preview: (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) {
        clearTimeout(timeout);
        resolve(match[1]);
      }
    });
    server.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Preview exited: ${code}`));
    });
  });
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'no-preference',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(origin);

  await mkdir('output/playwright', {recursive:true});
  const toggle = page.getByRole('button', {name:'打开右侧栏',exact:true});
  const panel = page.locator('#being-info');
  const settle = () => page.waitForFunction(() => !document.querySelector('#being-info').hasAttribute('data-animating'));
  await toggle.click();
  await settle();
  await panel.locator('being-avatar svg').first().waitFor();
  const full = await panel.boundingBox();
  const identity = await page.locator('.being-profile').boundingBox();
  await page.getByRole('tab',{name:'电脑',exact:true}).click();
  assert.deepEqual(await page.locator('.being-profile').boundingBox(), identity);
  await page.getByRole('tab',{name:'详情',exact:true}).click();
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('#being-profile-panel')).opacity==='1');
  await page.screenshot({path:'output/playwright/motion-desktop.png'});
  // Run state changes within the same frame so interruption cannot be hidden by click auto-wait.
  const measurements = await page.evaluate(async () => {
    const app = window.fixtureApp;
    const rail = document.querySelector('#being-info');
    const delay = ms => new Promise(resolve => setTimeout(resolve,ms));
    const settled = () => new Promise(resolve => { function check() { if (!rail.hasAttribute("data-animating")) resolve(); else requestAnimationFrame(check); } requestAnimationFrame(check); });
    const animation = () => new Promise(resolve => {
      function check() { const a=rail.getAnimations()[0]; if(a) resolve(a); else requestAnimationFrame(check); }
      requestAnimationFrame(check);
    });
    app.toggleBeingInfo();
    const closingAnimation=await animation(); closingAnimation.pause(); closingAnimation.currentTime=70;
    const closing = parseFloat(getComputedStyle(rail).getPropertyValue('--drawer-size'));
    const inert = rail.inert;
    app.toggleBeingInfo();
    const reversedAnimation=await animation(); reversedAnimation.pause(); reversedAnimation.currentTime=0;
    const reversalStart = parseFloat(getComputedStyle(rail).getPropertyValue('--drawer-size'));
    reversedAnimation.currentTime=100;
    const reversed = parseFloat(getComputedStyle(rail).getPropertyValue('--drawer-size'));
    const debug=rail.getAnimations().map(a=>({time:a.currentTime,frames:a.effect.getKeyframes()}));
    reversedAnimation.finish(); await settled();
    app.toggleBeingInfo(); await settled(); await delay(50);
    const hidden = rail.hidden;
    const frames=[]; let last=performance.now();
    app.toggleBeingInfo();
    const start=performance.now();
    await new Promise(resolve => {
      function frame(now) { frames.push(now-last);last=now;if(now-start<380)requestAnimationFrame(frame);else resolve(); }
      requestAnimationFrame(frame);
    });
    return {closing,reversed,reversalStart,debug,inert,hidden,frames:frames.slice(1)};
  });
  assert.ok(measurements.closing>0 && measurements.closing<full.width);
  assert.ok(measurements.reversed>measurements.closing && measurements.reversed<=full.width);
  assert.ok(Math.abs(measurements.reversalStart-measurements.closing)<1, "Reversal starts at the current drawer width");
  assert.ok(Math.abs(parseFloat(measurements.debug[0].frames[0]['--drawer-size'])-measurements.closing)<1);
  assert.equal(measurements.inert,true);
  assert.equal(measurements.hidden,true);
  await settle();
  assert.equal((await panel.boundingBox()).width,full.width);
  assert.equal(await page.locator('#conversation-name').innerText(),'Willow');
  assert.ok((await page.locator('#conversation-name').boundingBox()).width>20, 'Being name is visibly displayed');
  assert.equal(await page.locator('[data-slot="being-pet"]').count(),0);
  assert.equal(await page.getByRole('button',{name:/编辑 .* 的宠物形象/}).count(),0);
  await page.getByRole('button',{name:'SBS 状态与显示设置'}).click();
  await page.getByRole('dialog',{name:'SBS 自主活动'}).waitFor();
  await page.getByRole('button',{name:'关闭 SBS 设置'}).click();
  await page.getByRole('dialog',{name:'SBS 自主活动'}).waitFor({state:'hidden'});
  await page.getByRole('button',{name:'关闭 Being 信息',exact:true}).click();
  await panel.waitFor({state:'hidden'});
  assert.equal(await toggle.evaluate(e=>e===document.activeElement),true);
  // Every docked surface uses one shared animation, including conditional roots.
  const chatBeforeCompanion=await page.locator('#chat-view').boundingBox();
  await page.evaluate(()=>window.fixtureApp.workspace.receive({type:'beings:scene-select',id:'fixture-together',role:'being',text:'把这段内容放进对话，一起讨论新的想法。'}));
  await page.getByRole('dialog',{name:'一起看',exact:true}).waitFor();
  assert.deepEqual(await page.locator('#chat-view').boundingBox(),chatBeforeCompanion,'Together popup does not resize chat');
  assert.equal(await page.locator('#companion-panel').evaluate(node=>node.parentElement.id),'chat-view');
  await page.screenshot({path:'output/playwright/motion-together-popup.png',animations:'disabled'});
  await page.getByRole('button',{name:'收起话题',exact:true}).click();
  await page.locator('#companion-panel').waitFor({state:'hidden'});
  // Pause on the frame that observes motion. A Playwright round trip can outlast the slide.
  const pauseDrawers = (selector, group = selector) => page.waitForFunction(({selector, group}) => {
    if (!document.querySelector(selector)?.getAnimations().length) return false;
    for (const node of document.querySelectorAll(group)) {
      for (const animation of node.getAnimations()) animation.pause();
    }
    return true;
  }, {selector, group});
  for (const [kind, selector] of [['browser','#browser-panel'], ['model','#subagent-model-panel'], ['plugin','.dsh-rightbar']]) {
    const change = open => page.evaluate(({kind,open}) => {
      const app=window.fixtureApp;
      if(kind==='browser') window.fixtureBrowserState({open,address:'',tabs:[]});
      if(kind==='model') { app.subagentSettingsOpen=open; app.changed(); }
      if(kind==='plugin') { const runtime=window.fixtureDsh; runtime.rightbar={open,track:true,fullscreen:false}; runtime.changed(); }
    }, {kind,open});
    for (const open of [true,false]) {
      await change(open);
      await pauseDrawers(selector);
      const motion=await page.locator(selector).evaluate(node => {
        const animations=node.getAnimations();
        const animation=animations[0]; animation.currentTime=85;
        const frames=animation.effect.getKeyframes();
        const result={count:animations.length,shared:node.hasAttribute('data-workspace-drawer'),width:parseFloat(getComputedStyle(node).getPropertyValue('--drawer-size')),surfaceWidth:node.getBoundingClientRect().width,from:parseFloat(frames[0]['--drawer-size']),to:parseFloat(frames[1]['--drawer-size'])};
        animation.finish(); return result;
      });
      assert.equal(motion.shared,true,`${kind} uses the shared drawer`);
      assert.equal(motion.count,1,`${kind} has no competing entrance animation`);
      assert.ok(Math.abs(motion.surfaceWidth-Math.max(motion.from,motion.to))<1,`${kind} keeps a full-width surface while sliding: ${JSON.stringify(motion)}`);
      assert.ok(motion.width>Math.min(motion.from,motion.to) && motion.width<Math.max(motion.from,motion.to),`${kind} ${open?'opens':'closes'} continuously: ${JSON.stringify(motion)}`);
      await page.waitForFunction(selector => !document.querySelector(selector)?.hasAttribute('data-animating'),selector);
    }
  }
  // A sibling can restart space allocation while this conditional drawer exits.
  // Retention must follow animation completion, not an independent timeout.
  await page.evaluate(()=>{const app=window.fixtureApp;app.subagentSettingsOpen=true;app.changed();});
  await page.waitForFunction(()=>!document.querySelector('#subagent-model-panel')?.dataset.animating);
  await page.evaluate(()=>{const app=window.fixtureApp;app.subagentSettingsOpen=false;app.changed();});
  await pauseDrawers('#subagent-model-panel');
  await page.locator('#subagent-model-panel').evaluate(node=>{node.getAnimations()[0].currentTime=85;});
  await page.evaluate(()=>window.fixtureBrowserState({open:true,address:'',tabs:[]}));
  await pauseDrawers('#browser-panel', '[data-workspace-drawer]');
  await page.waitForTimeout(420);
  assert.equal(await page.locator('#subagent-model-panel').count(),1,'Exit contents remain mounted until their actual animation finishes');
  await page.evaluate(()=>{for(const node of document.querySelectorAll('[data-workspace-drawer]'))for(const animation of node.getAnimations())animation.finish();});
  await page.locator('#subagent-model-panel').waitFor({state:'detached'});
  await page.evaluate(()=>window.fixtureBrowserState({open:false,address:'',tabs:[]}));
  await page.locator('#browser-panel').waitFor({state:'hidden'});
  // Feed pages keep their complete layout and slide from the right edge.
  for (const view of ['bonfire','mail','firesides']) {
    await page.evaluate(view=>window.fixtureApp.navigate(view),view);
    await pauseDrawers('#place-panel', '[data-workspace-drawer]');
    const samples=await page.evaluate(()=>{
      const animations=[...document.querySelectorAll('[data-workspace-drawer]')].flatMap(node=>node.getAnimations());
      const chat=document.querySelector('#chat-view'),place=document.querySelector('#place-panel');
      const samples=[0,85,170,300].map(time=>{
        for(const animation of animations) animation.currentTime=time;
        const rect=place.getBoundingClientRect(),content=place.querySelector('.plugin-place-layout').getBoundingClientRect();
        return {left:rect.left,width:rect.width,contentWidth:content.width,chat:chat.getBoundingClientRect().width,gap:parseFloat(getComputedStyle(place).marginLeft),total:chat.parentElement.clientWidth,right:chat.parentElement.getBoundingClientRect().right};
      });
      for(const animation of animations) animation.currentTime=85;
      return samples;
    });
    // Translated rectangles can differ by a fraction of a layout pixel in Chromium.
    assert.ok(samples.every(s => Math.abs(s.width - samples[0].width) < 0.001), `${view}: panel width stays fixed throughout the slide`);
    assert.ok(samples.every(s => Math.abs(s.contentWidth - samples[0].contentWidth) < 0.001), `${view}: contents do not stretch or reflow horizontally`);
    assert.ok(Math.abs(samples[0].left-samples[0].right)<1,`${view}: enters from the right edge`);
    assert.ok(samples.every((sample,index)=>!index || sample.left<samples[index-1].left),`${view}: slides right to left`);
    for(const sample of samples) assert.ok(Math.abs(sample.chat+sample.width+sample.gap-sample.total)<2,'Chat and drawer trade exactly the available space');
    await page.screenshot({path:`output/playwright/drawer-${view}-midpoint.png`});
    await page.evaluate(()=>{for(const node of document.querySelectorAll('[data-workspace-drawer]')) for(const animation of node.getAnimations()) animation.finish();});
    await page.waitForFunction(()=>!document.querySelector('#place-panel').hasAttribute('data-animating'));
    if(view!=='firesides') {
      const exit = await page.evaluate(async () => {
        const panel=document.querySelector('#place-panel');
        const before=panel.innerText;
        window.fixtureApp.closePlace();
        await new Promise(resolve=>requestAnimationFrame(resolve));
        return {before,after:panel.innerText,inert:panel.inert};
      });
      assert.equal(exit.after,exit.before,`${view}: outgoing content and heading survive until the drawer closes`);
      assert.equal(exit.inert,true);
      await page.waitForFunction(()=>!document.querySelector('#place-panel'));
    }
  }
  await page.waitForFunction(()=>!document.querySelector('#chat-view').hasAttribute('data-animating'));
  assert.equal(await page.locator('#chat-view').isVisible(),true,'Opening a right page preserves chat');
  assert.equal(await page.getByRole('button',{name:'收起并排对话',exact:true}).count(),0,'Only the right header controls chat collapse');
  const rightPage=await page.locator('#place-panel').elementHandle();
  await page.getByRole('button',{name:'收起对话',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('#chat-view').hidden);
  await page.getByRole('button',{name:'一起看',exact:true}).first().click();
  await page.getByRole('dialog',{name:'一起看',exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.fixtureApp.view),'firesides');
  assert.ok(await rightPage.evaluate(node=>node===document.querySelector('#place-panel')),'Together preserves the existing right page');
  await page.getByRole('button',{name:'收起话题',exact:true}).click();
  await page.getByRole('button',{name:'收起对话',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('#chat-view').hidden);
  await page.getByRole('button',{name:'回到对话',exact:true}).click();
  await page.waitForFunction(()=>!document.querySelector('#place-panel') && !document.querySelector('#chat-view').hasAttribute('data-animating'));
  assert.equal(await page.locator('#chat-view').isVisible(),true,'Closing the last right page restores chat');
  const topBlur = () =>
    page.locator('#chat-frame .chat-edge-blur').first().evaluate(edge => ({
      height: edge.getBoundingClientRect().height,
      filter: getComputedStyle(edge.firstElementChild).backdropFilter,
    }));
  // Chrome inherits Reduce Transparency from macOS independently of reduced motion.
  const media = await context.newCDPSession(page);
  const transparency = value => media.send('Emulation.setEmulatedMedia', {features: [
    {name:'prefers-reduced-transparency',value},
    {name:'prefers-contrast',value:'no-preference'},
    {name:'forced-colors',value:'none'},
  ]});
  await transparency('reduce');
  assert.deepEqual(await page.locator('#chat-frame .chat-edge-blur').evaluateAll(edges =>
    edges.map(edge => getComputedStyle(edge).display)), ['none', 'none']);
  await transparency('no-preference');
  const closedBlur = await topBlur();
  const firstMessageInset = await page.locator('#chat-frame #messages')
    .evaluate(node => parseFloat(getComputedStyle(node).paddingTop));
  assert.equal(closedBlur.height, firstMessageInset, 'Top blur stops before the first message at rest');
  await toggle.click();
  await pauseDrawers('#being-info');
  const stableLeft=await page.evaluate(()=>{
    const panel=document.querySelector('#being-info');
    for(const animation of panel.getAnimations()) animation.currentTime=85;
    const chat=document.querySelector('#chat-view'),frame=document.querySelector('#chat-frame');
    const result={offset:frame.getBoundingClientRect().left-chat.getBoundingClientRect().left,width:frame.getBoundingClientRect().width-chat.getBoundingClientRect().width,transform:getComputedStyle(chat).transform,opacity:getComputedStyle(chat).opacity};
    const [top, bottom] = Array.from(frame.querySelectorAll('.chat-edge-blur > :first-child'), layer => getComputedStyle(layer));
    result.radius = getComputedStyle(frame).borderTopLeftRadius;
    result.blurCorners = [top.borderTopLeftRadius, top.borderTopRightRadius, bottom.borderBottomLeftRadius, bottom.borderBottomRightRadius];
    result.filters = [top.backdropFilter, bottom.backdropFilter];
    for(const animation of panel.getAnimations()) animation.finish();
    return result;
  });
  assert.ok(Math.abs(stableLeft.offset)<1 && Math.abs(stableLeft.width)<1,'Chat has no blank strip or centering jump during drawer motion');
  assert.equal(stableLeft.transform,'none'); assert.equal(stableLeft.opacity,'1');
  assert.ok(parseFloat(stableLeft.radius) > 0);
  assert.deepEqual(stableLeft.blurCorners, Array(4).fill(stableLeft.radius), 'Edge blur follows the chat corners during drawer motion');
  for (const filter of stableLeft.filters) assert.match(filter, /blur\(/);
  await settle();
  assert.deepEqual(await topBlur(), closedBlur, 'Opening Being Home keeps the top blur stable');
  await page.getByRole('button',{name:'关闭 Being 信息',exact:true}).click();
  await panel.waitFor({state:'hidden'});
  assert.deepEqual(await topBlur(), closedBlur, 'Closing Being Home keeps the top blur stable');
  await media.detach();
  // Responsive panes keep the same layout axis when chat is collapsed or restored.
  await page.evaluate(()=>window.fixtureApp.navigate('firesides'));
  await page.waitForFunction(()=>!document.querySelector('#place-panel').dataset.animating);
  await page.setViewportSize({width:700,height:800});
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  for(const open of [false,true]) {
    const before=await page.locator('#place-panel').evaluate(node=>node.getBoundingClientRect().height);
    await page.evaluate(()=>window.fixtureApp.toggleChatSplit());
    await pauseDrawers('#place-panel', '#place-panel, #chat-view');
    const geometry=await page.evaluate(()=>{
      const panel=document.querySelector('#place-panel'),chat=document.querySelector('#chat-view');
      for(const node of [panel,chat]) for(const animation of node.getAnimations()) animation.currentTime=0;
      const result={axis:panel.dataset.drawerMotion,start:parseFloat(getComputedStyle(panel).getPropertyValue('--drawer-size')),chatStart:parseFloat(getComputedStyle(chat).getPropertyValue('--drawer-size'))};
      for(const node of [panel,chat]) for(const animation of node.getAnimations()) animation.finish();
      return result;
    });
    assert.equal(geometry.axis,'vertical','Narrow workspace retains its vertical axis even with only one pane');
    assert.ok(Math.abs(geometry.start-before)<1,'Responsive drawer starts at its measured height, not its previous width');
    if(open) assert.equal(geometry.chatStart,0,'Hidden chat starts from zero height');
    await page.waitForFunction(()=>!document.querySelector('#place-panel').dataset.animating && !document.querySelector('#chat-view').dataset.animating);
  }
  await page.setViewportSize({width:1440,height:900});
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const exit=await page.evaluate(async()=>{
    const panel=document.querySelector('#place-panel'),before=panel.innerText;
    window.fixtureApp.closePlace();
    await new Promise(resolve=>requestAnimationFrame(resolve));
    return {before,after:panel.innerText,axis:panel.dataset.drawerMotion};
  });
  assert.equal(exit.axis,'horizontal','Returning to desktop restores horizontal motion');
  assert.equal(exit.after,exit.before,'Firesides contents survive closing after responsive changes');
  // Window resize interrupts a running drawer and removes its temporary styles.
  await page.setViewportSize({width:1400,height:900});
  await page.waitForFunction(()=>!document.querySelector('#place-panel') && !document.querySelector('#chat-view').dataset.animating);
  assert.equal(await page.locator('[data-drawer-motion]').count(),0);
  await page.setViewportSize({width:700,height:800});
  await toggle.click(); await settle();
  await page.screenshot({path:'output/playwright/motion-narrow.png'});
  assert.ok((await panel.boundingBox()).x>=64);
  await page.getByRole('button',{name:'关闭 Being 信息',exact:true}).click();
  await panel.waitFor({state:'hidden'});
  await toggle.click(); await settle();
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.getByRole('button',{name:'关闭 Being 信息',exact:true}).click();
  await panel.waitFor({state:'hidden'});
  await toggle.click();
  assert.equal(await panel.getAttribute('data-animating'),null);
  await page.setViewportSize({width:1440,height:900});
  await page.evaluate(()=>document.documentElement.dataset.theme='dark');
  await page.locator('#chat-frame').evaluate(e=>e.dataset.theme='dark');
  await page.screenshot({path:'output/playwright/motion-dark.png'});
  // Closing a real drawer briefly measures the full-width transcript before animating.
  // A narrow split makes that measurement clamp scrollTop by several screens.
  const preview = await browser.newPage({viewport:{width:980,height:850}, reducedMotion:'no-preference'});
  preview.on('pageerror', error => errors.push(error.message));
  const paragraphs = Array.from({length:12}, (_, i) =>
    `说明段落 ${i}：${'这里是一段较长的文件说明，在预览面板展开与关闭时会重新换行。'.repeat(6)}`).join('\n\n');
  const messages = Array.from({length:20}, (_, i) => ({
    seq:i+1, role:i%2?'being':'user', scene_id:'desktop-fixture', at:new Date().toISOString(),
    content:i===15 ? `${paragraphs}\n\n[查看说明](https://example.test/report)\n\n[report.txt](/tmp/report.txt)` : i%2 ? paragraphs : `测试提问 ${i}`,
  }));
  messages.at(-1).content = `${paragraphs}\n\n[最新链接](https://example.test/latest)\n\n${'完整说明'.repeat(65)}`;
  await preview.route('**/api/history*', route => route.fulfill({json:{messages}}));
  await preview.addInitScript(() => {
    // The desktop fixture publishes app.api as window.beings during startup.
    document.addEventListener('DOMContentLoaded', () => Object.assign(window.beings, {
      checkLocalFiles:async paths => paths.map(() => true),
      previewLocalFile:async path => ({path,id:'fixture',name:'report.txt',extension:'txt',text:'文件正文'}),
      releaseLocalFilePreview:async () => {},
    }), {once:true});
    document.addEventListener('click', event => {
      if (!event.target.closest('a[href]')) return;
      event.preventDefault();
      window.fixtureBrowserState({open:true,address:'',tabs:[]});
    });
  });
  await preview.goto(origin);
  const chat = preview.locator('#chat-frame');
  const latest = chat.getByRole('link',{name:'最新链接'});
  const link = chat.getByRole('link',{name:'查看说明'});
  const file = chat.getByRole('button',{name:'预览文件：report.txt'});
  const settleChat = () => preview.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  for (const target of [latest, link, file]) {
    if (target === link) await chat.getByRole('button',{name:/跳转到提问 .*测试提问 14/}).click();
    await target.waitFor();
    if (target !== latest) await target.evaluate(node => {
      const list = node.closest('#messages');
      list.scrollTop += node.getBoundingClientRect().top - 560;
    });
    await settleChat();
    const before = (await target.boundingBox()).y;
    await target.click();
    const drawer = target === file ? '.client-file-viewer' : '#browser-panel';
    await preview.locator(drawer + '[data-open="true"]:not([data-animating])').waitFor();
    await settleChat();
    const opened = (await target.boundingBox()).y;
    if (target === latest) await latest.click();
    if (target !== file) await preview.evaluate(() => window.fixtureBrowserState({open:false,address:'',tabs:[]}));
    else await preview.getByRole('button',{name:'关闭文件预览'}).click();
    await preview.locator(drawer).waitFor({state:'hidden'});
    await settleChat();
    const closed = (await target.boundingBox()).y;
    assert.ok(Math.abs(closed-before)<3 && Math.abs(opened-before)<3,
      `${drawer} keeps the clicked target in place: ${before} -> ${opened} -> ${closed}`);
    if (target === latest) {
      await preview.setViewportSize({width:980,height:750});
      await settleChat();
      const gap = await chat.locator('#messages').evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
      assert.ok(gap <= 2, `Following resumes after opening another preview and closing the drawer: gap ${gap}`);
      await preview.setViewportSize({width:980,height:850});
    }
  }
  // Scrolling in chat replaces the clicked anchor, even while the file stays open.
  await file.click();
  await preview.locator('.client-file-viewer:not([data-animating])').waitFor();
  const paragraph = chat.locator('[data-history-seq="16"] p').filter({hasText:'说明段落 10：'});
  await paragraph.evaluate(node => node.scrollIntoView({block:'start',behavior:'instant'}));
  await settleChat();
  const moved = (await paragraph.boundingBox()).y;
  await preview.keyboard.press('Escape');
  await preview.locator('.client-file-viewer').waitFor({state:'hidden'});
  await settleChat();
  assert.ok(Math.abs((await paragraph.boundingBox()).y-moved)<3, 'Closing preserves the new reading position');
  await preview.close();
  assert.deepEqual(errors,[]);
  console.log('Motion: shared drawers, coordinated middle/right navigation, reversal, exit retention, focus, SBS, narrow clipping and reduced motion passed.');
  console.log(JSON.stringify(measurements));
} finally {
  await browser?.close();
  server.kill();
}
