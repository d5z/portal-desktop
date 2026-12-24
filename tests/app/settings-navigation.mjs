// Isolated real shell: no user services, credentials, or native preferences.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {chromium} from 'playwright';
import {mkdir} from 'node:fs/promises';

const server=spawn(process.execPath,['tests/app/workspace-layout.mjs'],{env:{...process.env,PORTAL_LAYOUT_PREVIEW:'1',PORTAL_LAYOUT_PORT:'0'},stdio:['ignore','pipe','pipe']});
let browser;
navigation: try {
  const origin=await new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(new Error('Preview startup timed out')),20000);
    let output='';
    server.stdout.on('data',data=>{output+=data;const match=output.match(/Layout preview: (http:\/\/127\.0\.0\.1:\d+)/);if(match){clearTimeout(timeout);resolve(match[1]);}});
    server.once('exit',code=>{clearTimeout(timeout);reject(new Error(`Preview exited: ${code}`));});
  });
  browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:960},reducedMotion:'reduce'});
  await page.goto(origin + '/?startup=loading');
  const settings=page.locator('#client-settings-dialog');
  const assertAlignedPage = async () => {
    const panel = settings.locator('.settings-inline-body > [role="tabpanel"]:not([hidden])');
    const offsets = await panel.evaluate(node => {
      const body = node.parentElement, style = getComputedStyle(body);
      const bodyLeft = body.getBoundingClientRect().left, content = node.getBoundingClientRect();
      return [content.left - bodyLeft - parseFloat(style.paddingLeft),
        bodyLeft + body.clientWidth - parseFloat(style.paddingRight) - content.right];
    });
    const title = await settings.locator('.settings-page-title').textContent();
    assert.ok(offsets.every(offset => Math.abs(offset) < 1), `${title} fills the shared settings content area: ${offsets}`);
  };
  const assertStartupShortcuts = async () => {
    await page.locator('#startup-screen').waitFor({ state: 'visible' });
    assert.equal(await page.locator('.rail-settings-menu,.rail-update').count(), 0);
    await page.keyboard.press('Meta+,');
    await page.keyboard.press('Control+,');
    assert.equal(await settings.isVisible(), false, 'Startup must not open settings through shortcuts');
  };
  await assertStartupShortcuts();
  await page.evaluate(() => {
    fixtureApp.startup = 'error';
    fixtureApp.changed();
    const retry = new Promise(resolve => { window.finishStartup = resolve; });
    fixtureApp.api.snapshot = async () => { await retry; return fixtureApp.snapshot; };
    fixtureApp.api.takeNotificationTarget = async () => null;
  });
  await page.getByRole('button', {name: '重试'}).waitFor();
  await assertStartupShortcuts();
  await page.getByRole('button', {name: '重试'}).click();
  await page.locator('#startup-screen[aria-busy="true"]').waitFor();
  await assertStartupShortcuts();
  await page.evaluate(() => window.finishStartup());
  await page.locator('#options-trigger').waitFor({ state: 'visible' });
  assert.equal(await settings.isVisible(), false, 'Finishing startup must not replay startup shortcuts');
  await page.waitForFunction(()=>window.showRequest);
  const approval=page.locator('#tool-approval-dialog[open]');
  for (const [id,action] of [['initial','稍后处理'],['reopened','允许一次']]) {
    await page.evaluate(id=>window.showRequest(id),id);
    await approval.getByText('documents/notes.txt').waitFor();
    assert.equal(await approval.evaluate(el=>el.contains(document.activeElement) && document.activeElement.dataset.approvalAction!=='allow'),true);
    await approval.getByRole('button',{name:action,exact:true}).click();
    await approval.waitFor({state:'hidden'});
  }
  assert.deepEqual(await page.evaluate(()=>window.decisions),[['initial','defer'],['reopened',true]]);
  console.log('PASS: deferred file request, neutral focus and explicit approval after reopening');
  for (const [button, route] of [['模型设置', 'connection'], ['检查本机连接', 'portal'], ['管理应用连接', 'apps']]) {
    await page.locator('#options-trigger').click();
    await page.locator('#options-help').click();
    await page.locator('#open-getting-started').click();
    const guide = page.getByRole('dialog', {name: '连接与使用指南'});
    await guide.waitFor();
    assert.equal(await page.locator('dialog[open]').count(), 1);
    if (button === '模型设置') {
      await mkdir('test-results', {recursive: true});
      await page.screenshot({path: 'test-results/getting-started-wide.png'});
      await page.setViewportSize({width: 435, height: 746});
      assert.equal(await guide.evaluate(node => node.scrollWidth > node.clientWidth), false);
      await guide.getByRole('button', {name: '连接诊断', exact: true}).scrollIntoViewIfNeeded();
      const action = await guide.getByRole('button', {name: '连接诊断', exact: true}).boundingBox();
      assert.ok(action.y >= 0 && action.y + action.height <= 746, 'Last guide action stays reachable on a small screen');
      await page.screenshot({path: 'test-results/getting-started-narrow.png'});
      await page.setViewportSize({width: 1440, height: 960});
    }
    await guide.getByRole('button', {name: button, exact: true}).click();
    await guide.waitFor({state: 'detached'});
    await settings.waitFor();
    assert.equal(await page.evaluate(() => fixtureApp.settingsRoute), route);
    assert.equal(await page.locator('dialog[open]').count(), 1, 'Guide closes before opening settings');
    await page.keyboard.press('Escape');
    await settings.waitFor({state: 'hidden'});
    await page.locator('.client-settings-backdrop').waitFor({state: 'detached'});
  }
  if(process.argv.includes('--executor-settings')){
    await page.evaluate(()=>fixtureApp.openConnectionSettings('portal'));
    await verifyExecutorSettings(page,settings);
    break navigation;
  }
  await page.evaluate(()=>{
    Object.assign(fixtureApp.snapshot.settings,{portalConfigPath:'/fixture/home-portal-managed.toml',managedPortalConfig:true});
    const choices = [null, fixtureApp.snapshot.settings.workspace, '/fixture/新 工作目录'];
    fixtureApp.api.selectWorkspace = async () => {
      const path=choices.length?choices.shift():'/fixture/retained-draft';
      return path && {path,revision:5,object:'chosen'};
    };
    window.previousSettingsSave=fixtureApp.api.save;
    window.migrations=[];
    fixtureApp.api.save=async form=>{
      window.migrations.push(form);
      throw new Error('Simulated startup failure');
    };
    fixtureApp.openConnectionSettings('portal');
  });
  // Finish the dialog's initial focus/layout effects before testing manual Tab navigation.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await settings.getByRole('searchbox', { name: '搜索设置' }).fill('应用');
  const filteredTab = settings.getByRole('tab', { name: '应用', exact: true });
  assert.equal(await filteredTab.getAttribute('tabindex'), '0', 'Filtered settings remain reachable when the selected tab is hidden');
  await settings.locator('#close-client-settings').focus();
  await page.keyboard.press('Tab');
  assert(await filteredTab.evaluate(el => el === document.activeElement));
  await page.keyboard.press('Enter');
  await settings.getByRole('tab', { name: 'Portal', exact: true }).click();
  await settings.getByRole('button',{name:'本机配置',exact:true}).click();
  const pickWorkspace = settings.locator('[data-pick="workspace"]');
  assert(await pickWorkspace.isEnabled());
  assert(!(await settings.locator('#existing-config-note').isVisible()));
  const prompt = page.getByRole('dialog',{name:'将旧工作目录的内容迁移到新目录吗？',exact:true});
  const directory = settings.locator('#workspace-input');
  for (const action of ['cancel picker', 'same folder']) {
    await pickWorkspace.click();
    assert.equal(await prompt.count(),0,action);
    assert.equal(await directory.inputValue(),'/Users/example/Projects');
  }
  assert(await directory.evaluate(input=>input.readOnly));
  await pickWorkspace.click();
  const saveWorkspace=settings.locator('#save-settings');
  assert.equal(await directory.inputValue(),'/fixture/新 工作目录');
  await saveWorkspace.click();
  await prompt.waitFor();
  await page.keyboard.press('Tab');
  assert(await prompt.evaluate(node => node.contains(document.activeElement)));
  assert.match(await prompt.innerText(), /旧工作目录\n\/Users\/example\/Projects/);
  assert.match(await prompt.innerText(), /新工作目录\n\/fixture\/新 工作目录/);
  await mkdir('test-results/work',{recursive:true});
  await prompt.screenshot({path:'test-results/work/portal-workspace-migration.png',animations:'disabled'});
  await page.keyboard.press('Escape');
  await prompt.waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>window.migrations.length),0);
  assert.equal(await directory.inputValue(),'/fixture/新 工作目录');
  for(const copy of [false,true]){
    if(copy)await pickWorkspace.click();
    assert.equal(await page.evaluate(()=>fixtureApp.form.workspaceChange),undefined);
    await saveWorkspace.click();
    await prompt.getByRole('button',{name:copy?'迁移内容':'仅更改目录'}).click();
    await page.waitForFunction(count=>window.migrations.length===count&&!fixtureApp.saving,copy?2:1);
    const submitted=await page.evaluate(()=>window.migrations.at(-1));
    assert.deepEqual(submitted.workspaceChange,{from:'/Users/example/Projects',copy});
    assert.deepEqual(submitted.workspaceSelection,{path:await directory.inputValue(),revision:5,object:'chosen'});
    assert.equal(submitted.workspace,submitted.workspaceSelection.path);
  }
  await page.evaluate(()=>{
    fixtureApp.api.save=window.previousSettingsSave;
    fixtureApp.api.selectWorkspace=async()=>({path:'/fixture/third',revision:6,object:'another'});
  });
  await pickWorkspace.click();
  assert.equal(await page.evaluate(()=>fixtureApp.form.workspaceChange),undefined);
  await saveWorkspace.click();
  await prompt.getByRole('button',{name:'取消'}).click();
  assert.equal(await directory.inputValue(),'/fixture/third');
  const access=settings.getByRole('combobox',{name:'工作目录权限'});
  await settings.locator('#workspace-input').waitFor();
  assert.equal(await access.count(),0);
  const closeSettings=settings.locator('#close-client-settings');
  for(const width of [435,1440]){
    await page.setViewportSize({width,height:width===435?746:960});
    await settings.locator('#settings-form').scrollIntoViewIfNeeded();
    assert(await closeSettings.evaluate(button=>{
      const box=button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
    }), 'Close button must be reachable above the settings page');
    assert(await settings.locator('#settings-form').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await settings.locator('.portal-config').screenshot({path:'test-results/settings-config-'+width+'.png'});
  }
  await page.evaluate(()=>{fixtureApp.saving=true;fixtureApp.changed()});
  await settings.getByText('正在处理设置，完成后即可关闭。').waitFor();
  const box=await closeSettings.boundingBox();
  await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
  assert(await settings.isVisible());
  await page.evaluate(()=>{fixtureApp.saving=false;fixtureApp.changed()});
  await settings.getByText('正在处理设置，完成后即可关闭。').waitFor({state:'hidden'});
  const original=await settings.locator('#workspace-input').inputValue();
  const chooseWorkspace=async path=>{
    await page.evaluate(path=>{fixtureApp.api.selectWorkspace=async()=>({path,revision:5,object:'chosen'});fixtureApp.changed()},path);
    await settings.getByRole('button',{name:'更改目录',exact:true}).click();
    await settings.getByText(/新任务使用新位置/).waitFor();
    assert.equal(await access.count(),0);
    await settings.getByText(/仅保存位置/).waitFor();
  };
  assert.equal(await settings.locator('#workspace-input').inputValue(),original);
  await page.evaluate(()=>{
    const root=fixtureApp.snapshot.settings.workspace;
    const access=window.accessFixture={revision:4,resources:[
      {kind:'workspace',id:'work',path:root,available:true,rule:'read',parent:null},
      {kind:'directory',id:'saved',path:root+'/saved',available:true,rule:'read',parent:'edit'},
    ],grants:[
      {id:'one',operation:'portal_file_read',path:root+'/'+'资料'.repeat(50),blocked:false,available:true,fallback:'ask',lastTask:'original-task',lastUsed:Date.now()},
      {id:'two',operation:'create',path:root,blocked:false,available:true,fallback:'ask',lastTask:null,lastUsed:null},
    ]};
    const save=(revision)=>{
      if(window.rejectSave||revision!==access.revision)throw Error('changed');
      access.revision++;
    };
    window.pickedLocations=[];
    fixtureApp.api.localFilePermissions=async pick=>{
      const result=structuredClone(access);
      if(!pick)return result;
      window.pickedLocations.push(pick);
      if(!window.pickedResource)return null;
      result.resources.push({...window.pickedResource,kind:'other',id:'selected',path:root+'/selected',available:true});
      return result;
    };
    fixtureApp.api.setGrantBlocked=async(id,revision,blocked)=>{save(revision);access.grants.find(item=>item.id===id).blocked=blocked};
    fixtureApp.api.revokeFileGrant=async(id,revision)=>{save(revision);access.grants=access.grants.filter(item=>item.id!==id)};
    fixtureApp.api.saveFileRule=async(id,revision,rule)=>{save(revision);
      const item=id==='selected'?window.pickedResource:access.resources.find(item=>item.id===id);
      item.rule=rule};
  });
  assert.equal(await settings.getByRole('button',{name:'本机权限',exact:true}).count(),0);
  assert.equal(await settings.locator('.capabilities').count(),0);
  await settings.getByRole('tab',{name:'权限',exact:true}).click();
  const local=settings.locator('#settings-panel-permissions');
  const localAccess=local.getByRole('combobox',{name:'工作目录',exact:true});
  await localAccess.waitFor();
  assert.equal(await localAccess.inputValue(),'read');
  const savedLocation=local.getByRole('combobox',{name:/\/saved$/});
  assert.equal(await savedLocation.inputValue(),'read');
  assert.equal(await local.getByRole('combobox',{name:/^(桌面|文档|图片|下载)$/}).count(),0);
  const directoryActions=savedLocation.locator('..');
  assert.equal(await directoryActions.getByRole('button',{name:'删除'}).count(),1);
  await local.getByText(/删除配置后将继承上级权限/).waitFor();
  const checkFileAlignment=async()=>{
    const [work,folder]=await Promise.all([localAccess.boundingBox(),savedLocation.boundingBox()]);
    assert.equal(folder.width,work.width,'File permission menus should have equal widths');
    assert.equal(folder.x,work.x,'The workspace should align with folders that have a Delete action');
    assert(await local.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  };
  await checkFileAlignment();
  await savedLocation.selectOption('deny');
  await checkFileAlignment();
  await page.setViewportSize({width:435,height:746});
  await checkFileAlignment();
  await page.setViewportSize({width:1440,height:960});
  await page.evaluate(()=>{window.rejectSave=true});
  await directoryActions.getByRole('button',{name:'保存',exact:true}).click();
  await local.getByRole('alert').waitFor();
  assert.equal(await savedLocation.inputValue(),'deny');
  assert.equal(await page.evaluate(()=>accessFixture.resources[1].rule),'read');
  await directoryActions.getByRole('button',{name:'放弃修改'}).click();
  assert.equal(await savedLocation.inputValue(),'read');
  await page.evaluate(()=>{window.rejectSave=false});
  await local.getByRole('button',{name:'刷新',exact:true}).click();
  await savedLocation.waitFor();
  console.log('PASS directory delete explains inheritance, failure retains draft, discard restores saved setting');
  if(process.argv.includes('--folder-rules')){
    await page.evaluate(()=>{window.accessFixture.resources[1].parent=null});
    await local.getByRole('button',{name:'刷新',exact:true}).click();
    await local.getByText(/下次访问时会重新询问/).waitFor({timeout:2000});
    await page.evaluate(()=>{
      window.accessFixture.resources[1].available=false;
      fixtureApp.snapshot.settings.allowExec=false;
      fixtureApp.snapshot.commandSavePending=true;
      fixtureApp.api.save=async settings=>({...fixtureApp.snapshot,settings,commandSavePending:false});
      fixtureApp.changed();
    });
    await local.getByRole('button',{name:'刷新',exact:true}).click();
    await local.getByText(/原对象不可用/).waitFor();
    assert.equal(await savedLocation.count(),0);
    const remove=local.getByRole('button',{name:'删除',exact:true});
    await remove.click();
    await remove.waitFor({state:'detached'});
    assert.equal(await page.evaluate(()=>window.accessFixture.resources[1].rule),null);
    assert.equal(await local.locator('#exec-input').isChecked(),false);
    const retry=local.getByRole('button',{name:'重新保存'});
    await retry.click({timeout:3000});
    await retry.waitFor({state:'detached',timeout:3000});
    assert.equal(await local.locator('#exec-input').isChecked(),false);
    console.log('PASS standalone delete hint, stale rule deletion and command stop retry');
    break navigation;
  }
  const addLocation=local.getByRole('button',{name:'添加位置',exact:true});
  const locations=local.getByRole('menu',{name:'添加位置'});
  await addLocation.press('ArrowDown');
  await locations.waitFor();
  assert.equal(await locations.getByRole('menuitem').count(),2);
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.evaluate(()=>document.activeElement.textContent),'添加文件夹');
  await page.keyboard.press('Escape');
  await locations.waitFor({state:'hidden'});
  assert(await addLocation.evaluate(el=>el===document.activeElement));
  for(const name of ['添加文件','添加文件夹']){
    await addLocation.click();
    await locations.getByRole('menuitem',{name,exact:true}).click();
    await locations.waitFor({state:'hidden'});
  }
  assert.deepEqual(await page.evaluate(()=>[window.pickedLocations,window.accessFixture.revision]),[['file','folder'],4]);
  assert.deepEqual(await localAccess.locator('option').allTextContents(),['只读','可读写']);
  await localAccess.selectOption('edit');
  await local.getByRole('button',{name:'取消',exact:true}).click();
  assert.equal(await page.evaluate(()=>accessFixture.revision),4);
  const savedActions=local.locator('section').filter({hasText:'已保存的操作授权'});
  await savedActions.locator('summary').first().click();
  await local.getByText(/original-task/).waitFor();
  const action=savedActions.getByRole('combobox',{name:'读取文件'});
  await action.selectOption('deny');
  await page.evaluate(()=>{window.rejectSave=true});
  await savedActions.getByRole('button',{name:'保存',exact:true}).click();
  await local.getByRole('alert').waitFor();
  assert.equal(await page.evaluate(()=>accessFixture.grants[0].blocked),false);
  await page.evaluate(()=>{window.rejectSave=false});
  await savedActions.getByRole('button',{name:'保存',exact:true}).click();
  await local.getByRole('heading',{name:'已禁止的操作'}).waitFor();
  assert.equal(await savedActions.locator('summary').count(),1);
  await page.setViewportSize({width:415,height:720});
  await local.locator('section').filter({hasText:'已禁止的操作'}).locator('summary').click();
  assert(await local.evaluate(el=>el.scrollWidth<=el.clientWidth));
  await page.screenshot({path:'test-results/local-permissions-narrow.png'});
  await addLocation.click();
  await locations.waitFor();
  await page.screenshot({path:'test-results/add-location-narrow.png',animations:'disabled'});
  assert(await locations.evaluate(el=>{
    const rect=el.getBoundingClientRect();
    return rect.left>=0&&rect.top>=0&&rect.right<=innerWidth&&rect.bottom<=innerHeight;
  }));
  await local.getByRole('heading',{name:'文件与文件夹'}).click();
  await locations.waitFor({state:'hidden'});
  console.log('PASS: sidebar only, add location menu, keyboard, cancellation and narrow layout');
  await page.setViewportSize({width:1440,height:960});
  await page.screenshot({path:'test-results/local-permissions-wide.png'});
  await savedActions.getByRole('button',{name:'撤销',exact:true}).click();
  await savedActions.waitFor({state:'detached'});
  assert.deepEqual(await page.evaluate(()=>accessFixture.grants.map(g=>g.id)),['one']);
  await page.evaluate(()=>{accessFixture.grants[0].fallback='deny';accessFixture.revision++});
  const blockedActions=local.locator('section').filter({hasText:'已禁止的操作'});
  const reload=local.getByRole('button',{name:'刷新',exact:true});
  await reload.click();
  await blockedActions.getByText('文件或目录规则仍会禁止这项操作。').waitFor();
  await blockedActions.locator('summary').click();
  const toggleGrant=blockedActions.getByRole('combobox',{name:'读取文件'});
  assert(await toggleGrant.locator('option[value=always]').evaluate(option=>option.disabled),await toggleGrant.evaluate(select=>select.outerHTML));
  await page.evaluate(()=>{accessFixture.grants[0].fallback='allow';accessFixture.revision++});
  await reload.click();
  await blockedActions.getByText('移除此设置后，已有文件或目录规则将允许这项操作。').waitFor();
  await toggleGrant.selectOption('always');
  await blockedActions.getByRole('button',{name:'保存',exact:true}).click();
  await blockedActions.waitFor({state:'detached'});
  assert.equal(await page.evaluate(()=>accessFixture.grants[0].blocked),false);
  await savedActions.locator('summary').click();
  await savedActions.getByRole('combobox',{name:'读取文件'}).selectOption('ask');
  await savedActions.getByRole('button',{name:'保存',exact:true}).click();
  await savedActions.waitFor({state:'detached'});
  assert.equal(await page.evaluate(()=>accessFixture.grants.length),0);
  const workspaceActions=localAccess.locator('..');
  assert.equal(await workspaceActions.getByRole('button',{name:'撤销'}).count(),0);
  await localAccess.selectOption('edit');
  await workspaceActions.getByRole('button',{name:'保存',exact:true}).click();
  await local.getByText('权限已保存。',{exact:true}).waitFor();
  assert.equal(await localAccess.inputValue(),'edit');
  assert.equal(await workspaceActions.getByRole('button',{name:'撤销'}).count(),0);
  await page.evaluate(()=>{accessFixture.resources[0].rule='ask';accessFixture.revision++});
  await reload.click();
  await localAccess.locator('option[value=ask]').waitFor({state:'attached'});
  assert.deepEqual(await localAccess.locator('option:not([hidden])').allTextContents(),['只读','可读写']);
  for(const rule of ['deny_edit','deny']){
    await page.evaluate(rule=>{accessFixture.resources[0].rule=rule;accessFixture.revision++},rule);
    await reload.click();
    await local.getByRole('button',{name:'解除禁止'}).waitFor();
    assert.equal(await localAccess.count(),0);
    assert.equal(await page.evaluate(()=>accessFixture.resources[0].rule),rule);
    await local.getByRole('button',{name:'解除禁止'}).click();
    await localAccess.waitFor();
    assert.equal(await localAccess.inputValue(),'ask');
  }
  const selected=local.getByRole('combobox',{name:/\/selected$/});
  const pickFolder=async resource=>{
    await page.evaluate(value=>{window.pickedResource=value},resource);
    await addLocation.click();
    await locations.getByRole('menuitem',{name:'添加文件夹',exact:true}).click();
    await locations.waitFor({state:'hidden'});
  };
  for(const [rule,parent,expected] of [[null,null,'ask'],[null,'read','read'],['ask','edit','ask'],[null,'deny_edit','ask']]){
    await pickFolder({rule,parent});
    assert.equal(await selected.inputValue(),expected);
    assert.equal(await selected.locator('option[value=edit]').isDisabled(),parent==='deny_edit');
    assert.deepEqual(await selected.locator('option:not([hidden])').allTextContents(),['只读','可读写']);
    if(expected==='ask'){
      assert.equal(await selected.locator('..').getByRole('button',{name:'撤销'}).count(),0);
      await selected.selectOption('read');
      await selected.locator('..').getByRole('button',{name:'取消'}).click();
      assert.equal(await selected.inputValue(),'ask');
    }
    await reload.click();
    await selected.waitFor({state:'detached'});
    await savedLocation.waitFor();
  }
  for(const rule of ['deny_edit','deny']){
    await pickFolder({rule,parent:null});
    const remove=local.getByRole('button',{name:'解除禁止'});
    await remove.waitFor();
    assert.equal(await selected.count(),0);
    await remove.click();
    await remove.waitFor({state:'detached'});
    await savedLocation.waitFor();
    assert.equal(await selected.count(),0);
    assert.equal(await page.evaluate(()=>pickedResource.rule),'ask');
  }
  console.log('PASS: saved locations, transient picker, inherited access and legacy restrictions');
  console.log('PASS: workspace access managed only in Local permissions, two choices and legacy restrictions');
  await page.evaluate(()=>{
    window.testTools={kit:{being:'测试伙伴',items:[{kind:'kit',name:'离线笔记',choice:{id:'kit-id',revision:1,enabled:false},available:true,tools:[{name:'notes',description:'读取本地笔记',enabled:true}]}]},custom:{being:'测试伙伴',items:[]}};
    fixtureApp.api.localToolPermissions=async kind=>structuredClone(testTools[kind]);
    fixtureApp.api.setLocalToolEnabled=async(kind,id,revision,enabled)=>{
      const choice=testTools[kind].items[0].choice;
      if(!window.enableSave||choice.id!==id||choice.revision!==revision)throw Error('save rejected');
      choice.enabled=enabled;choice.revision++;
      return structuredClone(testTools[kind]);
    };
  });
  await local.getByRole('button',{name:'应用 · 本地'}).click();
  await settings.getByRole('heading',{name:'应用 · 本地'}).waitFor();
  const apps=settings.locator('#settings-panel-apps');
  await apps.getByText('离线笔记',{exact:true}).click();
  assert.equal(await apps.getByText('自定义工具',{exact:true}).count(),0);
  const kitToggle=apps.getByRole('switch',{name:/允许 测试伙伴 使用此应用/});
  await kitToggle.click();
  await apps.getByText(/保存失败，请刷新/).waitFor();
  assert.equal(await kitToggle.isChecked(),false);
  await page.evaluate(()=>{window.enableSave=true});
  await kitToggle.focus();
  await page.keyboard.press('Space');
  await apps.getByText(/可用。超出授权范围时需确认。.*仅可在本机使用已启用/).waitFor();
  assert.equal(await kitToggle.isChecked(),true);
  await apps.getByText('已启用 1/1 个').click();
  await apps.getByText('读取本地笔记').waitFor();
  await page.setViewportSize({width:400,height:740});
  assert(await apps.evaluate(el=>el.scrollWidth<=el.clientWidth));
  await page.screenshot({path:'test-results/local-tools-narrow.png'});
  await page.setViewportSize({width:1440,height:960});
  await settings.locator('.settings-page-back').click();
  await localAccess.waitFor();
  assert.equal(await localAccess.inputValue(),'ask');
  assert.equal(await settings.locator('.settings-page-back').count(),0);
  await settings.locator('#settings-tab-portal').click();
  if(!await settings.locator('#workspace-input').isVisible())await settings.getByRole('button',{name:'本机配置',exact:true}).click();
  await settings.locator('#workspace-input').waitFor();
  console.log('PASS: local permissions, scoped settings, failed save, cancellation, blocking, revocation and return navigation');
  await verifyExecutorSettings(page,settings);
  await settings.locator('#settings-tab-portal').click();
  if(!await settings.locator('#workspace-input').isVisible())await settings.getByRole('button',{name:'本机配置',exact:true}).click();
  await chooseWorkspace('/fixture/retained-draft');
  await settings.locator('#settings-tab-permissions').click();
  assert(await local.locator('#exec-input').isDisabled());
  assert.equal(await page.evaluate(()=>fixtureApp.form.workspace),'/fixture/retained-draft');
  await settings.getByRole('tab',{name:'外观与阅读',exact:true}).click();
  await assertAlignedPage();
  const sceneCreation = settings.getByRole('switch',{name:'启用对话创建',exact:true});
  const sceneName = settings.getByRole('textbox',{name:'对话名称'});
  const scenePicker = page.locator('#client-main button[aria-label="查看历史对话"]');
  const sceneMenu = page.locator('#client-main [popover][aria-label="对话列表"]');
  const historyGroup = sceneMenu.locator('[aria-label="历史对话"]');
  const createSceneOption = historyGroup.locator('button').filter({hasText:'新建对话'});
  assert.equal(await sceneCreation.isChecked(),false);
  assert.equal(await sceneName.count(),0);
  assert.equal(await createSceneOption.count(),0);
  await sceneCreation.check();
  assert.equal(await page.evaluate(()=>localStorage.getItem('beings:scene-creation')),'true');
  await createSceneOption.waitFor({state:'attached'});
  assert.equal((await historyGroup.locator('button').first().textContent()).trim(),'新建对话');
  assert.equal(await scenePicker.innerText(),'主对话');
  assert.equal(await sceneName.count(),0);
  await sceneCreation.uncheck();
  assert.equal(await page.evaluate(()=>localStorage.getItem('beings:scene-creation')),'false');
  await createSceneOption.waitFor({state:'detached'});
  await settings.getByRole('tab',{name:'Portal',exact:true}).click();
  await settings.getByRole('button',{name:'本机配置',exact:true}).click();
  assert.equal(await settings.locator('#workspace-input').inputValue(),'/fixture/retained-draft');
  await settings.getByRole('tab',{name:'模型',exact:true}).click();
  await settings.getByRole('tab',{name:'subagent',exact:true}).click();
  const subagentOverview=settings.getByRole('region',{name:'当前 subagent 模型'});
  await subagentOverview.getByRole('heading',{name:'local-fixture',exact:true}).waitFor();
  await mkdir('test-results',{recursive:true});
  await page.screenshot({path:'test-results/settings-model-overview-wide.png'});
  await page.setViewportSize({width:435,height:746});
  assert.equal(await settings.evaluate(n=>n.scrollWidth>n.clientWidth),false);
  await page.screenshot({path:'test-results/settings-model-overview-narrow.png'});
  await page.setViewportSize({width:1440,height:960});
  await subagentOverview.getByRole('button',{name:'更换',exact:true}).click();
  await settings.getByRole('heading',{name:'更换 subagent 模型',exact:true}).waitFor();
  await settings.locator('#subagent-source').selectOption('custom');
  await settings.locator('#subagent-custom-model').fill('inline-model-draft');
  await mkdir('test-results',{recursive:true});
  await page.screenshot({path:'test-results/settings-model-subpage-wide.png'});
  await page.setViewportSize({width:435,height:746});
  assert.equal(await settings.evaluate(n=>n.scrollWidth>n.clientWidth),false);
  await page.screenshot({path:'test-results/settings-model-subpage-narrow.png'});
  await page.setViewportSize({width:1440,height:960});
  await settings.getByRole('tab',{name:'Being 模型',exact:true}).click();
  await settings.getByRole('tab',{name:'subagent',exact:true}).click();
  assert.equal(await settings.locator('#subagent-custom-model').inputValue(),'inline-model-draft');
  assert.equal(await page.evaluate(()=>fixtureApp.form.workspace),'/fixture/retained-draft', 'Independent model editing preserves the Portal draft');
  assert.equal(await page.locator('dialog[open]').count(),1);
  await settings.getByRole('tab',{name:'Portal',exact:true}).click();
  await settings.getByRole('button',{name:'本机配置',exact:true}).click();
  await settings.locator('#workspace-input').waitFor({state:'visible'});
  assert.equal(await page.locator('dialog[open]').count(),1,'Returning must preserve the single settings dialog');
  assert.equal(await settings.locator('#workspace-input').inputValue(),'/fixture/retained-draft');
  await page.keyboard.press('Escape');
  await settings.getByRole('button',{name:'继续编辑',exact:true}).waitFor();
  assert.equal(await page.locator('dialog[open]').count(),1,'Unsaved-work decision stays inside the same frame');
  assert.equal(await settings.getByRole('button',{name:'继续编辑',exact:true}).evaluate(n=>n===document.activeElement),true);
  await page.keyboard.press('Escape');
  await settings.getByRole('button',{name:'继续编辑',exact:true}).waitFor({state:'visible'});
  assert.equal(await page.locator('dialog[open]').count(),1,'Repeated Escape cannot hide the unsaved-draft decision');
  await mkdir('test-results',{recursive:true});
  await page.screenshot({path:'test-results/optimized-settings-draft-wide.png'});
  await page.setViewportSize({width:435,height:746});
  assert.equal(await settings.evaluate(n=>n.scrollWidth>n.clientWidth),false);
  const discard=await settings.getByRole('button',{name:'放弃并关闭',exact:true}).boundingBox();
  assert.ok(discard.y>=0 && discard.y+discard.height<=746);
  await page.screenshot({path:'test-results/optimized-settings-draft-narrow.png'});
  await settings.getByRole('button',{name:'继续编辑',exact:true}).click();
  assert.equal(await settings.locator('#workspace-input').inputValue(),'/fixture/retained-draft');
  await settings.getByRole('button',{name:'放弃修改',exact:true}).click();
  assert.equal(await settings.locator('#workspace-input').inputValue(),'/Users/example/Projects');
  await chooseWorkspace('/fixture/discard-on-close');
  await page.keyboard.press('Escape');
  await settings.getByRole('button',{name:'放弃并关闭',exact:true}).click();
  await settings.waitFor({state:'hidden'});
  await page.evaluate(() => {
    const app = window.fixtureApp;
    app.setSceneCreationEnabled(true);
    app.api.changeChatSession = async (operation, name, endpoint) => {
      if (operation !== 'create' || endpoint !== app.snapshot.settings.endpoint) throw new Error('场景操作错误。');
      const chatScene = {scene_id:'new-scene',scene_meta:{scene_label:name,client:'portal-desktop'}};
      return {...app.snapshot,chatScene,chatSessions:[...app.snapshot.chatSessions,chatScene]};
    };
  });
  const createScene = page.getByRole('dialog',{name:'新建对话'});
  await scenePicker.click();
  await createSceneOption.click();
  await createScene.getByRole('button',{name:'取消'}).click();
  assert.equal(await scenePicker.innerText(),'主对话');
  await scenePicker.click();
  await createSceneOption.click();
  await createScene.getByRole('textbox',{name:'对话名称'}).fill('发布讨论');
  await createScene.getByRole('button',{name:'新建对话',exact:true}).click();
  await createScene.waitFor({state:'detached'});
  assert.equal(await scenePicker.innerText(),'发布讨论');
  assert.equal((await historyGroup.locator('button').first().textContent()).trim(),'新建对话');
  assert.equal(await createSceneOption.locator('svg').count(),1);
  assert.notEqual(await createSceneOption.evaluate(button=>getComputedStyle(button).backgroundColor),
    await historyGroup.locator('[data-scene-id="new-scene"]').evaluate(button=>getComputedStyle(button).backgroundColor));
  await page.evaluate(()=>fixtureApp.setSceneCreationEnabled(false));
  await createSceneOption.waitFor({state:'detached'});
  assert.equal(await scenePicker.innerText(),'发布讨论');
  // Each destination replaces only the right-hand page of the same native modal.
  await page.evaluate(()=>fixtureApp.openClientSettings());
  await settings.getByRole('tab',{name:'通用',exact:true}).click();
  await assertAlignedPage();
  const frame=await settings.boundingBox();
  await page.evaluate(()=>{window.settingsOpenMutations=0;window.settingsObserver=new MutationObserver(records=>settingsOpenMutations+=records.length);settingsObserver.observe(document.querySelector('#client-settings-dialog'),{attributes:true,attributeFilter:['open']});});
  await settings.getByRole('button',{name:'通知设置 桌面通知、私信、围炉与对话提醒',exact:true}).click();
  assert.equal(await settings.locator('.settings-page-title').innerText(),'通知设置');
  await assertAlignedPage();
  assert.equal(await settings.locator('#notification-enabled').isVisible(),true);
  assert.equal(await settings.locator('#client-startup-input').isVisible(),false);
  await settings.getByRole('button',{name:'返回通用',exact:true}).click();
  await settings.locator('#open-diagnostics').click();
  assert.equal(await settings.locator('.settings-page-title').innerText(),'连接诊断');
  await assertAlignedPage();
  assert.equal(await settings.locator('#diagnostics-checks').isVisible(),true);
  assert.equal(await settings.locator('#client-startup-input').isVisible(),false);
  await settings.getByRole('button',{name:'返回通用',exact:true}).click();
  assert.equal(await settings.locator('#client-startup-input').isVisible(),true);
  await settings.getByRole('tab',{name:'通用',exact:true}).click();
  assert.equal(await settings.locator('#settings-sbs').isVisible(),true);
  assert.equal(await settings.locator('.settings-page-back').count(),0);
  await settings.getByRole('tab',{name:'模型',exact:true}).click();
  await settings.getByRole('button',{name:'更换',exact:true}).click();
  assert.equal(await settings.locator('.settings-page-title').innerText(),'更换 Being 模型');
  assert.equal(await settings.locator('#Heart-llm-overview').isVisible(),false);
  await settings.getByRole('button',{name:'返回模型',exact:true}).click();
  assert.equal(await settings.locator('#Heart-llm-overview').isVisible(),true);
  await settings.getByRole('tab',{name:'Town',exact:true}).click();
  assert.equal(await settings.locator('#town-auth-form').isVisible(),true);
  assert.equal(await settings.locator('.settings-page-back').count(),0);
  assert.deepEqual(await settings.boundingBox(),frame);
  assert.equal(await page.locator('#client-main').evaluate(n=>n.inert),true);
  assert.equal(await page.evaluate(()=>settingsOpenMutations),0,'Subpages never reopen the modal');
  await page.evaluate(()=>settingsObserver.disconnect());
  await page.keyboard.press('Escape');
  // Closing from another category must still protect the connection draft and cancel pairing.
  await page.evaluate(()=>fixtureApp.openConnectionSettings('portal'));
  await chooseWorkspace('/fixture/draft-before-pairing');
  await page.evaluate(()=>fixtureApp.town.pairing.show());
  await settings.locator('#town-auth-form').waitFor({state:'visible'});
  await page.keyboard.press('Escape');
  await settings.getByRole('button',{name:'继续编辑',exact:true}).click();
  assert.equal(await settings.locator('#workspace-input').inputValue(),'/fixture/draft-before-pairing');
  assert.equal(await page.locator('dialog[open]').count(),1);
  assert.equal(await page.evaluate(()=>fixtureApp.town.pairing.open),false);
  assert.equal(await page.evaluate(()=>fixtureApp.hasConnectionDraft),true,'Returning from Town preserves the dirty baseline');
  await page.evaluate(()=>fixtureApp.town.pairing.show());
  await settings.locator('#town-auth-form').waitFor({state:'visible'});
  assert.equal(await page.evaluate(()=>fixtureApp.hasConnectionDraft),true);
  await page.keyboard.press('Escape');
  await settings.getByRole('button',{name:'放弃并关闭',exact:true}).click();
  await settings.waitFor({state:'hidden'});
  assert.equal(await page.locator('dialog[open]').count(),0);
  assert.equal(await page.evaluate(()=>fixtureApp.town.pairing.open),false);
  await page.evaluate(()=>fixtureApp.navigate('bonfire'));
  await page.locator('#town-auth-button').click();
  await settings.locator('#town-auth-form').waitFor({state:'visible'});
  assert.equal(await page.locator('dialog[open]').count(),1);
  assert.equal(await settings.getByRole('button',{name:'回退',exact:true}).count(),0);
  assert.equal(await settings.locator('.settings-page-title').innerText(),'Town');
  await page.keyboard.press('Escape');
  await page.evaluate(()=>fixtureApp.navigate('mail'));
  const tabs=page.locator('#town-tabs [role=tab]');
  await tabs.first().focus();await page.keyboard.press('ArrowRight');
  assert.equal(await tabs.nth(1).getAttribute('aria-selected'),'true');
  assert.equal(await tabs.first().getAttribute('tabindex'),'-1');
  await page.keyboard.press('Home');assert.equal(await tabs.first().getAttribute('aria-selected'),'true');

  await page.setViewportSize({width:1440,height:960});
  await page.evaluate(()=>{window.boundsCalls=[];fixtureApp.api.browserBounds=async bounds=>{boundsCalls.push(bounds);};});
  const mutate=()=>page.evaluate(async()=>{for(let i=0;i<20;i++){const n=document.createElement('div');document.body.append(n);await new Promise(requestAnimationFrame);n.remove();await new Promise(requestAnimationFrame);}});
  await mutate();assert.equal(await page.evaluate(()=>boundsCalls.length),0,'Closed browser performs no layout IPC for unrelated DOM changes');
  await page.evaluate(()=>fixtureBrowserState({open:true,title:'Fixture',address:'',loading:false,canGoBack:false,canGoForward:false}));
  await page.waitForFunction(()=>boundsCalls.at(-1)?.visible===true);
  const initial=await page.evaluate(()=>boundsCalls.length);
  await mutate();assert.equal(await page.evaluate(()=>boundsCalls.length),initial,'Unchanged open browser bounds are not resent');
  await page.evaluate(()=>fixtureApp.openClientSettings());
  await page.waitForFunction(()=>boundsCalls.at(-1)?.visible===false);
  await page.keyboard.press('Escape');
  await page.waitForFunction(()=>boundsCalls.at(-1)?.visible===true);
  await page.evaluate(()=>fixtureBrowserState({open:false,title:'Fixture',address:'',loading:false,canGoBack:false,canGoForward:false}));
  await page.waitForFunction(()=>boundsCalls.at(-1)?.visible===false);
  // Independent subagent validation saves in the same mounted model page.
  await page.evaluate(()=>{
    window.savedSubagentMode=false;
    fixtureApp.api.subagentStatus=async()=>({enabled:true,inheritModel:savedSubagentMode,configured:true,provider:'openai',model:'fixture',thinking:'medium',apiKeyConfigured:true,ready:true,health:'ok',message:''});
    fixtureApp.api.subagentConfig=async()=>({enabled:true,inherit_model:savedSubagentMode,provider:'openai',model:'fixture',thinking:'medium',api_key_configured:true});
    fixtureApp.api.save=async form=>{savedSubagentMode=form.subagentInherit;return fixtureApp.snapshot;};
    fixtureApp.openConnectionSettings('subagent');
  });
  await settings.getByRole('tab',{name:'subagent',exact:true}).click();
  const current=settings.getByRole('region',{name:'当前 subagent 模型'});
  const change=()=>current.getByRole('button',{name:'更换',exact:true}).click();
  const source=settings.locator('#subagent-source');
  let formerMode='custom';
  for(const mode of ['inherit','custom']) {
    await change();
    assert.equal(await source.inputValue(),formerMode==='inherit'?'hosted:fixture':formerMode);
    await source.selectOption(mode==='inherit'?'hosted:glm5.3flash':mode);
    if(mode==='custom') {
      await settings.getByLabel('服务商',{exact:true}).selectOption('openai');
      await settings.getByLabel('模型名称',{exact:true}).fill('fixture');
    }
    await settings.getByRole('button',{name:'验证并应用 subagent 配置',exact:true}).click();
    await settings.getByText('模型验证成功，已应用并重启 Portal。',{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>savedSubagentMode),mode==='inherit');
    assert.equal(await source.count(),0);
    assert.equal(await settings.isVisible(),true);
    formerMode=mode;
  }
  await page.evaluate(()=>{fixtureApp.api.save=async()=>{throw new Error('保存失败测试');};});
  await change();
  await source.selectOption('hosted:glm5.3flash');
  await settings.getByRole('button',{name:'验证并应用 subagent 配置',exact:true}).click();
  await settings.getByText('保存失败测试',{exact:true}).waitFor();
  assert.equal(await source.inputValue(),'hosted:glm5.3flash','A failed save retains the model draft');
  assert.equal(await page.evaluate(()=>savedSubagentMode),false);
  await settings.getByRole('button',{name:'取消',exact:true}).click();
  await current.getByRole('heading',{name:'fixture',exact:true}).waitFor();
  await page.keyboard.press('Escape');
  await page.evaluate(()=>fixtureApp.openSubagentSettings());
  await current.getByRole('heading',{name:'fixture',exact:true}).waitFor();
  assert.equal(await source.count(),0);
  await page.evaluate(() => {
    const app = window.fixtureApp;
    app.api.platform = 'win32';
    app.homeState = {desktopAccess:'linked', homeBound:true, localPortalUnavailable:true};
    app.snapshot.portal = {phase:'error', managed:false, logs:[]};
    app.api.startPortal = async () => ({phase:'connected', managed:true, pid:321, logs:[], beingEndpoint:app.snapshot.settings.endpoint});
  });
  await settings.getByRole('tab',{name:'Portal',exact:true}).click();
  const force = settings.getByRole('button',{name:'强制关闭旧 Portal 并启动',exact:true});
  const start = settings.getByRole('button',{name:'重试启动 Portal',exact:true});
  await start.waitFor();
  assert.equal(await force.count(),0,'Home connections only support regular startup');
  await start.click();
  await settings.getByText('PID 321',{exact:true}).waitFor();
  await page.evaluate(() => {
    fixtureApp.homeState = {desktopAccess:'linked', homeBound:false};
    fixtureApp.changed();
  });
  assert.equal(await force.isEnabled(),true,'Windows direct connections retain force startup');
  console.log('PASS: workspace selection, migration prompt, cancel and keyboard, draft navigation/discard, independent subagent validation and failed-save drafts, shared second-level pages and stable modal geometry, Town shared settings, keyboard tabs, closed-browser zero IPC and modal visibility.');
} finally {
  await browser?.close();
  server.kill();
}

