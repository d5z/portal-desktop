import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { build } from '../../scripts/renderer-build.mjs';

const bundle = await build({
  stdin: {
    contents: `
      import { StrictMode } from 'react';
      import { createRoot } from 'react-dom/client';
      import { SubagentModelSettings } from './desktop/renderer/app/components/model-settings';
      import './desktop/renderer/app/styles.scss';
      const snapshot = { settings: { endpoint: 'https://being.test/one', hasToken: true } };
      const profiles = [{
        id:'primary', name:'First', isDefault:true, selfHosted:false, provider:'portal-custom',
        model:'alpha', base_url:'https://sample.test/v1/', api:'openai-completions',
        api_key_configured:true, thinking:'medium'
      }];
      window.saves = [];
      window.refreshes = [];
      window.requests = [];
      window.fetch = async (target, init) => {
        const url = new URL(target);
        window.requests.push([url.href, init.headers.get('X-Portal-Being-Endpoint')]);
        if (url.pathname === '/api/llm/config') return Response.json({
          provider:'custom', model:'primary', presets:[
            {provider:'self-hosted', model:'from-preset', base_url:'https://private.test', api_key:'never-copy'},
            {provider:'openai', model:'unrelated'},
          ]
        });
        if (url.pathname === '/api/llm/routes') return Response.json({routes:[{id:'self-hosted'}]});
        if (url.searchParams.get('route') === 'self-hosted') {
          return Response.json({models:[{id:'from-preset'}, {id:'from-route'}]});
        }
        return new Response(null,{status:404});
      };
      const app = {
        modelSettingsTarget:'subagent', hasToken:true, snapshot,
        applySnapshot: (_, reload) => window.refreshes.push(reload),
        api: {
          subagentStatus:async () => ({ready:true,health:'ok'}),
          subagentConfig:async () => {
            const current = profiles.find(p => p.isDefault);
            return {...current, profiles:[...profiles], max_concurrent:3, inherit_model:current.selfHosted};
          },
          save:async (input) => {
            window.saves.push(input);
            const {action,id,name} = input.subagentProfile;
            const index = profiles.findIndex(p => p.id === id);
            if (action === 'remove') profiles.splice(index,1);
            else if (action === 'default') {
              for (const profile of profiles) profile.isDefault = profile.id === id;
            } else {
              const model = input.subagentSetup || {
                provider:'portal-custom', model:input.subagentSelfHostedModel,
                thinking:input.subagentDefaultThinking
              };
              if (model.model === 'rejected') throw Error('Verification rejected');
              const {api_key, ...fields} = model;
              profiles[index < 0 ? profiles.length : index] = {
                ...fields, id:id || fields.model, name, selfHosted:input.subagentInherit,
                api_key_configured:true, isDefault:!!profiles[index]?.isDefault
              };
            }
            return snapshot;
          }
        }
      };
      createRoot(document.getElementById('root')).render(<StrictMode><SubagentModelSettings app={app}/></StrictMode>);
    `,
    loader: 'tsx',
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  outdir: 'fixture',
  format: 'iife',
  jsx: 'automatic',
  platform: 'browser',
});

const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 760 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('http://fixture.test/', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' }),
  );
  await page.goto('http://fixture.test/');
  for (const file of bundle.outputFiles) {
    if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text });
    if (file.path.endsWith('.js')) await page.addScriptTag({ content: file.text });
  }

  const endpoint = 'https://being.test/one';
  const button = (scope, name) => scope.getByRole('button', { name, exact: true });
  const row = (name) => page.getByRole('listitem', { name, exact: true });
  const latest = () => page.evaluate(() => window.saves.at(-1));
  const add = button(page, '添加模型');
  const submit = button(page, '验证并保存');
  const source = page.locator('#subagent-source');
  const model = page.locator('#subagent-custom-model');
  const key = page.locator('#subagent-custom-key');
  const url = page.locator('#subagent-custom-url');

  await row('First').waitFor();
  assert.equal(await button(row('First'), '删除').count(), 0);
  await add.click();
  const catalog = page.locator('#subagent-self-hosted-model');
  await catalog.locator('option[value="from-route"]').waitFor({ state: 'attached' });
  assert.deepEqual(await catalog.locator('option').allTextContents(), [
    'glm5.3flash',
    'from-preset',
    'from-route',
  ]);
  await catalog.selectOption('from-route');
  await page.locator('#subagent-profile-name').fill('Hosted');
  assert.equal(await page.locator('#subagent-concurrency').count(), 0);
  await submit.click();
  await row('Hosted').waitFor();
  const hosted = await latest();
  assert.deepEqual(hosted.subagentProfile, { action: 'add', name: 'Hosted', endpoint });
  assert.equal(hosted.subagentInherit, true);
  assert.equal(hosted.subagentSelfHostedModel, 'from-route');
  assert.equal(hosted.subagentSetup, undefined);
  assert.equal(hosted.subagentConcurrency, undefined);
  assert.doesNotMatch(JSON.stringify(hosted), /private\.test|never-copy/);
  await page.locator('#subagent-add-model:focus').waitFor();

  await button(row('Hosted'), '设为默认').click();
  await button(row('First'), '设为默认').waitFor();
  assert.deepEqual((await latest()).subagentProfile, {
    action: 'default',
    id: 'from-route',
    name: 'Hosted',
    endpoint,
  });
  assert.equal((await latest()).subagentSelfHostedModel, 'from-route');
  await button(row('Hosted'), '编辑').click();
  assert.equal(await submit.isDisabled(), true);
  await source.selectOption('custom');
  assert.equal(await url.inputValue(), '');
  assert.equal(await key.inputValue(), '');
  await button(page, '取消').click();

  await add.click();
  await source.selectOption('custom');
  await page.locator('#subagent-saved-endpoint').selectOption({ index: 1 });
  assert.equal(await url.inputValue(), 'https://sample.test/v1/');
  assert.equal(await key.inputValue(), '');
  await model.fill('rejected');
  await submit.click();
  await page.getByRole('alert').filter({ hasText: 'Verification rejected' }).waitFor();
  assert.equal(await model.inputValue(), 'rejected');
  await model.fill('beta');
  await submit.click();
  await row('beta').waitFor();
  await page.locator('#subagent-model-panel').evaluate((el) => {
    el.style.flexBasis = '240px';
  });
  assert.ok(await page.getByRole('tablist').evaluate((el) => el.clientHeight >= 28));
  assert.ok(await page.getByRole('tabpanel').evaluate((el) => el.scrollWidth <= el.clientWidth));
  const added = await latest();
  assert.deepEqual(added.subagentSetup, {
    provider: 'portal-custom',
    base_url: 'https://sample.test/v1/',
    model: 'beta',
    api: 'openai-completions',
    api_key: '',
    thinking: 'medium',
  });
  assert.deepEqual(added.subagentProfile, { action: 'add', endpoint, name: 'beta' });

  await button(row('beta'), '编辑').click();
  assert.equal(await submit.isDisabled(), true);
  await key.fill('old-destination');
  await url.fill('https://other.test/v1');
  assert.equal(await key.inputValue(), '');
  await key.fill('new-destination');
  await model.fill('gamma');
  await submit.click();
  await row('gamma').waitFor();
  const edit = await latest();
  assert.deepEqual(edit.subagentProfile, { action: 'edit', id: 'beta', name: 'gamma', endpoint });
  assert.equal(edit.subagentSetup.api_key, 'new-destination');
  await button(row('gamma'), '设为默认').click();
  await button(row('Hosted'), '设为默认').waitFor();
  const changed = await latest();
  assert.deepEqual(changed.subagentProfile, {
    action: 'default',
    id: 'beta',
    name: 'gamma',
    endpoint,
  });
  assert.deepEqual(changed.subagentSetup, { ...edit.subagentSetup, api_key: '' });
  await button(row('gamma'), '编辑').click();
  assert.equal(await key.inputValue(), '');
  await page.locator('#subagent-custom-thinking').selectOption('high');
  await submit.click();
  await row('gamma').waitFor();
  assert.equal((await latest()).subagentSetup.thinking, 'high');
  assert.equal(await button(row('gamma'), '删除').count(), 0);

  await button(row('Hosted'), '删除').click();
  await button(row('Hosted'), '取消').click();
  await button(row('Hosted'), '删除').click();
  await button(row('Hosted'), '确认删除').click();
  await row('Hosted').waitFor({ state: 'detached' });
  const removed = await latest();
  assert.deepEqual(removed.subagentProfile, { action: 'remove', id: 'from-route', endpoint });
  assert.deepEqual(
    Object.keys(removed).filter((k) => k.startsWith('subagent')),
    ['subagentProfile'],
  );
  assert.ok((await page.evaluate(() => window.refreshes)).every((reload) => !reload));
  for (const [target, being] of await page.evaluate(() => window.requests)) {
    assert.ok(target.startsWith('beings://chat/api/llm/'), target);
    assert.equal(being, endpoint);
  }
  assert.deepEqual(errors, []);
  console.log(
    'PASS: self-hosted routes, saved keys, retries, profile edits, switching defaults and deleting models.',
  );
} finally {
  await browser.close();
}
