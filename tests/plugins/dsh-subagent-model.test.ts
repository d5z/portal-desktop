import { Context } from '@deepseek-ai/cordis';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { stringify } from 'smol-toml';
import { resolveSubagentModel } from '../../desktop/main/plugins/dsh/subagent-model';
import { inspectBeingModel, resolvePluginModel } from '../../desktop/main/plugins/dsh/being-model';
import { installModelServices } from '../../desktop/main/plugins/dsh/model-services';
import { parseConnection, type Connection } from '../../desktop/main/chat/connection';
import { defaultSubagentModel } from '../../desktop/shared/subagent/model';
import type { Settings } from '../../desktop/shared/types';
import type { TownDshHostServices } from '../../plugins/sdk/dsh';
const directories: string[] = [];
afterEach(async () => { vi.unstubAllGlobals(); vi.restoreAllMocks(); await Promise.all(directories.splice(0).map(p => rm(p, { recursive: true, force: true }))); });
async function fixture(model?: Record<string, unknown>, enabled = true) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-subagent-')); directories.push(dir);
  if (model) await writeFile(path.join(dir, 'desktop-portal.toml'), stringify({ subagent: { enabled, model } }));
  return dir;
}
it('uses the existing custom subagent endpoint/key for independent streaming and reflects model changes', async () => {
  const dir = await fixture({ provider:'portal-custom', model:'vision-local', api:'openai-completions', base_url:'http://127.0.0.1:8888/v1/', api_key:'fixture-secret' });
  const model = await resolveSubagentModel(dir, {} as Settings, {});
  expect(model.compatibility.supported).toBe(true);
  expect(JSON.stringify(model.compatibility)).not.toContain('fixture-secret');
  expect(model.services?.baseUrl).toBe('http://127.0.0.1:8888/v1');
  const fetcher = vi.fn(async (_url: string, _init: RequestInit) => new Response('data: {"choices":[{"delta":{"content":"可用"}}]}\n\ndata: [DONE]\n'));
  vi.stubGlobal('fetch', fetcher);
  const ctx = new Context();
  try {
    await installModelServices(ctx, model.services!, dir, () => model.compatibility);
    const llm = ctx.get('llm') as TownDshHostServices['llm'];
    expect(llm.listModels('openai-compatible')).toEqual([{id:'vision-local',name:'vision-local'}]);
    const events = [];
    for await (const event of llm.stream({provider:'openai-compatible',model:'vision-local',system:'plugin only',messages:[{role:'user',content:[{type:'text',text:'hello'}]}]})) events.push(event);
    expect(events).toEqual([{type:'text-delta',index:0,text:'可用'}]);
    expect(fetcher.mock.calls[0][0]).toBe('http://127.0.0.1:8888/v1/chat/completions');
    const init = (fetcher.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.headers).toMatchObject({authorization:'Bearer fixture-secret'});
    expect(new Headers(init.headers).has('X-Env')).toBe(false);
    expect(JSON.parse(init.body as string).messages[0]).toEqual({role:'system',content:'plugin only'});
    model.services!.model='changed';
    expect(ctx.get('agentDefaultModel').currentSelection().model).toBe('changed');
    const notice=vi.spyOn(process as { send(message: unknown): boolean },'send').mockImplementation(()=>true);
    model.compatibility={supported:false,message:'subagent 已停用'};
    expect(llm.listProviders()).toEqual([]);
    await expect(async()=>{for await(const _ of llm.stream({provider:'openai-compatible',model:'changed',messages:[]})) {}}).rejects.toThrow('subagent 已停用');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(notice).toHaveBeenCalledWith({type:'model-unavailable'});
    notice.mockRestore();
  } finally { await ctx.fiber.dispose(); }
});
it.each([
  ['pre', 'loom', 'pre'],
  ['cn', 'loom', 'cn'],
  ['cn', undefined, 'cn'],
  ['cn', 'custom', null],
] as const)('selects the %s Heart header for model source %s at the same gateway URL', async (env, source, header) => {
  vi.stubGlobal('PORTAL_DESKTOP_ENVIRONMENT', env);
  vi.resetModules();
  const { resolveSubagentModel } = await import('../../desktop/main/plugins/dsh/subagent-model');
  const { parseConnection } = await import('../../desktop/main/chat/connection');
  const host = env === 'cn' ? 'api.beings.global' : 'echo.beings.town';
  const connection = parseConnection(`https://${host}/Heart_${env}/?token=fixture-${env}&secret=relay`);
  const dir = await fixture();
  await writeFile(path.join(dir, 'desktop-portal.toml'), stringify({ subagent: {
    ...(source && { model_source: source }),
    inherited_from: connection.endpoint,
    model: { ...defaultSubagentModel(connection.being), api_key: connection.token },
  } }));
  const settings = { endpoint: connection.endpoint, being: connection.being } as Settings;
  const { services } = await resolveSubagentModel(dir, settings, {}, connection);
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('data: [DONE]\n\n'));
  vi.stubGlobal('fetch', fetcher);
  const ctx = new Context();
  try {
    await installModelServices(ctx, services!, dir);
    const llm = ctx.get('llm') as TownDshHostServices['llm'];
    for await (const _ of llm.stream({ provider: services!.provider, model: services!.model, messages: [] })) {}
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe(`https://101.132.86.87/llm/Heart_${env}/v1/chat/completions`);
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' });
    const headers = new Headers(init?.headers);
    expect(headers.get('authorization')).toBe(`Bearer fixture-${env}`);
    expect(headers.get('X-Env')).toBe(header);
    expect(JSON.parse(String(init?.body)).model).toBe(header === 'cn' ? 'default' : services!.model);
  } finally {
    await ctx.fiber.dispose();
    vi.resetModules();
  }
});
it('omits the model on the wire for the authorized PRE gateway default', async () => {
  const connection = parseConnection('https://example.org/alice/?token=fixture');
  const settings = { endpoint: connection.endpoint, being: connection.being } as Settings;
  const dir = await fixture();
  const save = (source: string, model: string) => writeFile(path.join(dir, 'desktop-portal.toml'), stringify({ subagent: {
    model_source: source, inherited_from: connection.endpoint,
    model: { ...defaultSubagentModel(connection.being), model, api_key: connection.token },
  } }));
  const resolve = () => resolveSubagentModel(dir, settings, {}, connection);
  await save('custom', '');
  expect((await resolve()).services).toBeUndefined();
  await save('loom', ' ');
  expect((await resolve()).services).toBeUndefined();
  await save('loom', '');
  expect((await resolveSubagentModel(dir, settings, {})).services).toBeUndefined();
  const { services, compatibility } = await resolve();
  expect(compatibility.supported).toBe(true);
  expect(compatibility.message).toContain('网关默认模型');
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('data: [DONE]\n\n'));
  vi.stubGlobal('fetch', fetcher);
  const ctx = new Context();
  try {
    await installModelServices(ctx, services!, dir, () => compatibility);
    const llm = ctx.get('llm') as TownDshHostServices['llm'];
    const selected = ctx.get('agentDefaultModel').currentSelection();
    expect(selected.model).toBe('');
    expect(llm.listModels(selected.provider)).toEqual([{ id: '', name: '网关默认模型' }]);
    for await (const _ of llm.stream({ ...selected, messages: [] })) {}
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).not.toHaveProperty('model');
  } finally {
    await ctx.fiber.dispose();
  }
});
it.each(['anthropic-messages','openai-responses','google-generative-ai'])('explicitly rejects unsupported %s rather than calling the wrong API', async api => {
  const dir=await fixture({provider:'portal-custom',model:'test',api,base_url:'https://example.test/v1',api_key:'secret'});
  const result=await resolveSubagentModel(dir,{} as Settings,{});
  expect(result.compatibility.supported).toBe(false); expect(result.compatibility.message).toContain(api); expect(result.services).toBeUndefined();
});
it('does not reuse a disabled model and allows local APIs without a key',async()=>{
  const model={provider:'portal-custom',model:'local',api:'openai-completions',base_url:'http://localhost:11434/v1'};
  expect((await resolveSubagentModel(await fixture(model,false),{} as Settings,{})).compatibility.message).toContain('已停用');
  expect((await resolveSubagentModel(await fixture(model),{} as Settings,{})).compatibility.supported).toBe(true);
  expect((await resolveSubagentModel(await fixture(),{} as Settings,{})).compatibility.message).toContain('尚未配置');
});
it('uses the configured Portal file and provider-specific environment key without exposing it in status',async()=>{
  const dir=await fixture({provider:'openrouter',model:'vendor/model'});
  const result=await resolveSubagentModel('/unused',{portalConfigPath:path.join(dir,'desktop-portal.toml')} as Settings,{OPENROUTER_API_KEY:'test-secret'});
  expect(result.services).toMatchObject({baseUrl:'https://openrouter.ai/api/v1',apiKey:'test-secret'});
  expect(JSON.stringify(result.compatibility)).not.toContain('test-secret');
  expect((await resolveSubagentModel(dir,{} as Settings,{})).compatibility.message).toContain('OAuth');
});
it('reports Being contract incompatibility without creating a conversational turn',async()=>{
  const request=vi.fn(async(_input: Request)=>Response.json({model:'being-current'}));
  expect((await inspectBeingModel(false,request)).supported).toBe(false); expect(request).not.toHaveBeenCalled();
  expect((await inspectBeingModel(true,request)).message).toContain('尚不支持插件独立生成');
  expect(request).toHaveBeenCalledTimes(1); expect(request.mock.calls[0][0].method).toBe('GET');
  expect(request.mock.calls[0][0].url).toBe('beings://chat/api/llm/config');
});

