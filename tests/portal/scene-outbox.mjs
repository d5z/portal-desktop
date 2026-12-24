import assert from 'node:assert/strict';
import {waitForChatReady} from '../support/desktop.mjs';

// Use a fresh profile. Only the mid-review write and pre-upgrade rows below are injected.
export async function verifySceneOutbox({page,receivedChat,replies,stops,restart}) {
  const label='待检查的对话';
  const {target,main}=await page.evaluate(async label=>{
    const {settings:{endpoint},chatScene}=await window.beings.snapshot();
    const created=await window.beings.changeChatSession('create',label,endpoint);
    return {target:created.chatScene.scene_id,main:chatScene.scene_id};
  },label);
  const reload=async()=>{await page.reload();await waitForChatReady(page);};
  await reload();
  const type=async text=>{
    await page.locator('#chat-frame #input').click();
    await page.keyboard.insertText(text);
  };
  const review=async()=>{
    await page.getByRole('button',{name:'查看历史对话'}).click();
    const menu=page.getByRole('group',{name:'对话列表',exact:true});
    await menu.locator('[data-scene-id="'+target+'"]').hover();
    await menu.getByRole('button',{name:'删除对话：'+label,exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'删除对话？'});
    await dialog.getByText(target,{exact:true}).waitFor();
    return dialog;
  };
  const blocked=async()=>{
    const dialog=await review();
    await dialog.getByText(/此对话还有未处理的消息/).waitFor();
    assert.equal(await dialog.getByRole('button',{name:'移除 1 个对话'}).count(),0);
    await dialog.getByRole('button',{name:'取消'}).click();
  };
  const send=async text=>{
    await type(text);
    await page.getByRole('button',{name:'发送消息',exact:true}).click();
  };
  const checkRows=async (action='read')=>page.evaluate(async ({action,target,label})=>{
    const {deliveryScope:endpoint}=await window.beings.snapshot();
    const db=await new Promise((resolve,reject)=>{
      const open=indexedDB.open('portal-scene-outbox');
      open.onsuccess=()=>resolve(open.result);
      open.onerror=()=>reject(open.error);
    });
    const tx=db.transaction('sends','readwrite');
    const store=tx.objectStore('sends');
    const scene={sceneId:target,sceneLabel:label};
    const row={endpoint,scene,createdAt:Date.now(),files:[],id:'saved',phase:'queued',text:'旧版未发稿'};
    if(action==='add'||action==='legacy')store.put(row);
    if(action==='clear')store.delete(row.id);
    if(action==='legacy'){
      store.put({...row,id:'uncertain',phase:'sending',text:'旧版待核实稿'});
      store.put({...row,id:'unrelated',endpoint:crypto.randomUUID(),text:'另一主体的旧稿'});
    }
    const rows=store.getAll();
    await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
    db.close();
    return rows.result.map(x=>[x.text,x.phase]);
  },{action,target,label});
  const select=async id=>{
    await page.getByRole('button',{name:'查看历史对话'}).click();
    const menu=page.getByRole('group',{name:'对话列表',exact:true});
    await menu.locator('[data-scene-id="'+id+'"]').click();
    await page.waitForFunction(async id=>(await window.beings.snapshot()).chatScene.scene_id===id,id);
  };
  const pendingRow=text=>page.locator('.composer-queue-item').filter({hasText:text});
  const reviewDraft=async text=>{
    const row=pendingRow(text);
    await row.getByText('送达未确认',{exact:true}).waitFor();
    await row.getByRole('button',{name:/移除待发记录/}).and(page.locator(':enabled')).waitFor();
    assert.deepEqual(await checkRows(),[[text,'sending']]);
  };
  const removeDraft=async text=>{
    const row=pendingRow(text);
    await row.getByRole('button',{name:/移除待发记录/}).click();
    await row.waitFor({state:'hidden'});
    assert.deepEqual(await checkRows(),[]);
  };
  const verifyPrompt=async()=>{
    await page.getByText(/发送结果待确认.*原对话核对历史.*不会自动重发/).first().waitFor();
    assert(!(await page.locator('#chat-frame').innerText()).includes('已读到 SSE 响应末尾'));
  };
  if(stops){
    const progress='只有进展未收到流标识';
    replies.push((res,{scene_id})=>{
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      res.end('event: reasoning\ndata: '+JSON.stringify({scene_id,text:'正在核对'})+'\n\n');
    });
    await send(progress);
    await page.getByText(/发送结果待确认.*原对话核对历史.*不会自动重发/).first().waitFor();
    await reviewDraft(progress);
    await blocked();
    await select(main);
    await select(target);
    await reviewDraft(progress);
    page=await restart();
    await waitForChatReady(page);
    await select(target);
    await reviewDraft(progress);
    assert.deepEqual(stops,[]);
    assert.equal(receivedChat.length,1);
    assert.equal(receivedChat[0].scene_id,target);
    await removeDraft(progress);
    console.log('PASS progress without stream ID offers immediate local review, blocks removal, survives restart, no replay or stop');

    const stream_id=crypto.randomUUID();
    const task='停止本次处理';
    replies.push((res,{scene_id})=>{
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      res.write('event: meta\ndata: '+JSON.stringify({stream_id,scene_id})+'\n\n');
      res.write('event: reasoning\ndata: '+JSON.stringify({scene_id,text:'进行中'})+'\n\n');
    });
    // The composer can stop waiting before the reader has a stream ID.
    // Wait for the history sync triggered by the live meta event.
    await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/api/history') && receivedChat.length===2),
      send(task),
    ]);
    await page.getByRole('button',{name:'停止处理',exact:true}).click();
    await page.locator('#chat-frame').getByText('已停止',{exact:true}).first().waitFor();
    assert.deepEqual(stops,[stream_id]);
    assert.deepEqual(await checkRows(),[]);
    assert.equal(await pendingRow(task).count(),0);
    assert.equal(receivedChat.length,2);
    assert.equal(receivedChat[1].scene_id,target);
    const dialog=await review();
    await dialog.getByRole('button',{name:'移除 1 个对话'}).click();
    await dialog.waitFor({state:'hidden'});
    page=await restart();
    await waitForChatReady(page);
    const {chatScene,chatSessions}=await page.evaluate(()=>window.beings.snapshot());
    assert.equal(chatScene.scene_id,main);
    assert(!chatSessions.some(s=>s.scene_id===target));
    assert.deepEqual(await checkRows(),[]);
    assert.equal(receivedChat.length,2);
    assert.deepEqual(stops,[stream_id]);
    console.log('PASS matching stop frees only that attempt, immediate scene removal confirmed, no orphan or replay after restart');
    return;
  }
  const first='请保留原文';
  replies.push('cut');
  await send(first);
  await verifyPrompt();
  assert.equal(receivedChat[0].scene_id,target);
  await blocked();
  await select(main);
  await pendingRow(first).waitFor({state:'hidden'});
  await select(target);
  await reviewDraft(first);
  assert.equal(receivedChat.length,1);
  await removeDraft(first);
  console.log('PASS disconnect before first event, removal blocked, review and local dismissal available on return without reload');

  for(const response of ['empty','no-content','heartbeat']){
    await reload();
    replies.push(response);
    const text='待核对 '+response;
    await send(text);
    await verifyPrompt();
    await reviewDraft(text);
    if(response!=='heartbeat')await removeDraft(text);
  }
  assert.equal(receivedChat.length,4);
  await reload();
  await reviewDraft('待核对 heartbeat');
  await blocked();
  await select(main);
  await page.locator('.composer-queue-item').waitFor({state:'hidden'});
  await send('主对话独立任务');
  await page.getByText('消息已接收',{exact:true}).first().waitFor();
  assert.equal(receivedChat.length,5);
  assert.equal(receivedChat[4].scene_id,main);
  assert(receivedChat[4].message.includes('主对话独立任务'));
  page=await restart();
  await waitForChatReady(page);
  await select(target);
  await reviewDraft('待核对 heartbeat');
  await removeDraft('待核对 heartbeat');
  assert.equal(receivedChat.length,5);
  console.log('PASS HTTP 204, empty 200 and heartbeat EOF, independent main send exactly once with original draft retained through restart');

  for (const complete of [false,true]) {
    await reload();
    const text=complete?'断流前已有明确回复':'断流时只有进展';
    const {promise:closed,resolve}=Promise.withResolvers();
    replies.push((res,{scene_id})=>{
      const stream_id=crypto.randomUUID();
      const emit=(event,data)=>res.write('event: '+event+'\ndata: '+JSON.stringify({scene_id,...data})+'\n\n');
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      emit('meta',{stream_id});
      if (complete) {
        emit('content_block_delta',{delta:{text:'本轮完整答复'}});
        emit('message_stop',{stream_id});
      } else emit('reasoning',{text:'正在思考'});
      setTimeout(()=>{res.destroy();resolve();},500);
    });
    await send(text);
    if (complete) {
      await page.getByText('本轮完整答复',{exact:true}).first().waitFor();
      await closed;
      assert.deepEqual(await checkRows(),[]);
      await reload();
      assert.deepEqual(await checkRows(),[]);
      assert.equal(await pendingRow(text).count(),0);
    } else {
      await verifyPrompt();
      await reviewDraft(text);
      await blocked();
      await select(main);
      await select(target);
      await reviewDraft(text);
      page=await restart();
      await waitForChatReady(page);
      await select(target);
      await reviewDraft(text);
      await removeDraft(text);
    }
    assert.equal(receivedChat.at(-1).scene_id,target);
  }
  assert.equal(receivedChat.length,7);
  console.log('PASS stream ID with progress only retains local review immediately and after restart, complete reply clears its record despite disconnection');

  await send('正在执行');
  await page.getByText('消息已接收',{exact:true}).first().waitFor();
  await type('尚未发送');
  await page.locator('#input').press('Control+Enter');
  const cancel=page.getByRole('button',{name:/取消排队.*尚未发送/});
  await cancel.and(page.locator(':enabled')).waitFor();
  await blocked();
  assert.deepEqual(await checkRows(),[['尚未发送','queued']]);
  await cancel.click();
  await cancel.waitFor({state:'hidden'});
  const dialog=await review();
  await checkRows('add');
  await dialog.getByRole('button',{name:'移除 1 个对话'}).click();
  await dialog.getByRole('alert').waitFor();
  assert.match(await dialog.innerText(),/未处理的消息/);
  assert.equal(await page.evaluate(async()=>(await window.beings.snapshot()).chatScene.scene_id),target);
  assert.deepEqual(await checkRows(),[['旧版未发稿','queued']]);
  await dialog.getByRole('button',{name:'取消'}).click();
  await checkRows('clear');
  await reload();
  const original='会话移除前的原消息';
  // The Desktop proxy returns 502 on disconnect. Lose both the initial reply and the automatic retry.
  replies.push(res=>res.destroy(),res=>res.destroy());
  await send(original);
  await reviewDraft(original);
  await page.getByRole('button',{name:'重试',exact:true}).click();
  const confirm=page.getByRole('button',{name:'确认重发',exact:true});
  await confirm.waitFor();
  await removeDraft(original);
  assert.equal(receivedChat.length,10);
  assert.equal(receivedChat[8].scene_id,target);
  assert.equal(receivedChat[9].scene_id,target);
  assert.equal(receivedChat[8].message,receivedChat[9].message);
  const fresh=await review();
  await fresh.getByRole('button',{name:'移除 1 个对话'}).click();
  await fresh.waitFor({state:'hidden'});
  assert.equal(await page.evaluate(async()=>(await window.beings.snapshot()).chatScene.scene_id),main);
  await page.getByText(/原对话已移除，未重发/).first().waitFor();
  assert.equal(await confirm.count(),0);
  assert.equal(await page.getByRole('button',{name:'重试',exact:true}).count(),0);
  assert((await page.locator('#chat-frame').innerText()).includes(original));
  assert.deepEqual(await checkRows(),[]);
  await reload();
  assert.deepEqual(await checkRows(),[]);
  assert.equal(receivedChat.length,10);
  console.log('PASS removal expires a warned retry without a new POST or local attempt');
  console.log('PASS queued text preserved, late entry invalidates removal, fresh decision removes only the clear scene');

  await checkRows('legacy');
  page=await restart();
  await waitForChatReady(page);
  const queue=page.locator('.composer-queue-item');
  await queue.filter({hasText:'旧版待核实稿'}).waitFor();
  assert.equal(await queue.count(),2);
  assert.equal(receivedChat.length,10);
  for(const text of ['旧版未发稿','旧版待核实稿']){
    const row=queue.filter({hasText:text});
    await row.locator('.composer-queue-preview-trigger').click();
    const preview=page.locator('.composer-queue-preview');
    await preview.getByText(new RegExp(target)).waitFor();
    assert((await preview.innerText()).includes(label));
    assert((await preview.innerText()).includes(text));
    await page.keyboard.press('Escape');
    await preview.waitFor({state:'hidden'});
  }
  await send('主对话新任务');
  await page.getByText('消息已接收',{exact:true}).first().waitFor();
  assert.equal(receivedChat.length,11);
  assert.equal(receivedChat[10].scene_id,main);
  assert(receivedChat[10].message.includes('主对话新任务'));
  assert(!JSON.stringify(receivedChat).includes('旧版'));
  await reload();
  await queue.filter({hasText:'旧版未发稿'}).waitFor();
  for(const text of ['旧版未发稿','旧版待核实稿']){
    const row=queue.filter({hasText:text});
    await row.getByRole('button',{name:/仅移除本机记录/}).click();
    await row.waitFor({state:'hidden'});
  }
  assert.deepEqual(await checkRows(),[['另一主体的旧稿','queued']]);
  assert.equal(receivedChat.length,11);
  console.log('PASS removed-scene rows survive restart and reload for local review, only new main chat sent, other subject untouched');
}
