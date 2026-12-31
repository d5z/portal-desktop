// Two bundled engines, one disposable OS home and the same Being ID. Different
// loopback ports stand in for the two Heart hosts, using Portal's local Loom protocol.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { parse, stringify } from 'smol-toml';
import { c as pack } from 'tar';
import { WebSocketServer } from 'ws';

const home = await realpath(await mkdtemp(path.join(os.tmpdir(), 'portal-environments-')));
const runtime = path.resolve('resources/portal-runtime');
const engines = new Set();
const require = createRequire(import.meta.url);

async function desktop(channel) {
  const outfile = path.join(home, channel + '.cjs');
  const modules = ['app/profile', 'app/settings', 'chat/connection', 'kits/catalog', 'kits/install',
    'kits/runtime', 'portal/client-server', 'portal/config', 'portal/status', 'portal/supervisor'];
  await build({
    stdin: { resolveDir: process.cwd(), contents: modules.map(name => `export * from './desktop/main/${name}';`).join('\n') },
    define: { PORTAL_DESKTOP_ENVIRONMENT: JSON.stringify(channel) },
    bundle: true, platform: 'node', outfile,
  });
  return { channel, ...require(outfile) };
}

async function kitBundle() {
  const manifest = {
    name: 'isolation', version: '1', command: ['node', '{{KIT_HOME}}/fixture.mjs'],
    tools: [{ name: 'identify', description: 'Report the installed channel marker' }],
    provision: { env: [{ name: 'FIXTURE_CHANNEL', required: true }] },
  };
  await writeFile(path.join(home, 'manifest.json'), JSON.stringify(manifest));
  await writeFile(path.join(home, 'fixture.mjs'), `
    import { createInterface } from 'node:readline';
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method } = JSON.parse(line);
      if (id == null) continue;
      const result = method === 'tools/call'
        ? { content: [{ type: 'text', text: process.env.FIXTURE_CHANNEL }] }
        : { tools: [] };
      console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
    }
  `);
  const file = path.join(home, 'kit.tar.gz');
  await pack({ cwd: home, file, gzip: true }, ['manifest.json', 'fixture.mjs']);
  const archive = await readFile(file);
  const sha256 = createHash('sha256').update(archive).digest('hex');
  const releaseId = '20000000-0000-8000-8000-000000000001';
  return { archive, releaseId, sourceId: manifest.name, detail: {
    kind: 'local_kit', app: { release_id: releaseId, availability: 'listed', version: manifest.version },
    local_kit: { source_id: manifest.name, installer: 'desktop_legacy', install_manifest: manifest,
      bundle: { download_url: `v1/local-kit-bundles/${releaseId}/${sha256}`, size_bytes: archive.length, sha256 } },
  } };
}