it('checks Being before reading the fallback configuration and reports the selected source',async()=>{
  const dir=await fixture();
  const request=vi.fn(async()=>{
    await writeFile(path.join(dir,'desktop-portal.toml'),stringify({subagent:{enabled:true,model:{provider:'portal-custom',api:'openai-completions',model:'fallback-after-being',base_url:'http://localhost:1234/v1'}}}));
    return Response.json({model:'being-first'});
  });
  const resolved=await resolvePluginModel(dir,{} as Settings,true,request);
  expect(request).toHaveBeenCalledTimes(1);
  expect(resolved.services?.model).toBe('fallback-after-being');
  expect(resolved.compatibility.supported).toBe(true);
  expect(resolved.compatibility.message).toMatch(/being-first.*已回退到 subagent.*fallback-after-being/);
});
it('explains both unavailable sources when Being lookup fails and subagent is absent',async()=>{
  const result=await resolvePluginModel(await fixture(),{} as Settings,true,async()=>new Response(null,{status:503}));
  expect(result.compatibility.supported).toBe(false);
  expect(result.compatibility.message).toContain('HTTP 503');
  expect(result.compatibility.message).toContain('尚未配置 subagent');
  expect(result.services).toBeUndefined();
});

it('never uses a provider environment key with a keyless custom endpoint', async () => {
  const dir = await fixture({ provider: 'portal-custom', model: 'local', api: 'openai-completions', base_url: 'http://localhost:11434/v1' });
  const result = await resolveSubagentModel(dir, {} as Settings, { OPENAI_API_KEY: 'other-provider' });
  expect(result.services?.apiKey).toBe('');
});

