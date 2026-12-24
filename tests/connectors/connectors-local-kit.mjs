// Exercise local Kit availability and recovery alongside legacy dual-runtime connectors.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
const server = spawn(process.execPath, ['tests/app/workspace-layout.mjs'], {
  env: { ...process.env, PORTAL_LAYOUT_PREVIEW: '1', PORTAL_LAYOUT_PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'],
});
let browser;
try {
  const origin = await new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error('Preview startup timed out')), 20000);
    server.stdout.on('data', data => {
      output += data;
      const match = output.match(/Layout preview: (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    server.once('exit', code => { clearTimeout(timer); reject(new Error(`Preview exited: ${code}`)); });
  });
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  await page.goto(origin);
  await page.evaluate(() => {
    window.localKitFixture = { detailReads: 0, prepared: [], failLocal: false };
    fixtureApp.api.localKits = async () => {
      if (localKitFixture.failLocal) throw new Error('EACCES');
      return { directory: '/fixture', enabled: true, kits: [] };
    };
    fixtureApp.api.home = { state: async () => ({ authenticated: true }), subscribe: () => () => {}, bounds: async () => {}, connectors: {
      catalog: async () => ({ enabled: true, items: [{ release_id: 'mixed', kit_id: 'mixed-kit', name: 'Mixed Runtime', version: '1.0', runtimes: ['local', 'cloud'], local_install: null, availability: 'listed', installation_ids: [] }], next_after: null }),
      installations: async () => ({ items: [], next_after: null }),
      detail: async () => { localKitFixture.detailReads++; return { name: 'Mixed Runtime', accounts: [], skills: [], methods: [{ method: 'oauth2', fields: [] }] }; },
    } };
    fixtureApp.api.prepareKit = async id => {
      localKitFixture.prepared.push(id);
      return { ticket: 'fixture', name: 'Mixed Runtime', version: '1.0', tools: 1, environment: [] };
    };
    fixtureApp.api.discardKit = async () => {};
    fixtureApp.openClientSettings();
  });
  const settings = page.locator('#client-settings-dialog');
  await settings.getByRole('tab', { name: '应用', exact: true }).click();
  await settings.getByRole('radio', { name: '云端', exact: true }).click();
  await settings.getByRole('button', { name: '查看 Mixed Runtime 详情', exact: true }).click();
  assert(await settings.getByRole('button', { name: '连接', exact: true }).isVisible(), 'Dual-runtime kits keep their cloud connector details');
  assert((await page.evaluate(() => localKitFixture.detailReads)) > 0);
  assert.equal(await settings.getByRole('button', { name: '安装', exact: true }).count(), 0, 'A cloud connector cannot be sent to the local installer');
  assert.deepEqual(await page.evaluate(() => localKitFixture.prepared), []);
  await settings.getByRole('button', { name: '返回应用', exact: true }).click();
  await settings.getByRole('radio', { name: '本地', exact: true }).click();
  assert.equal(await settings.getByRole('button', { name: '查看 Mixed Runtime 详情', exact: true }).count(), 0);
  console.log('PASS: cloud connector runtime labels do not route it through the local installer.');
  await page.close();

  const localPage = await browser.newPage();
  localPage.setDefaultTimeout(10000);
  const errors = [];
  localPage.on('pageerror', error => errors.push(error.message));
  await localPage.goto(origin);
  await localPage.evaluate(() => {
    window.localKitFixture = { appDetailReads: [], detailReads: 0, catalogReads: 0, localReads: 0, failLocal: false, installed: false, tools: [], townCalls: [], enabled: true, usedAvailability: 'listed', noBundle: false, prepared: [] };
    fixtureApp.api.localKits = async () => {
      localKitFixture.localReads++;
      if (localKitFixture.failLocal) throw new Error('EACCES: fixture local Kit directory');
      return { directory: '/fixture/kits', enabled: true, kits: localKitFixture.installed ? [{ name: 'local-kit', installSource: { sourceId: 'local-kit', releaseId: 'Local Kit', sha256: 'a'.repeat(64) }, version: '1.0', description: 'Fixture', directory: '/fixture/kits/local-kit', command: [], tools: localKitFixture.tools, compatible: true, eager: false }] : [] };
    };
    fixtureApp.api.home = {
      state: async () => ({ authenticated: true }), subscribe: () => () => {}, bounds: async () => {},
      connectors: {
        catalog: async () => {
          const revision = ++localKitFixture.catalogReads;
          const result = { enabled: localKitFixture.enabled, items: [
            { name: 'Local Kit', availability: 'listed', used_before: false },
            { name: 'Blocked Kit', availability: 'blocked', used_before: true },
            { name: 'Unavailable Kit', availability: 'unavailable', used_before: true },
            { name: 'Used Kit', availability: localKitFixture.usedAvailability, used_before: true },
          ].map(({ name, availability, used_before }) => ({
            release_id: name, kit_id: name, name, version: '1.0', description: `Catalog revision ${revision}`,
            runtimes: ['local'], availability, unavailable_reason: availability === 'listed' ? null : '当前不可安装。',
            installation_ids: [], local_install: { kind: 'town', source_id: name.toLowerCase().replaceAll(' ', '-'), used_before },
          })), next_after: null };
          localKitFixture.items = result.items; return result;
        },
        installations: async () => ({ items: [], next_after: null }),
        detail: async () => { localKitFixture.detailReads++; throw new Error('Local Kits have no Home connector detail'); },
        appDetail: async id => {
          localKitFixture.appDetailReads.push(id);
          const app = localKitFixture.items.find(item => item.release_id === id);
          return { kind: 'local_kit', app, local_kit: { source_id: app.local_install.source_id, installer: 'desktop_legacy', tools: [{name: 'declared_search', description: 'Declared by Home', input_schema: {type: 'object'}}], install_manifest: {name: app.local_install.source_id, version: '1.0'}, bundle: localKitFixture.noBundle ? null : { download_url: 'v1/local-kit-bundles/' + id + '/' + 'a'.repeat(64), sha256: 'a'.repeat(64), size_bytes: 100 } } };
        },
      },
    };
    fixtureApp.api.town = async query => {
      localKitFixture.townCalls.push(query);
      const kit = { id: 'remote-kit', name: 'Remote Kit', kind: 'kit', description: 'Remote catalog fixture' };
      return { ok: true, data: query.kind === 'kit' ? kit : { kits: [kit] }, fetchedAt: '' };
    };
    fixtureApp.api.deleteKit = async name => { localKitFixture.installed = false; return { deleted: true, name }; };
    fixtureApp.api.prepareKit = async (id, releaseId) => {
      localKitFixture.prepared.push({id, releaseId});
      return { ticket: 'fixture', name: 'local-kit', version: '1.0', tools: 0, environment: [] };
    };
    fixtureApp.api.discardKit = async () => {};
    fixtureApp.openClientSettings();
  });
  const localSettings = localPage.locator('#client-settings-dialog');
  await localSettings.getByRole('tab', { name: '应用', exact: true }).click();
  await localSettings.getByRole('button', { name: '查看 Local Kit 详情', exact: true }).click();
  assert.equal(await localPage.evaluate(() => localKitFixture.detailReads), 0, 'Opening local Kit details never fetches a Home connector');
  assert.deepEqual(await localPage.evaluate(() => localKitFixture.appDetailReads), ['Local Kit']);
  await localSettings.getByRole('button', { name: '包含 1 个工具', exact: true }).click();
  await localSettings.getByText('declared_search', { exact: true }).waitFor();
  const beforeFocus = await localPage.evaluate(() => localKitFixture.catalogReads);
  await localPage.evaluate(() => window.dispatchEvent(new Event('focus')));
  await localSettings.getByText(`Catalog revision ${beforeFocus + 1}`, { exact: true }).waitFor();
  assert.equal(await localPage.evaluate(() => localKitFixture.detailReads), 0, 'Focusing local Kit details must not fetch a Home connector');
  assert.equal(await localSettings.getByRole('alert').count(), 0);

  await localPage.evaluate(() => { localKitFixture.failLocal = true; window.dispatchEvent(new Event('focus')); });
  await localSettings.getByRole('alert').filter({ hasText: '无法读取本机 Kit' }).waitFor();
  assert(await localSettings.getByRole('button', { name: '安装', exact: true }).isDisabled(), 'Failed local inventory cannot be treated as an empty directory');
  assert.equal(await localSettings.getByText('正在读取本机状态…', { exact: true }).count(), 0, 'A failed read must not be presented as still loading');
  const beforeRetry = await localPage.evaluate(() => localKitFixture.localReads);
  await localPage.evaluate(() => { localKitFixture.failLocal = false; });
  await localSettings.getByRole('button', { name: '重试', exact: true }).click();
  await localSettings.getByRole('alert').filter({ hasText: '无法读取本机 Kit' }).waitFor({ state: 'hidden' });
  await localPage.waitForFunction(() => document.querySelector('.connector-local-detail .connector-detail-actions button')?.disabled === false);
  assert((await localPage.evaluate(() => localKitFixture.localReads)) > beforeRetry, 'Retry reads local inventory again');
  assert(await localSettings.getByRole('button', { name: '安装', exact: true }).isEnabled(), 'Successful retry restores installation without leaving details');
  await localPage.evaluate(() => { localKitFixture.noBundle = true; window.dispatchEvent(new Event('focus')); });
  await localSettings.getByText('此 Kit 暂无可用的安装包。', { exact: true }).waitFor();
  assert(await localSettings.getByRole('button', { name: '安装', exact: true }).isDisabled());
  await localPage.evaluate(() => { localKitFixture.noBundle = false; window.dispatchEvent(new Event('focus')); });
  await localPage.waitForFunction(() => document.querySelector('.connector-local-detail .connector-detail-actions button')?.disabled === false);
  await localSettings.getByRole('button', { name: '安装', exact: true }).click();
  await localPage.getByRole('dialog', { name: '安装 local-kit', exact: true }).waitFor();
  assert.deepEqual(await localPage.evaluate(() => localKitFixture.prepared), [{ id: 'local-kit', releaseId: 'Local Kit' }]);
  await localPage.getByRole('button', { name: '取消 Kit 安装', exact: true }).click();
  await localSettings.getByRole('button', { name: '返回应用', exact: true }).click();

  for (const name of ['Blocked Kit', 'Unavailable Kit']) {
    const card = localSettings.locator('.connector-card').filter({ has: localPage.getByText(name, { exact: true }) });
    await card.waitFor();
    assert.equal(await card.locator('button:not(:disabled)').count(), 0, `${name} history must not enable installation`);
  }
  await localSettings.getByRole('button', { name: '查看 Used Kit 详情', exact: true }).click();
  assert(await localSettings.getByRole('button', { name: '安装', exact: true }).isEnabled());
  const beforeDisable = await localPage.evaluate(() => localKitFixture.catalogReads);
  await localPage.evaluate(() => { localKitFixture.enabled = false; window.dispatchEvent(new Event('focus')); });
  await localSettings.getByText(`Catalog revision ${beforeDisable + 1}`, { exact: true }).waitFor();
  assert(await localSettings.getByRole('button', { name: '安装', exact: true }).isDisabled(), 'A disabled catalog also blocks installation in an already-open used Kit detail');
  const beforeBlocked = await localPage.evaluate(() => localKitFixture.catalogReads);
  await localPage.evaluate(() => { localKitFixture.enabled = true; localKitFixture.usedAvailability = 'blocked'; window.dispatchEvent(new Event('focus')); });
  await localSettings.getByText(`Catalog revision ${beforeBlocked + 1}`, { exact: true }).waitFor();
  assert(await localSettings.getByRole('button', { name: '安装', exact: true }).isDisabled(), 'A newly blocked Kit cannot be installed through a detail opened while it was listed');
  await localPage.evaluate(() => { localKitFixture.enabled = false; });
  await localSettings.getByRole('button', { name: '返回应用', exact: true }).click();
  await localSettings.getByRole('button', { name: '刷新', exact: true }).waitFor();
  assert.equal(await localSettings.locator('button:not(:disabled)').filter({ hasText: /^安装$/ }).count(), 0, 'Disabled catalog has no active install buttons, including used history');
  assert.deepEqual(await localPage.evaluate(() => localKitFixture.prepared), [{ id: 'local-kit', releaseId: 'Local Kit' }], 'Blocked and disabled entries never reach install preparation');
  assert.equal(await localPage.evaluate(() => localKitFixture.detailReads), 0, 'Local recovery and catalog changes stay outside Home connector detail APIs');
  const previousView = await localPage.evaluate(() => fixtureApp.view);
  await localPage.evaluate(() => { localKitFixture.enabled = true; localKitFixture.installed = true; window.dispatchEvent(new Event('focus')); });
  await localSettings.getByRole('button', { name: '查看 Local Kit 详情', exact: true }).click();
  await localSettings.getByText('此 Kit 未声明工具。', { exact: true }).waitFor();
  assert.equal(await localSettings.getByRole('button', { name: '包含 0 个工具', exact: true }).count(), 0);
  assert.equal(await localSettings.getByRole('button', { name: '查看本机 Kit', exact: true }).count(), 0, 'Local details do not redirect into the old tool library');
  assert.equal(await localPage.evaluate(() => fixtureApp.view), previousView);
  await localSettings.getByText('已安装到本机', { exact: true }).waitFor();
  await localPage.evaluate(() => { localKitFixture.tools = [{name: 'local_search', description: 'Installed tool'}]; window.dispatchEvent(new Event('focus')); });
  await localSettings.getByRole('button', { name: '包含 1 个工具', exact: true }).click();
  await localSettings.getByText('local_search', { exact: true }).waitFor();
  assert.equal(await localSettings.getByText('declared_search', { exact: true }).count(), 0, 'Installed details show the actual local tools');
  await localPage.setViewportSize({width:1280,height:860});
  await localSettings.screenshot({path:'output/playwright/connectors-local-inline.png'});
  await localPage.setViewportSize({width:720,height:720});
  assert(await localSettings.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await localSettings.screenshot({path:'output/playwright/connectors-local-inline-narrow.png'});
  await localSettings.getByRole('button', { name: '卸载本机 Kit', exact: true }).click();
  await localPage.getByRole('dialog', { name: '删除本机 Kit', exact: true }).getByRole('button', { name: '删除本机 Kit', exact: true }).click();
  await localSettings.getByRole('button', { name: '安装', exact: true }).waitFor();
  assert.equal(await localPage.evaluate(() => localKitFixture.installed), false);
  assert.deepEqual(await localPage.evaluate(() => localKitFixture.townCalls), [], 'Deleting a local Kit does not reload Grove');
  assert(await localSettings.isVisible(), 'Uninstall remains inside settings');
  assert.equal(await localPage.evaluate(() => fixtureApp.view), previousView);
  assert.deepEqual(errors, []);
  await localPage.setViewportSize({width:1280,height:860});
  await localPage.getByText(/local-kit 已删除/).waitFor({ state: 'hidden' });
  await localPage.evaluate(() => {
    const { api } = fixtureApp;
    const installed = [
      { name: 'notes', directory: '/local/notes', version: '2.1', installSource: { sourceId: 'notes', releaseId: 'new' } },
      { name: 'Manual', directory: '/local/manual', version: '1.0' },
      { name: 'Private', directory: '/local/private', version: '1.2' },
    ].map(kit => ({ ...kit, description: '', tools: ['read','edit'].map(action => ({name:kit.name+'_'+action,description:action,enabled:true})) }));
    api.localKits = async () => ({ directory: '/local', kits: installed });
    api.home.connectors.catalog = async ({ q }) => {
      const items = ['old', 'new', 'Manual'].map(id => ({
        name: id === 'Manual' ? id : 'Notes app', kit_id: id, release_id: id,
        local_install: {kind: 'town', source_id: id === 'Manual' ? id : 'notes'},
        runtimes: ['local'], availability: 'listed', installation_ids: [],
      }));
      localKitFixture.items = q ? [] : items;
      return { enabled: true, items: localKitFixture.items };
    };
    const access = {
      kit: installed.map(kit => ({ ...kit, kind: 'kit', available: true, choice: {id: kit.name, revision: 1, enabled: false} })),
      custom: [],
    };
    window.toggled = [];
    api.localToolPermissions = async kind => {
      localKitFixture.permissionReads = (localKitFixture.permissionReads ?? 0) + 1;
      return structuredClone({being:'测试伙伴',items:access[kind]});
    };
    window.toolChanges = [];
    api.setLocalToolEnabled = async (kind,id,revision,enabled,names) => {
      const item = access[kind].find(row => row.choice.id === id && row.choice.revision === revision);
      if (names) {
        if (localKitFixture.failSave) throw new Error('save failed');
        if (!item.choice.enabled) throw new Error('app is off');
        for (const name of names) item.tools.find(tool => tool.name === name).enabled = enabled;
        toolChanges.push({ id, enabled, names });
        item.choice.revision++;
      } else {
        item.choice = {id,revision:revision+1,enabled};
        toggled.push(id);
      }
      return api.localToolPermissions(kind);
    };
    window.addCustom = () => access.custom.push({kind:'custom',name:'Custom search',tools:[],available:true,choice:{id:'search',revision:1,enabled:false}});
  });
  const back = localSettings.getByRole('button', { name: '返回应用', exact: true });
  await back.click();
  await localSettings.getByRole('radio', {name:'本地',exact:true}).click();
  const added = localSettings.getByRole('heading', {name:'已添加（3）'});
  await added.waitFor();
  assert.equal(await localSettings.locator('.connector-card').count(), 3);
  assert.equal(await localSettings.getByText(/已安装的 Kit|自定义工具/).count(), 0);
  await localSettings.screenshot({ path: 'test-results/local-apps-added.png', animations: 'disabled' });
  for (const name of ['Notes app', 'Manual', 'Private']) {
    await localSettings.getByRole('button',{name:'查看 '+name+' 详情',exact:true}).click();
    const panel = localSettings.locator('.connector-local-detail');
    await panel.getByRole('heading', { name: '应用权限', exact: true }).waitFor();
    const toggle = panel.getByRole('switch', { name: /允许 测试伙伴 使用此应用/ });
    await toggle.waitFor();
    assert.equal(await panel.getByRole('switch').count(), 1);
    await panel.getByText(/仅可在本机使用已启用的工具/).waitFor();
    const reads = await localPage.evaluate(() => localKitFixture.permissionReads);
    await panel.getByRole('button', { name: '刷新应用权限' }).click();
    await localPage.waitForFunction(before => localKitFixture.permissionReads > before, reads);
    assert.equal(await toggle.isChecked(), false);
    await panel.getByRole('button', { name: '已启用 2/2 个' }).click();
    const toolSwitches = panel.locator('.connector-tools').getByRole('switch');
    assert.equal(await toolSwitches.count(), 2);
    assert(await toolSwitches.first().isDisabled());
    const all = panel.getByRole('button', { name: '全部开启' });
    assert.equal(await all.count(), 0);
    await toggle.click();
    await panel.locator('.connector-tool input:enabled').first().waitFor();
    const edit = toolSwitches.last();
    if (name === 'Notes app') {
      assert.equal(await localPage.evaluate(() => localKitFixture.appDetailReads.at(-1)), 'new');
      await localPage.evaluate(() => { localKitFixture.failSave = true; });
      await edit.click();
      await panel.getByRole('alert').waitFor();
      assert(await edit.isChecked());
      await localPage.evaluate(() => { localKitFixture.failSave = false; });
    }
    await edit.click();
    await panel.getByText('已启用 1/2 个').waitFor();
    assert(await toolSwitches.first().isChecked());
    assert(!await edit.isChecked());
    if (name === 'Notes app') {
      await localSettings.screenshot({ path: 'test-results/local-apps-permission.png', animations: 'disabled' });
      await toggle.click();
      await all.waitFor({state:'hidden'});
      assert(await edit.isDisabled());
      await toggle.click();
      await all.waitFor();
      assert(!await edit.isChecked());
      const dialog = localPage.getByRole('dialog', {name:'开启本地工具'});
      await edit.click();
      await dialog.getByRole('button', {name:'取消'}).click();
      assert(!await edit.isChecked());
      await edit.click();
      await dialog.getByRole('button', {name:'确认开启'}).click();
      await panel.getByText('已启用 2/2 个').waitFor();
      await edit.click();
      await panel.getByText('已启用 1/2 个').waitFor();
      await toolSwitches.first().click();
      await panel.getByText('已启用 0/2 个').waitFor();
      await panel.getByRole('searchbox').fill('read');
      assert.equal(await toolSwitches.count(), 1);
      await all.click();
      await dialog.getByText(/剩余的 2 个工具/).waitFor();
      await dialog.getByRole('button', {name:'确认开启'}).click();
      await panel.getByText('已启用 2/2 个').waitFor();
      assert.deepEqual(await localPage.evaluate(() => toolChanges.at(-1)),
        {id:'notes', enabled:true, names:['notes_read','notes_edit']});
      assert.equal(await localPage.evaluate(() => toolChanges.length),5);
    }
    await back.click();
    await added.waitFor();
  }
  assert.deepEqual(await localPage.evaluate(() => toggled), ['notes','notes','notes','Manual','Private']);
  await localPage.evaluate(() => addCustom());
  await localSettings.getByRole('radio',{name:'云端',exact:true}).click();
  assert.equal(await localSettings.locator('.connector-card').count(), 0);
  await localSettings.getByRole('radio',{name:'本地',exact:true}).click();
  await localSettings.getByText('Custom search',{exact:true}).click();
  await localSettings.getByRole('switch').click();
  await localPage.waitForFunction(() => toggled.at(-1) === 'search');
  const search = localSettings.getByRole('textbox',{name:'搜索应用'});
  await search.fill('Private_read');
  await search.press('Enter');
  await localSettings.getByRole('heading',{name:'已添加（1）'}).waitFor();
  assert.equal(await localSettings.locator('.connector-card').count(), 1);
  assert.deepEqual(errors, []);
  console.log('PASS: one card per installation, matching release, manual and unlisted permissions, custom access and search.');
  console.log('PASS: local focus isolation, local inventory failure/retry, blocked history and disabled catalog installation guards.');
} finally {
  await browser?.close();
  server.kill();
}
