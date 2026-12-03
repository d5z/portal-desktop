import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { recordUI02 } from './ui-02.mjs';
import { launchPlanHostDesktop, closePlanHostDesktop } from './plan-04-host.mjs';

const evidence = 'test-results/plan-05';
export async function verifyPlanDelivery({ root, workspace, endpoint, hostPid, sceneId, network, api, command, project, finish, report }) {
  const item = await api('work/items', { title: '产品调研报告', projectId: project.id });
  const reference = await api('work/items', { title: '引用报告的项目简报' });
  const ordinary = await api('work/items', { title: '周三取件' });
  const other = await api('work/items', { title: '第二件要取舍的工作' });
  const completion = await network.handle(new Request('beings://desktop/api/work/items/' + ordinary.id + '/management', {
    method: 'PATCH', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'complete' }),
  }));
  assert(completion.ok);
  assert.equal((await completion.json()).lifecycle, 'done');
  const resource = id => 'work/items/' + id + '/delivery';
  const apply = async (id, fields, requestId = randomUUID()) => {
    const review = await api(resource(id));
    return api(resource(id), { expectedRevision: review.revision, planVersion: 1, materials: [], requestId, ...fields });
  };
  const define = (id, name, data) => apply(id, { action: 'item', name, destination: '原任务', ...data });
  const first = await define(item.id, '调研正文');
  const bodyId = first.items[0].id;
  const required = await define(item.id, '数据与出处');
  const evidenceId = required.items.at(-1).id;
  const refDefinition = await define(reference.id, '使用的报告');
  await api('work/focus', { action: 'watch', taskId: item.id, enabled: true });

  const quote = '把产品调研报告的一步交你，修改这个目录的报告，再交回原处。';
  const questionQuote = '比较产品调研报告的两种发布方向，遇到确需我判断的问题，让我选择。';
  const resolve = network.resolveChatIntent;
  const amendment = '为产品调研报告更正使用范围，原方向只适用于旧样本。';
  network.resolveChatIntent = async (actual, scene, ref, signal) => {
    if (actual === endpoint && scene === sceneId) {
      if (ref === 'report') return { source: { sceneId, seq: 71 }, message: quote };
      if (ref === 'question') return { source: { sceneId, seq: 73 }, message: questionQuote };
      if (ref === 'amendment') return { source: { sceneId, seq: 75 }, message: amendment };
      if (ref === 'other') return { source: { sceneId, seq: 77 }, message: '请核对第二件要取舍的工作。' };
    }
    return resolve(actual, scene, ref, signal);
  };
  const launch = async (slot, name, effect = 'local') => {
    const step = await command('delegate', { sourceRef:'report', quote, taskId:item.id, scope:'step', method:'internal', effect, slot,
      outcome:'CASE:'+name+' 对原报告执行已批准的一步', boundary:effect === 'local' ? '只修改报告文件并原处交回' : '只做已有报告的检查' });
    assert.ok(step.attempt?.runId, JSON.stringify(step));
    return { step, native: await finish({ task_id: step.attempt.runId }), returned: await command('delegation-status', { id: step.id }) };
  };

  const firstRun = await launch(1, 'planDeliveryFirst');
  assert.equal(firstRun.native.status, 'done', JSON.stringify(firstRun.native));
  const localFile = await realpath(path.join(workspace, 'plan-delivery.md'));
  assert.equal(await readFile(localFile, 'utf8'), '第一版：原报告正文\n');
  const firstResult = firstRun.returned.delivery.resultId;
  const firstFields = { action:'publish', itemId:bodyId, kind:'file', resultId:firstResult, path:localFile };
  const key = randomUUID();
  const published = await apply(item.id, firstFields, key);
  const firstVersion = published.versions.at(-1);
  assert.equal(firstVersion.runId, firstRun.step.attempt.runId);
  assert.equal((await apply(item.id, firstFields, key)).versions.length, 1);
  assert.equal((await api('work/items/' + item.id)).lifecycle, 'open');
  assert(!published.versions.some(row => row.itemId === evidenceId));
  await assert.rejects(apply(item.id, { action:'publish', itemId:evidenceId, kind:'link', resultId:firstResult,
    url:'https://example.invalid/unrelated' }), /未出现在原回执/);
  let focus = await api('work/focus');
  assert.equal(focus.questions.length, 0);
  assert.equal(focus.changes[0].id, firstVersion.id);
  const firstCheck = (await apply(item.id, { action:'check', name:'正文校对', criterion:'正文与原报告一致', evidence:'比对原件',
    itemIds:[bodyId] })).checks[0];
  const verdict = (check, versions, verdict, data = {}) => apply(item.id, { action:'verdict', checkId:check.id, checkVersion:check.version,
    versions, verdict, evidence:'查看实际归档与原回执', ...data });
  const adopt = (taskId, itemId, versionId) => apply(taskId, { action:'adopt', itemId, versionId, purpose:'报告定稿使用', basis:'已核对需要使用的版本' });
  await assert.rejects(adopt(item.id, bodyId, firstVersion.id), /仍需核对/);
  await verdict(firstCheck, [firstVersion.id], 'pass');
  await adopt(item.id, bodyId, firstVersion.id);
  const referencing = await apply(reference.id, { action:'publish', itemId:refDefinition.items[0].id, kind:'reference', fromTaskId:item.id, fromVersionId:firstVersion.id });
  const pinned = referencing.versions[0];

  const waiting = await command('delegate', { sourceRef:'question', quote:questionQuote, taskId:item.id, scope:'step', method:'wait', effect:'draft', slot:1,
    outcome:'只核对发布方向', boundary:'不发送，仅从原问题获得决定' });
  const decision = await command('delegation-advance', { sourceRef:'question', quote:questionQuote, id:waiting.id, action:'decision',
    question:'采用哪个报告方向？', basis:'两种方向影响报告定稿', options:[{label:'稳妥',impact:'先用已核实数据'},{label:'探索',impact:'增加范围'}] });
  assert.deepEqual((await api('work/focus')).questions.map(row => row.id), [decision.decision.id]);
  const decisionInput = { action:'answer', questionId:decision.decision.id, version:decision.decision.version, answer:'稳妥' };
  const deferred = await api('work/delegations/' + waiting.id, { ...decisionInput, action:'defer', until:Date.now()+60_000 });
  assert.equal(deferred.decision.answers.length, 0);
  assert.equal((await api('work/focus')).questions[0].deferred, true);
  await api('work/delegations/' + waiting.id, { ...decisionInput, action:'restore-question' });

  const secondRun = await launch(2, 'planDeliveryNext');
  assert.equal(secondRun.native.status, 'done');
  assert.equal(await readFile(localFile, 'utf8'), '第二版：新版报告补充了结果\n');
  const candidate = await apply(item.id, { ...firstFields, resultId:secondRun.returned.delivery.resultId });
  const secondVersion = candidate.versions.at(-1);
  assert.equal(candidate.adoptions.at(-1).versionId, firstVersion.id);
  assert.equal((await api(resource(reference.id))).versions[0].id, pinned.id);

  const versionContent = (taskId, versionId, compare) => api(resource(taskId) + '?version=' + versionId + (compare ? '&compare=' + compare : ''));
  const { content: pinnedContent } = await versionContent(reference.id, pinned.id);
  assert.equal(await readFile(pinnedContent.file.path, 'utf8'), '第一版：原报告正文\n');
  assert.match((await versionContent(item.id, secondVersion.id, firstVersion.id)).diff.lines.join('\n'), /新版报告补充了结果/);
  assert.equal((await api(resource(item.id))).adoptions.at(-1).versionId, firstVersion.id);
  await rm(pinnedContent.file.path);
  await assert.rejects(versionContent(reference.id, pinned.id), /原归档无法读取/);
  await writeFile(pinnedContent.file.path, '第一版：原报告正文\n');
  assert.equal((await versionContent(reference.id, pinned.id)).content.file.path, pinnedContent.file.path);

  const startedCheck = await launch(3, 'planReviewUnavailable', 'draft');
  assert.equal(startedCheck.native.status, 'failed');
  await assert.rejects(verdict(firstCheck, [secondVersion.id], 'fail', { method:'tool', evidenceResultId:startedCheck.step.attempt.runId }), /只能记录未核实/);
  await verdict(firstCheck, [secondVersion.id], 'unverified', { method:'tool', evidenceResultId:startedCheck.step.attempt.runId, evidence:'实际检查请求 HTTP 401' });
  const sourceVersion = (await apply(item.id, { action:'publish', itemId:evidenceId, kind:'text', text:'来源：原始测试记录与用户反馈。' })).versions.at(-1);
  const sourceCheck = (await apply(item.id, { action:'check', name:'数据来源', criterion:'列明出处', evidence:'查原来源', itemIds:[evidenceId] })).checks.at(-1);
  await verdict(sourceCheck, [sourceVersion.id], 'pass');
  await adopt(item.id, evidenceId, sourceVersion.id);
  const duplicateContent = (await apply(item.id, { action:'publish', itemId:evidenceId, kind:'text', text:'来源：原始测试记录与用户反馈。' })).versions.at(-1);
  const sourcePass = (await api(resource(item.id))).verdicts.filter(row => row.checkId === sourceCheck.id).at(-1);
  const carried = await apply(item.id, { action:'carry', checkId:sourceCheck.id, checkVersion:sourceCheck.version, versions:[duplicateContent.id],
    from:sourcePass.id, evidence:'原件哈希相同，检查范围与口径保持一致。' });
  assert.equal(carried.verdicts.at(-1).carriedFrom, sourcePass.id);
  assert(!((await api('work/focus')).changes.some(row=>row.id===duplicateContent.id)));
  await assert.rejects(apply(item.id, { action:'carry', checkId:firstCheck.id, checkVersion:firstCheck.version, versions:[secondVersion.id],
    from:carried.verdicts.find(row=>row.checkId===firstCheck.id&&row.verdict==='pass').id, evidence:'误把修改过的文件沿用。' }), /不能证明/);
  const third = (await apply(item.id, { action:'check', name:'第三段范围', criterion:'列明不确定性', evidence:'查看第三段', itemIds:[bodyId] })).checks.at(-1);
  const beforeCheck = await api(resource(item.id));
  const rejected = await network.handle(new Request('beings://desktop/api/' + resource(item.id), {
    method:'POST', headers:{'X-Being-Endpoint':endpoint,'X-Work-Scene':sceneId,'Content-Type':'application/json'},
    body:JSON.stringify({ action:'verdict', checkId:third.id, checkVersion:third.version, versions:[secondVersion.id], verdict:'pass',
      expectedRevision:beforeCheck.revision, planVersion:1, materials:[], requestId:randomUUID(), evidence:'执行者尝试自行代签' }),
  }), undefined, { sceneId, seq:71 });
  assert.equal(rejected.status, 403);
  await verdict(third, [secondVersion.id], 'fail', { evidence:'第三段缺少不确定性说明，只退回本项。', location:'plan-delivery.md 第三段' });
  const quality = await launch(4, 'planQualityRead', 'draft');
  assert.equal(quality.native.status,'done');
  const [qualityDetail] = await network.readDetails(endpoint, [quality.step.attempt.runId]);
  const actualRead = qualityDetail.steps.find(row=>row.kind==='tool'&&row.name==='portal_file_read');
  assert.ok(actualRead?.callId, JSON.stringify(qualityDetail.steps));
  const authorized = await apply(item.id, { action:'check', name:'原件可读', criterion:'按定位读取新版报告', evidence:'真实文件读取输出',
    itemIds:[bodyId], required:false, assessor:'being', expectedTool:'portal_file_read', expectedOutput:'新版报告补充了结果' });
  const authorizedCheck = authorized.checks.at(-1);
  const verified = await command('verify-delivery-item', { sourceRef:'report',quote,item_id:item.id, checkId:authorizedCheck.id,
    checkVersion:authorizedCheck.version, versions:[secondVersion.id], requestId:randomUUID(), expectedRevision:authorized.revision,
    planVersion:1, materials:[], method:'tool', evidenceResultId:quality.step.attempt.runId, callId:actualRead.callId, verdict:'pass' });
  assert.equal(verified.verdicts.at(-1).actor,'being');
  assert.match(verified.verdicts.at(-1).evidence,/新版报告补充了结果/);
  const bundle = await api('work/items',{title:'成套交付验收'});
  const bundleFirst = (await define(bundle.id,'正本',{bundle:'一套材料'})).items.at(-1);
  const bundleSecond = (await define(bundle.id,'附件',{bundle:'一套材料'})).items.at(-1);
  const bundleV1=(await apply(bundle.id,{action:'publish',itemId:bundleFirst.id,kind:'text',text:'待附件的材料正本'})).versions.at(-1);
  await assert.rejects(adopt(bundle.id,bundleFirst.id,bundleV1.id),/成套成果未交齐/);
  const bundleV2=(await apply(bundle.id,{action:'publish',itemId:bundleSecond.id,kind:'text',text:'成套交付附件'})).versions.at(-1);
  const bundleCheck=(await apply(bundle.id,{action:'check',name:'内容一致',criterion:'须看齐正本和附件',evidence:'比对原件',itemIds:[bundleFirst.id,bundleSecond.id]})).checks.at(-1);
  await apply(bundle.id,{action:'verdict',checkId:bundleCheck.id,checkVersion:bundleCheck.version,versions:[bundleV1.id,bundleV2.id],verdict:'pass',evidence:'按范围核对实际内容'});
  const adoptionGroup=await apply(bundle.id,{action:'adopt-group',versionIds:[bundleV1.id,bundleV2.id],purpose:'成套归档使用',basis:'两件原材料一起确认'});
  assert.deepEqual(adoptionGroup.adoptions.map(row=>row.versionId),[bundleV1.id,bundleV2.id]);
  assert.equal((await api('work/items/'+bundle.id)).lifecycle,'open');
  assert.equal((await api('work/items/' + item.id)).lifecycle, 'open');
  assert.deepEqual((await api(resource(item.id))).adoptions.map(row=>row.versionId), [firstVersion.id,sourceVersion.id]);

  const app = await launchPlanHostDesktop({root,endpoint,hostPid,taskId:item.id,sceneId,evidence});
  const stopRecording = await recordUI02(app.page, process.env.DELIVERY_RECORD_DIR);
  let accepted;
  try {
    const delivery = app.page.getByRole('region', { name:'成果与审阅' });
    await delivery.getByRole('button',{name:'候选 v2',exact:true}).first().waitFor();
    const archiveRead=app.page.waitForResponse(response=>response.url().includes('delivery?version='+firstVersion.id));
    await delivery.getByRole('button', { name:'当前采用 v1',exact:true }).first().click();
    assert.equal((await (await archiveRead).json()).content.file.path,pinnedContent.file.path);
    await app.page.screenshot({ path:evidence+'/05A-原件与候选.png' });
    await delivery.getByRole('button',{name:'plan-delivery.md',exact:true}).click();
    await app.page.getByText('第一版：原报告正文',{exact:true}).waitFor();
    await app.page.screenshot({ path:evidence+'/05A-原件预览.png' });
    await app.page.getByRole('button',{name:'关闭文件预览',exact:true}).click();
    const firstDelivery = delivery.locator('li').filter({has:app.page.getByRole('button',{name:'当前采用 v1',exact:true})}).first();
    await firstDelivery.getByRole('button',{name:'候选 v2',exact:true}).click();
    const compareResponse = app.page.waitForResponse(row => row.url().includes('compare='+firstVersion.id));
    await firstDelivery.getByLabel('比较版本').selectOption(firstVersion.id);
    assert.equal((await compareResponse).status(),200);
    await firstDelivery.locator('pre[aria-label="版本差异"]').waitFor();
    await app.page.screenshot({path:evidence+'/05A-版本差异.png'});
    assert.equal((await app.requestWork(resource(item.id).slice(5))).data.adoptions[0].versionId, firstVersion.id);
    const sectionCount = await delivery.count();
    if (sectionCount !== 1) await writeFile(evidence+'/duplicate-sections.html', await app.page.locator('#work-item-details').first().evaluate(element=>element.outerHTML));
    assert.equal(sectionCount,1);
    await delivery.getByText(/^分项审阅/).click();
    await delivery.locator('summary').filter({hasText:/第三段范围.*未通过/}).click();
    await app.page.screenshot({ path:evidence+'/05B-分项退回.png' });
    await app.page.getByRole('button', { name:/^待你判断/ }).click();
    await app.page.getByRole('heading',{name:'待你判断',exact:true,level:1}).waitFor();
    const focusRegion=app.page.getByRole('region',{name:'Focus',exact:true});
    await focusRegion.getByText('采用哪个报告方向？').waitFor();
    const views = app.page.getByRole('navigation', { name: '工作视图' });
    assert.equal(await views.getByRole('button', {name: /^待你判断/}).getAttribute('aria-pressed'), 'true');
    assert.equal(await views.getByRole('button', {name: '全部任务', exact: true}).getAttribute('aria-pressed'), 'false');
    await app.page.screenshot({ path:evidence+'/05C-待判断.png' });
    const beforeRead = (await app.requestWork('focus')).data;
    const unreadChange = beforeRead.changes.find(row => !row.read);
    const markRead = focusRegion.getByRole('button', { name: '标为已读 · ' + unreadChange.detail, exact: true });
    await markRead.focus();
    await app.page.keyboard.press('Enter');
    await markRead.waitFor({ state: 'hidden' });
    const afterRead = (await app.requestWork('focus')).data;
    assert.equal(afterRead.changes.find(row => row.id === unreadChange.id).read, true);
    assert.deepEqual(afterRead.questions.map(row => row.id), beforeRead.questions.map(row => row.id));
    await focusRegion.getByText('采用哪个报告方向？').click();
    const original=focusRegion.getByRole('region',{name:'原问题'});
    await original.getByRole('radio',{name:/稳妥/}).check();
    await original.getByRole('button',{name:'保存答复'}).click();
    await original.getByText('你的答复 · 稳妥').waitFor();
    await original.getByText('已答，尚未办成。').waitFor();
    await app.page.screenshot({ path:evidence+'/05C-已答原问题.png' });
    accepted = await app.request(waiting.id, decisionInput);
    assert.equal(accepted.data.decision.answers.length, 1);
    const replayConflict = await app.request(waiting.id, { ...decisionInput, answer:'探索' });
    assert.equal(replayConflict.status,409);
    assert.equal((await app.requestWork('focus')).data.questions.length,0);
    await original.getByRole('button',{name:'返回待判断'}).click();
    await focusRegion.getByText('没有需要你决定的事').waitFor();
    await app.page.screenshot({ path:evidence+'/05C-Focus.png' });
    const change=focus.changes[0];
    assert.equal(change.taskId,item.id);
    const after=(await app.requestWork('focus')).data;
    const marked=await app.requestWork('focus',{action:'read',id:after.changes[0].id});
    assert.equal(marked.data.changes.find(row=>row.id===after.changes[0].id)?.read,true);
    const batchPath='items/'+item.id+'/delivery';
    const blankBatch=(await app.requestWork(batchPath)).data;
    const good={requestId:randomUUID(),checkId:sourceCheck.id,checkVersion:sourceCheck.version,versions:[sourceVersion.id],verdict:'pass',evidence:'再次核对实际数据来源'};
    const bad={requestId:randomUUID(),checkId:third.id,checkVersion:third.version,versions:[sourceVersion.id],verdict:'pass',evidence:'选到不属于本项的文档'};
    const batchInput={action:'batch-verdicts',expectedRevision:blankBatch.revision,planVersion:1,materials:[],entries:[good,bad]};
    const batch=await app.requestWork(batchPath,batchInput);
    assert.deepEqual(batch.data.entries.map(row=>row.ok),[true,false]);
    const batchReplay=await app.requestWork(batchPath,batchInput);
    assert.deepEqual(batchReplay.data.entries.map(row=>row.ok),[true,false]);
    assert.equal(batchReplay.data.review.verdicts.length,batch.data.review.verdicts.length);
    const release=await app.requestWork('focus',{action:'watch',taskId:item.id,enabled:false});
    assert.equal(release.data.changes.length,0);
    assert.equal(release.data.questions.length,0);
    const opened=(await app.requestWork('items/'+item.id)).data;
    assert.equal(opened.priority,'none');
    assert.equal(opened.lifecycle,'open');
    const close=await app.requestWork('items/'+item.id+'/management',{action:'complete'},'PATCH');
    assert.equal(close.status,409);
    const currentReview=(await app.requestWork('items/'+item.id+'/delivery')).data;
    const exception=await app.requestWork('items/'+item.id+'/management',{action:'complete',reviewRevision:currentReview.revision,judgement:{
      version:1,basis:'另行确认本次记录可收尾',exception:'第三段在下轮独立复验',
    }},'PATCH');
    assert.equal(exception.data.lifecycle,'done');
    const reopen=await app.requestWork('items/'+item.id+'/management',{action:'reopen'},'PATCH');
    assert.equal(reopen.data.lifecycle,'open');
    assert.equal((await app.requestWork('items/'+item.id+'/delivery')).data.adoptions[0].versionId,firstVersion.id);
    for (const [width,height,theme] of [[1440,900,'light'],[1280,800,'dark'],[1040,740,'light'],[920,640,'dark']]) {
      await app.app.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows()[0].setSize(...size),[width,height]);
      await app.page.evaluate(theme=>window.plan04Theme(theme),theme);
      await focusRegion.getByText('没有需要你决定的事').waitFor();
      await app.page.screenshot({path:evidence+'/05C-Focus-'+width+'-'+theme+'.png'});
    }
    await app.app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25));
    await focusRegion.getByText('没有需要你决定的事').waitFor();
    assert(await focusRegion.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    await app.page.screenshot({path:evidence+'/05C-Focus-920-dark-125.png'});
    report.cases.push({name:'plan-05-native-delivery-review-focus', taskId:item.id, referenceTaskId:reference.id, firstVersion, secondVersion,
      firstRun:firstResult, secondRun:secondRun.step.attempt.runId, failureRun:startedCheck.step.attempt.runId,
      pinned, retainedAdoption:firstVersion.id, decisionId:decision.decision.id, answers:accepted.data.decision.answers, focusBeforeCancel:after,
      authorizedTool:verified.verdicts.at(-1), adoptionGroup:adoptionGroup.adoptions, batch:batch.data.entries });
  } finally { await stopRecording?.(); await closePlanHostDesktop(app); }
  const reopened = new network.constructor(()=>'beings://desktop/',()=>({directory:root,pid:hostPid,endpoint}));
  reopened.sceneIds=network.sceneIds;
  reopened.resolveChatIntent=network.resolveChatIntent;
  reopened.readTasks=network.readTasks;
  reopened.readDetails=network.readDetails;
  const reopenedApi=async (resource,body)=>{
    const response=await reopened.handle(new Request('beings://desktop/api/'+resource,{method:body?'POST':'GET',
      headers:{'X-Being-Endpoint':endpoint,'Content-Type':'application/json'},body:body&&JSON.stringify(body)}));
    const value=await response.json(); assert(response.ok,JSON.stringify(value)); return value;
  };
  const reopenedCommand=async (verb,body)=>JSON.parse(await reopened.context(verb+' '+JSON.stringify(body),undefined,sceneId));
  const reopenedResult = await reopenedApi('work/focus');
  assert.equal(reopenedResult.questions.length,0);
  // Reopen the Work service so only its saved state can answer the original command.
  const originalPath=path.join(root,'work-projects','items');
  const { createHash } = await import('node:crypto');
  const persisted=JSON.parse(await readFile(path.join(originalPath,createHash('sha256').update(endpoint).digest('hex')+'.json'),'utf8'));
  assert.equal(persisted.delegations.find(row=>row.id===waiting.id).decision.answers.length,1);
  const independent = await reopenedCommand('delegate', { sourceRef:'other',quote:'请核对第二件要取舍的工作。',taskId:other.id,scope:'step',method:'wait',effect:'draft',
    outcome:'准备独立决定',boundary:'仅记录原决定' });
  const independentQuestion = await reopenedCommand('delegation-advance',{sourceRef:'other',quote:'请核对第二件要取舍的工作。',id:independent.id,
    action:'decision',question:'独立事项选哪一项？',basis:'独立事项的资料没有变化',options:[]});
  await reopenedApi('work/delegations/'+independent.id,{action:'answer',questionId:independentQuestion.decision.id,version:1,answer:'照原约定办理'});
  const failed = await reopenedCommand('delegation-advance',{sourceRef:'question',quote:questionQuote,id:waiting.id,action:'failed',reason:'原条件的核对服务暂不可达。'});
  assert.equal(failed.decision.answers.length,1);
  assert.match(failed.next.detail,/已答，尚未办成/);
  assert.equal((await reopenedApi('work/focus')).questions.length,0);
  const afterChange = await reopenedCommand('delegation-advance',{sourceRef:'amendment',quote:amendment,id:waiting.id,action:'decision',
    questionId:decision.decision.id,version:1,question:'新增样本是否纳入结论？',basis:'新样本改变了报告可覆盖的范围',options:[]});
  assert.equal(afterChange.decision.id,decision.decision.id);
  assert.equal(afterChange.decision.version,2);
  assert.equal(afterChange.pastDecisions.at(-1).answers[0].answer,'稳妥');
  assert.equal((await reopenedApi('work/delegations/'+independent.id)).decision.answers[0].answer,'照原约定办理');
  assert.deepEqual((await reopenedApi('work/focus')).questions.map(row=>row.id),[decision.decision.id]);
  report.cases.push({name:'plan-05-focus-affected-basis',failed:failed.next, prior:afterChange.pastDecisions.at(-1), active:afterChange.decision, independent:independentQuestion.decision.id});
  console.log('PASS Plan 05 native Pi file versions, actual failed check, scoped verdicts, pinned reference, real Desktop Focus answer and independent completion.');
}