it('does not use a model saved for a different Being', async () => {
  const dir = await fixture();
  await writeFile(path.join(dir, 'desktop-portal.toml'), stringify({ subagent: {
    inherited_from: 'https://example.org/alice',
    model: { provider: 'openai', model: 'private', api_key: 'alice-only' },
  } }));
  const result = await resolveSubagentModel(dir, { endpoint: 'https://example.org/bob' } as Settings);
  expect(result.compatibility.supported).toBe(false);
  expect(result.services).toBeUndefined();
});

it('requires the active Loom authorization for a saved gateway but preserves independent custom models', async () => {
  const dir = await fixture();
  const file = path.join(dir, 'desktop-portal.toml');
  const alice = { ...parseConnection('https://example.org/alice/?token=original'), homeAccountId: 'account', authMode: 'loom_token' as const };
  const settings = { endpoint: alice.endpoint, being: alice.being } as Settings;
  const saveGateway = (token: string) => writeFile(file, stringify({ subagent: {
    model_source: 'loom', inherited_from: alice.endpoint,
    model: { ...defaultSubagentModel(alice.being), api_key: token },
  } }));
  await saveGateway(alice.token);
  let connection: Connection = alice;
  const resolve = () => resolvePluginModel(dir, settings, true, async () => Response.json({ model: 'being' }), () => connection);
  expect((await resolve()).services?.apiKey).toBe(alice.token);
  connection = { ...alice, authMode: 'relay_header', token: '', relaySecret: 'relay' };
  const relay = await resolve();
  expect(relay.services).toBeUndefined();
  expect(relay.compatibility.message).toContain('当前连接未授权此 Loom 网关');
  connection = { ...alice, token: 'rotated' };
  expect((await resolve()).services).toBeUndefined();
  await saveGateway(connection.token);
  expect((await resolve()).services?.apiKey).toBe('rotated');
  connection = { ...alice, authMode: 'relay_header', token: '', relaySecret: 'relay' };
  await writeFile(file, stringify({ subagent: { model_source: 'custom', inherited_from: alice.endpoint,
    model: { provider: 'openai', model: 'own', api_key: 'independent' } } }));
  expect((await resolve()).services?.apiKey).toBe('independent');
});

it('discards a model lookup when authorization changes at the same endpoint', async () => {
  const dir = await fixture({ provider: 'openai', model: 'private', api_key: 'previous' });
  let connection = parseConnection('https://example.org/alice/?token=original');
  const result = await resolvePluginModel(dir, {endpoint:connection.endpoint} as Settings, true, async () => {
    connection = { ...connection, token: 'rotated' };
    return Response.json({model:'being'});
  }, () => connection);
  expect(result.services).toBeUndefined();
});