async function verifyExecutorSettings(page,settings){
  await page.evaluate(()=>{
    const originalFetch=window.fetch;
    const rows=['internal','codex','deepseek','agv'].map((id,i)=>({id,name:'Executor '+i,
      enabled:i!==1,available:i!==2,canExecute:i===0,canInstall:i===2}));
    window.executorRows=rows;
    window.fetch=async(url,options)=>{
      if(!String(url).startsWith('beings://desktop/api/work/agents'))return originalFetch(url,options);
      if(options.method==='PATCH'){
        const row=rows.find(item=>item.id===String(url).split('/').at(-1));
        row.enabled=JSON.parse(options.body).enabled;
        return Response.json(row);
      }
      return Response.json(rows);
    };
  });
  await settings.locator('#settings-tab-work-agents').click();
  const toggle=settings.getByRole('switch',{name:'允许执行',exact:true});
  for(const i of [0,1,2,3]){
    const row=settings.getByRole('button',{name:new RegExp('Executor '+i)});
    await row.click();
    await settings.getByText('执行时仍受本机权限限制。',{exact:true}).waitFor();
    assert.equal(await toggle.count(),1);
    assert.equal(await toggle.isChecked(),i!==1);
    await toggle.click();
    await page.waitForFunction(i=>window.executorRows[i].enabled===(i===1),i);
    assert.equal(await settings.getByRole('button',{name:'本机权限',exact:true}).count(),0);
    await settings.locator('#settings-tab-permissions').click();
    await settings.getByRole('heading',{name:'本机权限',exact:true}).waitFor();
    await settings.locator('#exec-input').waitFor();
    await settings.locator('#settings-tab-work-agents').click();
    await toggle.waitFor();
    assert.equal(await row.getAttribute('aria-pressed'),'true');
    assert.equal(await toggle.isChecked(),i===1);
  }
  assert.deepEqual(await page.evaluate(()=>window.executorRows.map(item=>item.enabled)),[false,true,false,false]);
  console.log('PASS: independent executor switches and sidebar navigation preserves the selected executor');
  await page.evaluate(()=>{
    const app=fixtureApp;
    const {pid}=app.snapshot.portal;
    const {deliveryScope}=app.snapshot;
    window.resetExecutorIdentity=()=>{
      Object.assign(app.snapshot,{deliveryScope});
      app.snapshot.portal.pid=pid;
      delete app.api.accessMode;
      delete app.api.onAccessModeChanged;
      app.changed();
    };
    window.executorRows[3].permissionOptions=['follow','supervised'];
    window.executorRows[3].installing=true;
    app.api.accessMode=async()=>({full:false,scope:app.snapshot.deliveryScope,revision:1});
    app.api.onAccessModeChanged=load=>{window.reloadMode=load;return ()=>{delete window.reloadMode}};
    app.snapshot.deliveryScope='first';
    app.snapshot.portal.pid=(pid??0)+1;
    app.changed();
  });
  const followMode=text=>settings.locator('#work-agent-permission option[value=follow]').filter({hasText:text}).waitFor({state:'attached'});
  await followMode('每次询问');
  assert(await toggle.isDisabled());
  await page.evaluate(()=>{
    window.executorRows[3].installing=false;
    fixtureApp.api.accessMode=async()=>({full:true,scope:'first',revision:2});
    window.reloadMode();
  });
  await followMode('完全访问');
  await page.waitForFunction(()=>!document.querySelector('#work-agent-enabled')?.disabled);
  await page.evaluate(()=>{
    fixtureApp.api.accessMode=()=>new Promise(resolve=>{window.finishOldMode=()=>resolve({full:true,scope:'first',revision:3})});
    window.reloadMode();
    fixtureApp.snapshot.deliveryScope='second';
    fixtureApp.api.accessMode=async()=>({full:false,scope:'second',revision:1});
    fixtureApp.changed();
  });
  await followMode('每次询问');
  await page.evaluate(()=>window.finishOldMode());
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await followMode('每次询问');
  await page.evaluate(()=>window.resetExecutorIdentity());
  console.log('PASS: installation, live access changes and late responses after an identity change');
}
