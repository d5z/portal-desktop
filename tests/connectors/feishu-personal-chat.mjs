// Exercise the real renderer lifecycle with isolated Home and Feishu responses.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { sassPlugin } from 'esbuild-sass-plugin';
import { chromium } from 'playwright';

const { outputFiles } = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
  import {createRoot} from 'react-dom/client';
  import {useContext} from 'react';
  import {FeishuChatHost} from './desktop/renderer/connectors/components/feishu-chat-requests';
  import {FeishuPersonalSlot} from './desktop/renderer/shared/components/feishu-personal-slot';
  const root=createRoot(document.querySelector('main'));
  const state={binding:'c'.repeat(64),being_id:'fixture',state:'connected',connection_id:crypto.randomUUID(),app_id:'cli_dummy',account:'Dummy',enabled:['create_document'],pending:[],result:null};
  window.delay=true;
  window.runs=[];
  window.present=0;
  const client={
    verifyPortalBeing:async()=>true,connection:{endpoint:'fixture'},
    resources:{
      context:async()=>({endpoint:'fixture',account:'person',session:1}),
      request:async(_ctx,path,method,body)=>{
        if(path!='/v1/me/feishu-cli') throw Error('Unexpected route');
        const a=body?.action;
        if(!a&&window.failCheck) throw Object.assign(new Error(),{status:503});
        if(a?.present) window.present++;
        if(a?.claim) state.pending=[];
        if(a?.run) {
          window.runs.push(a.run.arguments.title);
          if(window.delay) await new Promise(r=>window.finish=r);
          if(window.disconnect)window.failCheck=true;
          return {...state,result:{document:{document_id:'Demo'+window.runs.length}}};
        }
        return {...state};
      }
    }
  };
  function Chat({scene,reference}){const Card=useContext(FeishuPersonalSlot);return <Card scene={scene} reference={reference}/>;}
  window.show=(scene,title)=>{
    let reference;
    if(title){
      const id=title==='revisit'?window.last:crypto.randomUUID();reference=id;window.last=id;
      state.enabled=title==='blocked'?[]:['create_document'];
      state.pending=title==='expired'?[]:[{stage:'being',request_id:id,connection_id:state.connection_id,arguments:{tool:'create_document',title},mode:'auto'}];
    }
    root.render(<FeishuChatHost client={client}><Chat scene={scene} reference={reference}/></FeishuChatHost>);
  };
  window.show('A','First');
 `,
  },
  bundle: true,
  outfile: 'fixture.js',
  plugins: [sassPlugin({ filter: /feishu-personal\.module\.scss$/, type: 'local-css' })],
  write: false,
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"development"' },
  loader: { '.scss': 'empty', '.svg': 'dataurl' },
});
const browser = await chromium.launch({
  channel: process.env.PORTAL_TEST_BROWSER_CHANNEL || 'chromium',
});
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(4200);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('https://fixture.test/', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<main></main>' }),
  );
  await page.goto('https://fixture.test/');
  await page.addStyleTag({ content: outputFiles.find((file) => file.path.endsWith('.css')).text });
  await page.addScriptTag({ content: outputFiles.find((file) => file.path.endsWith('.js')).text });
  const accept = page.getByRole('button', { name: /确认执行|Confirm and run/ });
  assert.equal(await accept.count(), 0);
  await page.waitForFunction(() => !!window.finish);
  await page.evaluate(() => window.show('B'));
  await page.locator('aside').waitFor({ state: 'detached' });
  await page.evaluate(() => {
    window.delay = false;
    window.finish();
  });
  assert.equal(await page.getByText(/Demo1/).count(), 0);
  await page.evaluate(() => window.show('A'));
  await page.getByText(/Demo1/).waitFor();
  // The composer grows when text wraps or a queued message appears.
  for (const [width, height, dock] of [
    [1024, 760, 60],
    [360, 480, 142],
  ]) {
    await page.setViewportSize({ width, height });
    await page.locator('main').evaluate((el, size) => {
      el.style.setProperty('--chat-composer-height', size + 'px');
      el.style.setProperty('--chat-composer-bottom', '16px');
    }, dock);
    const card = await page.locator('aside').boundingBox();
    assert.ok(card && card.y >= 0 && card.y + card.height <= height - dock - 16);
  }
  await page.evaluate(() => {
    window.disconnect = true;
    window.show('A', 'Second');
  });
  await page.waitForFunction(() => window.runs.length === 2);
  assert.equal(await page.getByText(/Demo1/).count(), 0);
  assert.equal(await accept.count(), 0);
  const retry = page.getByRole('button', { name: /重新检查连接|Check connection/ });
  await retry.waitFor();
  await page.evaluate(() => (window.failCheck = false));
  await retry.click();
  await page.getByText(/Demo2/).waitFor();
  assert.equal(await page.getByText(/Second/).count(), 1);
  assert.deepEqual(await page.evaluate(() => window.runs), ['First', 'Second']);
  await page.evaluate(() => window.show('A', 'expired'));
  await page.getByText(/申请已失效|no longer available/).waitFor();
  assert.equal(await page.evaluate(() => window.present), 3);
  await page.evaluate(() => window.show('A', 'blocked'));
  await page.getByText(/这个操作已关闭|This action is disabled/).waitFor();
  await page.evaluate(() => window.show('B'));
  await page.locator('aside').waitFor({ state: 'detached' });
  await page.evaluate(() => window.show('A', 'revisit'));
  await page.waitForFunction(() => !document.querySelector('aside'));
  await page.evaluate(
    () =>
      new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
  assert.equal(await page.evaluate(() => window.present), 4);
  assert.deepEqual(await page.evaluate(() => window.runs), ['First', 'Second']);
  assert.deepEqual(errors, []);
  console.log(
    'Passed personal chat scene isolation, in-flight result, next card, offline recovery, single execution and expired receipt',
  );
} finally {
  await browser.close();
}