async function launch(api, kit, override) {
  const { channel } = api;
  const profile = api.clientUserData(path.join(home, 'profiles'));
  const binary = path.resolve('resources', process.platform === 'win32' ? 'heart-portal.exe' : 'heart-portal');
  const { settings } = new api.SettingsStore(profile, {}, binary);
  const env = api.portalClientEnvironment(profile);
  const expected = path.join(home, channel === 'cn' ? '.heart-portal-cn' : '.heart-portal', 'kits');
  assert.equal(env.HEART_PORTAL_DEFAULT_KITS_DIR, expected);
  assert.equal(env.HEART_PORTAL_MODEL_ENV, channel);
  assert.equal(settings.permissionMode, 'supervised');
  assert.equal(settings.workspace, path.join(home, channel === 'cn' ? 'Being Workspace' : 'PRE Being Workspace'));
  await mkdir(profile, { recursive: true });
  await mkdir(settings.workspace, { recursive: true });
  settings.portalConfigPath = path.join(profile, override ? 'imported.toml' : 'desktop-portal.toml');
  const config = parse(api.portalConfig(settings));
  config.subagent.enabled = false;
  // A legacy TOML can omit the workspace. Later edits must supersede the
  // directory captured when Desktop prepared the service.
  delete config.workspace;
  if (override) {
    config.kits_dir = override;
    config.security.workspace_root = './imported-workspace';
    await mkdir(path.join(profile, 'imported-workspace'));
  }
  await writeFile(settings.portalConfigPath, stringify(config));
  assert.equal((await api.kitLocation(settings)).directory, override ?? expected);

  const marker = override ? 'custom' : channel;
  const installer = new api.KitInstaller(() => assert.fail('Unexpected network request'), await api.kitRuntime(profile, runtime, ''));
  const { ticket } = await installer.prepare(kit.sourceId, settings, kit);
  await installer.install({ ticket, environment: { FIXTURE_CHANNEL: marker } }, settings);
  assert.equal((await api.localKits(settings)).kits[0].installSource.releaseId, kit.releaseId);

  const relay = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/_relay' });
  const portal = new api.PortalSupervisor(profile);
  let commands;
  const stop = async () => {
    await portal.stop();
    for (const client of relay.clients) client.terminate();
    relay.close();
    await commands?.close();
    engines.delete(stop);
  };
  engines.add(stop);
  await once(relay, 'listening');
  const connection = api.parseConnection(`http://127.0.0.1:${relay.address().port}/same-being/?token=fixture`);
  const approvals = [];
  commands = new api.ClientCommandServer(env.HEART_PORTAL_CLIENT_FILE, () => connection.endpoint, {
    'security-mode': async () => JSON.stringify({ fullAccess: false, allowExec: true }),
    'security-approve': async ({ args }) => {
      const { tool } = JSON.parse(args);
      if (!['isolation_identify', 'portal_file_write', 'portal_exec'].includes(tool)) return 'deny';
      approvals.push(tool);
      return 'allow-once';
    },
  });
  await commands.start();
  const signal = AbortSignal.timeout(20000);
  const connected = once(relay, 'connection', { signal }).then(async ([socket]) => {
    const [hello] = await once(socket, 'message', { signal });
    assert.equal(JSON.parse(hello).being_id, connection.being);
    socket.send(JSON.stringify({ ok: true }));
    return socket;
  });
  const ready = portal.start(settings, connection, { HEART_PORTAL_RUNTIME_DIR: runtime })
    .then(() => portal.waitReady());
  const [socket] = await Promise.all([connected, ready]);
  const state = await api.readSubagentState(profile, portal.state.pid, settings.portalConfigPath, connection);
  assert.ok(state, `${channel} Portal must publish state for its profile and Heart`);
  let id = 0;
  async function call(name, args = {}) {
    socket.send(JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call',
      params: { name, arguments: args, _meta: { scene_id: 'same-scene' } } }));
    const signal = AbortSignal.timeout(15000);
    for (;;) {
      const [data] = await once(socket, 'message', { signal });
      const reply = JSON.parse(data);
      if (reply.id !== id) continue;
      assert.ok(reply.result && !reply.result.isError, `${channel} failed to call ${name}`);
      return reply.result.content[0].text;
    }
  }
  return {
    api, settings, state, stop,
    verify: async () => assert.equal(await call('isolation_identify'), marker),
    write: () => call('portal_file_write', { path: 'channel.txt', content: marker }),
    checkWorkspace: async () => {
      const command = `node -e "console.log(require('node:fs').readFileSync('channel.txt','utf8'))"`;
      assert.equal((await call('portal_exec', { command })).trim(), marker);
      assert.deepEqual(approvals.slice(-2), ['portal_file_write', 'portal_exec']);
    },
  };
}

try {
  for (const key of Object.keys(process.env)) {
    if (/^(HEART_PORTAL_|PORTAL_|https?_proxy$|all_proxy$)/i.test(key)) delete process.env[key];
  }
  Object.assign(process.env, { HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home });
  process.env.HEART_PORTAL_WORKSPACE = home;
  assert.equal(os.homedir(), home);
  const kit = await kitBundle();
  const pre = await launch(await desktop('pre'), kit);
  const cn = await launch(await desktop('cn'), kit);
  assert.notEqual(pre.state.state_dir, cn.state.state_dir);
  await Promise.all([pre.verify(), cn.verify()]);
  await Promise.all([pre.write(), cn.write()]);
  await Promise.all([pre.checkWorkspace(), cn.checkWorkspace()]);
  for (const [channel, client] of Object.entries({ pre, cn })) {
    assert.equal(await readFile(path.join(client.settings.workspace, 'channel.txt'), 'utf8'), channel);
  }

  await cn.stop();
  await cn.api.deleteLocalKit(cn.settings, 'isolation');
  assert.equal((await cn.api.localKits(cn.settings)).kits.length, 0);
  assert.equal((await pre.api.localKits(pre.settings)).kits.length, 1);
  const custom = await launch(cn.api, kit, path.join(home, 'custom kits'));
  await Promise.all([pre.verify(), custom.verify()]);
  await custom.write();
  await custom.checkWorkspace();
  const imported = path.join(path.dirname(custom.settings.portalConfigPath), 'imported-workspace');
  assert.equal(await readFile(path.join(imported, 'channel.txt'), 'utf8'), 'custom');
  assert.equal(await readFile(path.join(cn.settings.workspace, 'channel.txt'), 'utf8'), 'cn');
  console.log('PASS CN and PRE isolate Kit installs, tool calls, state and workspaces and honor explicit Kit and workspace paths');
} finally {
  await Promise.all([...engines].map(stop => stop()));
  await rm(home, { recursive: true, force: true, maxRetries: 10 });
}
