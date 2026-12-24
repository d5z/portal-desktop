import { standaloneChat } from '../support/standalone-chat.mjs';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdtemp, mkdir, writeFile, readFile, readdir, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {_electron as electron} from 'playwright';
const directory=await mkdtemp(path.join(os.tmpdir(),'town-attachments-'));
const loseReceipt=process.argv.includes('--lost-receipt');
let application;
validation: try {
  await standaloneChat(directory);
  await build({stdin:{loader:'ts',resolveDir:process.cwd(),contents:`
    import {app, protocol, BrowserWindow, session, net} from 'electron';
    import {createServer} from 'node:http';
    import {AttachmentDownloads} from './desktop/main/chat/downloads';
    import {deliveryScope} from './desktop/main/portal/service-record';
    import {ChatProxy} from './desktop/main/chat/proxy';
    import {registerLocalProtocol} from './tests/support/chat-protocol';
    app.setPath('userData',${JSON.stringify(path.join(directory,'profile'))});
    protocol.registerSchemesAsPrivileged([{scheme:'beings',privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true}}]);
    app.whenReady().then(async()=>{
      const connection={endpoint:'https://echo.beings.town/alice',being:'alice',token:'fixture',relaySecret:'fixture',link:''};
      const scene={scene_id:'room',scene_meta:{client:'test',scene_label:'附件测试'}};
      const id='msg_'+'a'.repeat(64), files=[], sends=[], history=[], downloads=[];
      let textStream, generationComplete=false;
      const liveEvents=[];
      const objectServer=createServer(async(req,res)=>{
        const f=files.find(file=>req.url==='/'+file.id);
        if(!f){res.writeHead(404);res.end();return;}
        if(req.headers.authorization || req.headers.cookie){res.writeHead(403);res.end();return;}
        if(req.method==='PUT'){const chunks=[];for await(const chunk of req)chunks.push(chunk);f.bytes=Buffer.concat(chunks);res.end();return;}
        res.setHeader('Content-Type',f.mime);res.setHeader('Content-Length',f.bytes.length);for(let offset=0;offset<f.bytes.length;offset+=65536){res.write(f.bytes.subarray(offset,offset+65536));await new Promise(r=>setTimeout(r,3));}res.end();
      });
      await new Promise(resolve=>objectServer.listen(0,'127.0.0.1',resolve));objectServer.unref();
      const objectOrigin='http://127.0.0.1:'+objectServer.address().port;
      let delivery='pending', created=false, done=false, failed=false;
      globalThis.fixture={delivery:()=>delivery,sends,history,files,downloads,prepared:()=>created,fail:()=>failed=true,finish:()=>{failed=false;done=true;},
        streaming:()=>!!textStream, completeImage:()=>{generationComplete=true;},
        event:(event,data)=>{liveEvents.push({seq:liveEvents.length+1,event,data});textStream.enqueue(new TextEncoder().encode('event: '+event+'\\ndata: '+JSON.stringify(data)+'\\n\\n'));},
        end:()=>{textStream.close();textStream=undefined;}};
      session.defaultSession.on('will-download', (_event, item) => { item.setSavePath(${JSON.stringify(directory)} + '/download-' + item.getFilename()); item.once('done', (_event, state) => downloads.push(state)); });
      const view=()=>({version:1,message_id:id,channel:'portal',scene_id:'room',created_at:Math.floor(Date.now()/1000),delivery_status:delivery,
        parts:[{type:'text',text:'请分析附件'},...files.map(f=>({type:'attachment',attachment_id:f.id,name:f.filename,mime:f.mime,size:f.size,parse_status:done?(f.id==='att_2'?'failed':'ready'):'parsing',job_id:'job_'+f.id,parse_result_id:done&&f.id!=='att_2'?'result_'+f.id:null,progress:{stage:done?'complete':'assembling',completed:1,total:1}}))]});
      const proxy=new ChatProxy(()=>connection,async(url,init={})=>{
        const u=new URL(url), p=u.pathname;
        if(p==='/api/being-service/v1/generations/gen_unavailable')
          return new Response('{"code":"generation_quota"}',{status:429,headers:{'Content-Type':'application/problem+json'}});
        if(p==='/api/being-service/v1/generations/gen_probe')return Response.json({id:'gen_probe',client_request_id:'probe',status:generationComplete?'succeeded':'running',stage:'provider_running',deadline:Date.now()+60000,poll_after_ms:1000,
          required_action:null,error_code:null,availability:generationComplete?'available':'pending',manifest:{version:1,kind:'image',outputs:[{
            id:'probe-output',attachment:{source:'being-service',attachment_id:'att_probe'},mime:'image/png',view_url:'https://beings.town/api/being-service/v1/assets/att_probe/view?token=fixture'}]}});
        if(u.hostname==='fixture.oss-cn-shanghai.aliyuncs.com'){
          // Exercise Electron's real network transport with the disk-backed Blob.
          return (init.body instanceof ReadableStream ? fetch(objectOrigin+p,init) : net.fetch(objectOrigin+p,init)).catch(error=>{require('node:fs').writeFileSync('/tmp/town-upload-error.log',error.message);throw error;});
        }
        if(p==='/api/attachments/uploads'){
          const metadata=JSON.parse(init.body), f={...metadata,id:'att_'+(files.length+1)};files.push(f);
          return Response.json({attachment:{attachment_id:f.id},upload:{url:'https://fixture.oss-cn-shanghai.aliyuncs.com/'+f.id,method:'PUT',headers:{'Content-Type':f.mime}}});
        }
        if(p.endsWith('/complete'))return Response.json({attachment_id:p.split('/')[3],status:'ready'});
        if(p.endsWith('/parse'))return Response.json({job_id:'job_'+p.split('/')[3],attachment_id:p.split('/')[3],status:'pending'});
        if(p.startsWith('/api/media-jobs/')){const job=p.split('/').at(-1),att=job.slice(4),failed=done&&att==='att_2';return Response.json({job_id:job,attachment_id:att,status:failed?'failed':done?'succeeded':'running',error_code:failed?'FIXTURE_PARSE_FAILED':undefined,result_id:done&&!failed?'result_'+att:null,progress:{stage:'assembling',completed:1,total:1}});}
        if(p.endsWith('/parsed')){const att=p.split('/')[3];return Response.json({attachment_id:att,parse_result_id:'result_'+att,complete:true,total_segments:1,segments:[{text:'合成测试解析内容',location:{page:1}}],next_cursor:null,artifacts:[]});}
        if(p.endsWith('/content')){const f=files.find(f=>f.id===p.split('/')[3]);return Response.json({filename:f.filename,mime:f.mime,size:f.size,checksum:f.sha256,download:{url:'https://fixture.oss-cn-shanghai.aliyuncs.com/'+f.id,method:'GET',headers:{}}});}
        if(p==='/api/attachment-messages'&&init.method!=='POST')return Response.json({messages:created&&delivery!=='accepted'?[view()]:[],next_cursor:null});
        if(p.startsWith('/api/attachment-messages')){
          created=true;
          if(init.method==='POST'){
            const b=JSON.parse(init.body);
            if(p==='/api/attachment-messages')globalThis.fixture.uploadOrder=b.attachment_ids.map(id=>files.find(f=>f.id===id).filename);
            if(b.delivery_status)delivery=b.delivery_status;
          }
          return Response.json(view());
        }
        if(p.endsWith('/api/history'))return Response.json({messages:history});
        if(p.endsWith('/api/stream/active'))return textStream ? Response.json({stream_id:'probe',scene_id:'room',origin:'human',finished:false,next_seq:liveEvents.length+1,events:liveEvents}) : new Response(null,{status:204});
        if(p.endsWith('/api/chat/stream')){
          const b=JSON.parse(init.body);sends.push(b);
          if(${loseReceipt}) return new Response(new ReadableStream({
            start(controller){setTimeout(()=>controller.error(new Error('lost before first event')),350);}
          }),{headers:{'Content-Type':'text/event-stream'}});
          history.push({seq:history.length+1,role:'user',content:b.message??b.content.find(part=>part.type==='text')?.text??'',scene_meta:b.scene_meta,scene_id:'room',at:new Date().toISOString()});
          if(history.at(-1).content==='仅回传图片说明'){
            delete history.at(-1).scene_meta;
            history.push({seq:history.length+1,role:'being',content:'已收到图片说明',scene_id:'room',at:new Date().toISOString()});
          }
          if(b.message!=='监听流式回复')return Response.json({}, {status:202});
          return new Response(new ReadableStream({start(controller){textStream=controller;globalThis.fixture.event('meta',{stream_id:'probe',scene_id:'room'});}}),{headers:{'Content-Type':'text/event-stream'}});
        }
        if(p.endsWith('/health'))return new Response('OK');
        return Response.json({name:'Alice',being_id:'alice',sbs_enabled:false});
      },scene);
      const localDownloads=new AttachmentDownloads(${JSON.stringify(path.join(directory,'profile'))},async()=>{downloads.push('choose');return ${JSON.stringify(directory)};},async file=>{downloads.push('open');return '';},file=>downloads.push('reveal'));
      registerLocalProtocol(${JSON.stringify(directory)}, proxy, { downloads: localDownloads });
      const window=new BrowserWindow({width:1100,height:1000,show:true,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
      window.webContents.on('will-navigate', event => event.preventDefault());
      window.webContents.on('will-frame-navigate', event => event.preventDefault());
      await window.loadURL('beings://chat/?scene_id=room&scene_label='+encodeURIComponent('附件测试')+'&history_scope='+encodeURIComponent(connection.endpoint)+'&delivery_scope='+encodeURIComponent(deliveryScope(connection)));
    });
  `},bundle:true,platform:'node',external:['electron'],outfile:path.join(directory,'main.cjs')});
  application=await electron.launch({args:[path.join(directory,'main.cjs')]});
  const page=await application.firstWindow(); page.setDefaultTimeout(15000);
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.locator('#input').waitFor();
  await page.waitForFunction(()=>performance.getEntriesByName('loom:ready').length>0);
  const diagnosticPath='/api/being-service/v1/generations/gen_unavailable';
  const networkResponse=page.waitForResponse(response=>response.url()==='beings://chat'+diagnosticPath);
  const diagnosis=await page.evaluate(async pathname=>{
    const response=await fetch(pathname,{headers:{'X-Portal-Being-Endpoint':new URLSearchParams(location.search).get('history_scope')}});
    return {status:response.status, type:response.headers.get('Content-Type'), body:await response.text()};
  },diagnosticPath);
  assert.equal((await networkResponse).status(),429);
  assert.deepEqual(diagnosis,{status:429,type:'application/problem+json',body:'{"code":"generation_quota"}'});
  // Select actual files, as the OS picker does. Transferring an 11 MiB base64
  // buffer through the automation protocol can time out on Intel CI runners.
  const sampleFile=path.join(directory,'sample.txt'), imageFile=path.join(directory,'pixel.png');
  const otherFile=path.join(directory,'failed.txt');
  await writeFile(otherFile,'unavailable');
  await writeFile(sampleFile,Buffer.alloc(11 * 1024 * 1024, 'x'));
  await writeFile(imageFile,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6b0sAAAAASUVORK5CYII=','base64'));
  await page.getByRole('button',{name:'添加附件和工具'}).click();
  const choosing=page.waitForEvent('filechooser');
  await page.getByRole('menuitem',{name:/上传附件/}).click();
  const selectedFiles=[imageFile,sampleFile,otherFile];
  await (await choosing).setFiles(selectedFiles);
  await page.locator('#input').fill('请分析附件');await page.locator('#send-btn').click();
  if(loseReceipt){
    await application.evaluate(async()=>{
      const fixture=globalThis.fixture;
      fixture.finish();
      const deadline=Date.now()+30000;
      while(fixture.delivery()!=='unknown'){
        if(Date.now()>deadline) throw new Error('Missing unknown attachment status: '+fixture.delivery());
        await new Promise(resolve=>setTimeout(resolve,40));
      }
    });
    const pendingRow=page.locator('.composer-queue-item').filter({hasText:'请分析附件'});
    await pendingRow.getByText('送达未确认',{exact:true}).waitFor();
    await pendingRow.getByRole('button',{name:/移除待发记录/}).and(page.locator(':enabled')).waitFor();
    await page.reload();
    await pendingRow.waitFor();
    const countRequests=()=>application.evaluate(()=>[globalThis.fixture.sends.length,globalThis.fixture.files.length]);
    assert.deepEqual(await countRequests(),[1,2]);
    await application.close();
    application=await electron.launch({args:[path.join(directory,'main.cjs')]});
    const restored=await application.firstWindow();
    await restored.waitForFunction(()=>performance.getEntriesByName('loom:ready').length>0);
    await restored.locator('.composer-queue-item').filter({hasText:'请分析附件'}).waitFor();
    const saved=await restored.evaluate(async()=>{
      const db=await new Promise(resolve=>{
        const request=indexedDB.open('portal-scene-outbox');
        request.onsuccess=()=>resolve(request.result);
      });
      const rows=await new Promise(resolve=>{
        const request=db.transaction('sends').objectStore('sends').getAll();
        request.onsuccess=()=>resolve(request.result);
      });
      db.close();
      return Promise.all(rows.map(async row=>({
        text:row.text,scene:row.scene.sceneId,phase:row.phase,delivery:row.attachment.delivery,
        hashes:await Promise.all(row.files.map(async file=>Array.from(new Uint8Array(
          await crypto.subtle.digest('SHA-256',await file.blob.arrayBuffer())
        ))))
      })));
    });
    const {createHash}=await import('node:crypto');
    const hashes=await Promise.all(selectedFiles.map(async file=>Array.from(createHash('sha256').update(await readFile(file)).digest())));
    assert.deepEqual(saved,[{text:'请分析附件',scene:'room',phase:'sending',delivery:'unknown',hashes}]);
    assert.deepEqual(await countRequests(),[0,0]);
    console.log('PASS lost attachment receipt keeps text, scene and all selected files byte-for-byte after reload and restart with no replay');
    break validation;
  }
  const pending = page.getByRole('list',{name:/待发送消息/});
  const pendingRow = pending.getByRole('listitem',{name:/请分析附件/});
  const progress = pendingRow.getByRole('status');
  await progress.filter({hasText:/上传中|上传 \d+%|确认中/}).waitFor();
  assert.equal(await pendingRow.locator('.composer-queue-drag-handle').count(),0);
  assert.deepEqual(await pendingRow.locator('.composer-queue-row-actions button').evaluateAll(buttons =>
    buttons.map(button=>button.getAttribute('aria-label'))),['取消排队：请分析附件']);
  assert.equal(await page.locator('.message.user').count(),0,'Pending attachments belong to the queue');
  await pending.getByRole('button',{name:/预览第 1 条待发消息/}).click();
  const preview = page.getByRole('dialog',{name:'待发消息预览'});
  await preview.getByRole('list',{name:'待发附件'}).getByText('sample.txt',{exact:true}).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await application.evaluate(()=>globalThis.fixture.sends.length),0);
  await application.evaluate(async () => {
    const deadline = Date.now() + 15000;
    while (!globalThis.fixture.prepared()) {
      if (Date.now() >= deadline) throw new Error('Attachment upload did not reach parsing');
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  });
  await progress.filter({hasText:/^解析 1\/1$/}).waitFor();
  await page.reload();
  await pending.getByRole('button',{name:/预览第 1 条待发消息/}).waitFor();
  assert.equal(await page.locator('.message.user').count(),0);
  assert.equal(await application.evaluate(()=>globalThis.fixture.files.length),2,'restart reuses uploaded files');
  assert.equal(await application.evaluate(()=>globalThis.fixture.sends.length),0);
  await application.evaluate(()=>globalThis.fixture.finish());
  await page.locator('.attachment-cancel').waitFor({state:'detached'});
  await page.locator('.attachment-file-main').first().waitFor();
  await pending.waitFor({state:'hidden'});
  const sentFile = page.getByRole('region',{name:'sample.txt',exact:true});
  assert.equal(await sentFile.locator('.attachment-filename span').last().innerText(),'.txt');
  await application.evaluate(async () => {
    const deadline = Date.now() + 15000;
    while (!globalThis.fixture.sends.length) {
      if (Date.now() >= deadline) throw new Error('Parsed attachment message was not delivered');
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  });
  assert.equal(await application.evaluate(()=>globalThis.fixture.sends.length),1);
  const sent=await application.evaluate(()=>globalThis.fixture.sends[0]);
  assert.equal(sent.attachments,undefined);
  const imagePart={type:'image',media_type:'image/png',data:(await readFile(imageFile)).toString('base64')};
  assert.equal(sent.message,undefined);
  assert.deepEqual(sent.content,[{type:'text',text:'请分析附件'},imagePart]);
  assert.deepEqual(await application.evaluate(()=>globalThis.fixture.uploadOrder),['sample.txt','failed.txt']);
  assert.match(sent.scene_meta.guide,/sample\.txt"（第 1 个附件）/);
  assert.match(sent.scene_meta.guide,/合成测试解析内容/);
  assert.match(sent.scene_meta.guide,/"2":null/);
  assert.doesNotMatch(sent.scene_meta.guide,/pixel.png|FIXTURE_PARSE_FAILED/);
  await page.reload();
  await page.locator('.attachment-cancel').waitFor({state:'detached'});
  await page.locator('.attachment-file-main').first().waitFor();
  assert.equal(await page.locator('.message.user').count(),1);
  await page.locator('.attachment-card-host').nth(1).scrollIntoViewIfNeeded();
  await page.getByRole('button',{name:'预览 pixel.png',exact:true}).waitFor();
  const names=await page.locator('.attachment-card-host > section').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('aria-label')));
  assert.deepEqual(names,['sample.txt','failed.txt'],'Only documents use gateway cards');
  await page.waitForFunction(()=>document.querySelector('.attachment-image-upload img')?.naturalWidth > 0);
  const fileCard = page.getByRole('region', { name: 'sample.txt' });
  const fileMenuTrigger = fileCard.getByRole('button', { name: 'sample.txt 文件操作' });
  const fileMenu = page.getByRole('menu', { name: 'sample.txt 文件操作' });
  await fileCard.locator('.attachment-file-main').hover();
  await fileMenuTrigger.click();
  await fileMenu.getByRole('menuitem', { name: '查看解析内容', exact: true }).waitFor();
  assert.deepEqual(await fileMenu.getByRole('menuitem').allTextContents(), ['查看解析内容']);
  await fileMenu.getByRole('menuitem',{name:'查看解析内容',exact:true}).click();
  const parsed = page.getByRole('dialog', {name:'解析内容',exact:true});
  await parsed.getByText('合成测试解析内容',{exact:true}).waitFor();
  await fileMenu.waitFor({state:'hidden'});
  await page.keyboard.press('Escape');
  await parsed.waitFor({state:'detached'});
  await fileMenuTrigger.and(page.locator(':focus')).waitFor();
  await page.getByRole('button',{name:'下载 sample.txt',exact:true}).click();
  await page.getByRole('progressbar',{name:'sample.txt 下载进度'}).waitFor();
  await page.getByRole('button',{name:'预览 sample.txt',exact:true}).waitFor();
  assert.deepEqual(await application.evaluate(()=>globalThis.fixture.downloads),['choose']);
  const filename=(await readdir(directory)).find(name=>/^sample-.*\.txt$/.test(name));
  const downloadedBytes = await readFile(path.join(directory,filename));
  assert.equal(downloadedBytes.length,11 * 1024 * 1024);
  assert.ok(downloadedBytes.equals(Buffer.alloc(downloadedBytes.length,'x')));
  await fileCard.locator('.attachment-file-main').hover();
  await fileMenuTrigger.click();
  const openFile = fileMenu.getByRole('menuitem',{name:'用系统应用打开',exact:true});
  await openFile.click();
  await openFile.and(page.locator(':enabled')).focus();
  const reveal = fileMenu.getByRole('menuitem',{name:'打开所在位置',exact:true});
  await page.keyboard.press('ArrowDown');
  await reveal.and(page.locator(':focus')).waitFor();
  await page.keyboard.press('Enter');
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press('Escape');
  await fileMenu.waitFor({state:'hidden'});
  await fileMenuTrigger.and(page.locator(':focus')).waitFor();
  await page.getByRole('button',{name:'预览 pixel.png',exact:true}).click();
  const imageDialog=page.getByRole('dialog',{name:'图片预览：pixel.png'});
  await imageDialog.getByRole('button',{name:'下载原图',exact:true}).click();
  await application.evaluate(async()=>{
    const deadline=Date.now()+5000;
    while(!globalThis.fixture.downloads.includes('completed')&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,25));
  });
  assert.deepEqual(await readFile(path.join(directory,'download-pixel.png')),await readFile(imageFile));
  await page.keyboard.press('Escape');
  await imageDialog.waitFor({state:'hidden'});
  await writeFile(path.join(directory,filename),'modified');
  await fileCard.locator('.attachment-file-main').hover();
  await fileMenuTrigger.click();
  await fileMenu.getByRole('menuitem',{name:'用系统应用打开',exact:true}).click();
  await page.getByRole('button',{name:'下载 sample.txt',exact:true}).waitFor();
  await application.evaluate(()=>globalThis.fixture.history.push({seq:2,role:'being',content:'附件已收到。',scene_id:'room',at:new Date().toISOString()}));
  await page.reload();
  await page.getByText('附件已收到。',{exact:true}).waitFor();
  const imageURL='https://images.example.test/chat-scroll.svg';
  const generatedURL='https://beings.town/api/being-service/v1/assets/att_probe/view?token=fixture';
  for(const [url,width,height] of [[imageURL,480,320],[generatedURL,420,720]]){
    await page.route(url,route=>route.fulfill({contentType:'image/svg+xml',body:`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="#789"/></svg>`}));
  }
  await page.locator('#input').fill('监听流式回复');
  await page.locator('#send-btn').click();
  await application.evaluate(async()=>{
    const deadline=Date.now()+5000;
    while(!globalThis.fixture.streaming()&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,20));
    if(!globalThis.fixture.streaming())throw new Error('desktop did not open the test stream');
  });
  await page.locator('#send-btn.stop').waitFor();
  const event=(type,data)=>application.evaluate((_electron,{type,data})=>globalThis.fixture.event(type,data),{type,data});
  const delta=text=>event('content_block_delta',{delta:{text}});
  const streamedReply=`开始同步。\n\n![已加载图片](${imageURL})` + Array.from({length:42},(_,i)=>`\n\n阅读段落 ${i}。`).join('');
  await delta(streamedReply);
  await page.getByText('阅读段落 41。',{exact:true}).waitFor();
  const chatScroll=page.locator('#messages');
  const photo=page.getByRole('img',{name:'已加载图片',exact:true});
  const currentParagraph=page.getByText('阅读段落 2。',{exact:true});
  await currentParagraph.evaluate(node=>node.scrollIntoView({block:'start',behavior:'instant'}));
  const latest=page.locator('#chat-jump-latest');
  await latest.waitFor({state:'visible'});
  await page.waitForFunction(()=>document.querySelector('#messages img[alt="已加载图片"]')?.naturalWidth>0);
  const baseline=await currentParagraph.evaluate(async node=>{
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const scroll=document.querySelector('#messages');
    const img=scroll.querySelector('img[alt="已加载图片"]');
    const records={removed:0,srcChanges:0};
    const observer=new MutationObserver(mutations=>{for(const mutation of mutations){
      if(mutation.target===img&&mutation.type==='attributes')records.srcChanges++;
      for(const node of mutation.removedNodes)if(node===img||node.contains(img))records.removed++;
    }});
    observer.observe(scroll,{subtree:true,childList:true,attributes:true,attributeFilter:['src']});
    window.chatSyncProbe={records,stop:()=>observer.disconnect()};
    return {offset:node.getBoundingClientRect().top-scroll.getBoundingClientRect().top,top:scroll.scrollTop};
  });
  const photoBefore=await photo.elementHandle();
  const readOffset=()=>currentParagraph.evaluate(async node=>{
    // Sample after the scroll hook's animation frame, as for the baseline and final layout.
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    return node.getBoundingClientRect().top-document.querySelector('#messages').getBoundingClientRect().top;
  });
  await delta('\n\n流式文本增量。');
  await page.getByText('流式文本增量。',{exact:true}).waitFor();
  assert.ok(Math.abs(await readOffset()-baseline.offset)<2,'streaming text preserves the reading paragraph');
  await event('tool_use',{id:'probe-read',name:'read_file',input:{path:'fixture.txt'}});
  await chatScroll.locator('.quiet-activity[data-status="working"]').waitFor({state:'attached'});
  await event('tool_result',{toolCallId:'probe-read',content:'读取完成'});
  await chatScroll.locator('.quiet-activity[data-status="thinking"]').waitFor({state:'attached'});
  assert.ok(Math.abs(await readOffset()-baseline.offset)<2,'tool results preserve the reading paragraph');
  const receipt=JSON.stringify({type:'being.image-generation',version:1,being_id:'actual_being_id',jobs:[{index:1,title:'生成状态测试',submission:'accepted',generation_id:'gen_probe',client_request_id:'probe',error_code:null}]});
  await delta(receipt);
  await page.getByText('正在确认图片任务…',{exact:true}).waitFor({state:'attached'});
  await application.evaluate((_electron,{streamedReply,receipt})=>{
    globalThis.fixture.history.push({seq:4,role:'being',content:streamedReply+'\n\n流式文本增量。\n\n'+receipt,scene_id:'room',at:new Date().toISOString()});
    globalThis.fixture.event('meta',{persisted:{kind:'self',seq:4,from:'final',stream_id:'probe'}});
    globalThis.fixture.event('message_stop',{});globalThis.fixture.end();
  },{streamedReply,receipt});
  await page.getByText('正在确认图片任务…',{exact:true}).waitFor({state:'detached'});
  const after=await currentParagraph.evaluate(async node=>{
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const scroll=document.querySelector('#messages');
    const probe=window.chatSyncProbe;
    return {offset:node.getBoundingClientRect().top-scroll.getBoundingClientRect().top,top:scroll.scrollTop,...probe.records};
  });
  assert.equal(await photo.evaluate((node,before)=>node===before,photoBefore),true,JSON.stringify({baseline,after}));
  assert.equal(after.removed,0);
  assert.equal(after.srcChanges,0);
  assert.ok(Math.abs(after.offset-baseline.offset)<2,JSON.stringify({baseline,after}));
  await latest.click();
  await page.locator('.image-generation-placeholder[data-status="running"]').waitFor({state:'visible'});
  await application.evaluate(()=>globalThis.fixture.completeImage());
  await page.waitForFunction(()=>document.querySelector('.image-generation-photo[data-loaded="true"] img')?.naturalWidth>0);
  await page.waitForFunction(()=>{const scroll=document.querySelector('#messages');return scroll.scrollHeight-scroll.scrollTop-scroll.clientHeight<2;});
  assert.deepEqual(await page.evaluate(()=>{window.chatSyncProbe.stop();return window.chatSyncProbe.records;}),{removed:0,srcChanges:0});
  await page.locator('#messages').evaluate(el => {el.scrollTop = 0;});
  await mkdir('test-results/attachments',{recursive:true});
  await page.screenshot({path:'test-results/attachments/desktop-attachments.png',fullPage:true});
  await page.reload();
  await page.waitForFunction(()=>performance.getEntriesByName('loom:ready').length>0);
  const choosingImages=page.waitForEvent('filechooser');
  await page.getByRole('button',{name:'添加附件和工具'}).click();
  await page.getByRole('menuitem',{name:/上传附件/}).click();
  const directFile=path.join(directory,'direct.png');
  await writeFile(directFile,await readFile(imageFile));
  await (await choosingImages).setFiles([directFile]);
  // Fail only the preview write. Reload restores IndexedDB's original method.
  await page.evaluate(()=>{
    const put=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(value,...args){
      if(this.name==='meta' && value.key?.[0]==='images')
        throw new DOMException('Preview quota exceeded','QuotaExceededError');
      return put.call(this,value,...args);
    };
  });
  const request=page.waitForResponse(r=>r.url().endsWith('/api/chat/stream'));
  await page.locator('#send-btn').click();
  const body=(await request).request().postDataJSON();
  assert.deepEqual(body.content,[imagePart]);
  assert.equal(body.message,undefined);
  assert.equal(await application.evaluate(()=>globalThis.fixture.files.length),2);
  const direct=await application.evaluate(()=>globalThis.fixture.sends.at(-1));
  assert.deepEqual(direct.content,[imagePart]);
  assert.match(direct.scene_meta.client_ref,/^img_/);
  assert.doesNotMatch(direct.scene_meta.guide||'',/pixel.png|附件解析资料/);
  await pending.waitFor({state:'hidden'});
  await page.getByText('未能在本机保存图片预览。').waitFor();
  const sendCount=await application.evaluate(()=>globalThis.fixture.sends.length);
  await rm(directFile);
  await page.reload();
  await page.waitForFunction(()=>performance.getEntriesByName('loom:ready').length>0);
  await page.waitForFunction(()=>document.querySelector('img[alt="direct.png"]')?.naturalWidth>0);
  assert.deepEqual(await page.locator('img[alt="direct.png"]').evaluate(img => {
    const tile = img.closest('button');
    return [tile.offsetWidth, tile.offsetHeight, getComputedStyle(img).objectFit];
  }), [80, 80, 'cover']);
  assert.equal(await application.evaluate(()=>globalThis.fixture.sends.length),sendCount);
  const captionPicker=page.waitForEvent('filechooser');
  await page.getByRole('button',{name:'添加附件和工具'}).click();
  await page.getByRole('menuitem',{name:/上传附件/}).click();
  await (await captionPicker).setFiles([imageFile]);
  await page.locator('#input').fill('仅回传图片说明');
  await page.locator('#send-btn').click();
  const captionMessage=page.locator('.message.user').filter({hasText:'仅回传图片说明'});
  for(const reload of [false,true]){
    if(reload)await page.reload();
    await page.getByText('已收到图片说明',{exact:true}).waitFor();
    assert.equal(await captionMessage.count(),1,'Caption should stay with its local photo');
    await captionMessage.locator('img[alt="pixel.png"]').waitFor();
    assert.equal(await application.evaluate(()=>globalThis.fixture.sends.length),sendCount+1);
  }
  assert.deepEqual(errors,[]); console.log('PASS Electron attachment upload, recovery, image preview and live chat scroll/paint stability');
} finally {await application?.close();await rm(directory,{recursive:true,force:true});}
