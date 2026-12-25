import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { c as archive } from 'tar';
import { expect, it, vi } from 'vitest';
import { CodexAdapter } from '../../desktop/main/agent-bridge/codex';
import { GeminiAdapter } from '../../desktop/main/agent-bridge/gemini';
import { workAgentInstallers } from '../../desktop/main/agent-bridge/install';
import { AgentBridge } from '../../desktop/main/agent-bridge/registry';
import { WorkNetwork } from '../../desktop/main/work/network';

function fixture(directory: string, bridge: AgentBridge) {
  const network = new WorkNetwork(
    () => 'beings://desktop/',
    () => ({ directory, endpoint: '' }),
  );
  network.readTasks = async () => ({ endpoint: '', tasks: [] });
  network.bridge = bridge;
  const request = (action = '', body?: object, origin = 'beings://desktop') =>
    network.handle(
      new Request('beings://desktop/api/work/agents' + action, {
        method: action ? 'POST' : 'GET',
        headers: { Origin: origin, 'X-Being-Endpoint': '', 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
      }),
    );
  return { request, connection: async () => (await (await request()).json())[1] };
}

it.skipIf(process.platform === 'win32')(
  'installs Codex beside the native CLI, switches only after verification and keeps the selection after restart',
  async ({ onTestFinished }) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'work codex cli-'));
    vi.stubEnv('CODEX_HOME', directory);
    const root = path.join(directory, 'codex');
    const external = path.join(directory, 'system-codex');
    const pnpm = path.join(directory, 'fixture-pnpm.cjs');
    const script = (version: string) => `#!/usr/bin/env node
if (process.argv[2] === '--version') console.log('codex-cli ${version}');
if (process.argv[2] === 'app-server' && '${version}' === '2.2.0') process.exit(12);
if (process.argv[2] === 'app-server')
  require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
    const {id} = JSON.parse(line);
    if (id) console.log(JSON.stringify({id,result:{}}));
  });`;
    const release = (version: string) =>
      writeFile(
        pnpm,
        `
    const fs = require('node:fs');
    if (!process.argv.includes('--ignore-scripts') || !process.argv.includes('@openai/codex')) process.exit(42);
    fs.mkdirSync('node_modules/.bin',{recursive:true});
    fs.writeFileSync('node_modules/.bin/codex', ${JSON.stringify(script(version))}, {mode:0o755});`,
      );
    const bridge = new AgentBridge(
      [new CodexAdapter([external], root)],
      undefined,
      workAgentInstallers(process.execPath, pnpm),
    );
    onTestFinished(async () => {
      bridge.close();
      vi.unstubAllEnvs();
      await rm(directory, { recursive: true, force: true });
    });
    await writeFile(external, script('1.0.0'), { mode: 0o755 });
    const { request, connection } = fixture(directory, bridge);
    expect(await connection()).toMatchObject({
      source: 'external',
      canInstall: true,
      canUpgrade: false,
      runtime: { version: '1.0.0' },
    });
    expect((await request('/codex/upgrade')).status).toBe(409);
    expect((await request('/codex/source', { source: 'managed', path: external })).status).toBe(
      400,
    );
    expect((await request('/codex/source', { source: 'managed' })).status).toBe(409);
    await release('2.1.0');
    expect((await request('/codex/install')).status).toBe(201);
    expect(await connection()).toMatchObject({
      source: 'managed',
      canInstall: false,
      canUpgrade: true,
      canSwitchSource: true,
      runtime: { version: '2.1.0' },
    });
    expect((await request('/codex/upgrade', undefined, 'https://other.test')).status).toBe(403);
    const original = await readFile(path.join(root, 'current.json'), 'utf8');
    for (const version of ['2.1.0', '2.0.9']) {
      await release(version);
      expect(await (await request('/codex/upgrade')).json()).toMatchObject({ changed: false });
    }
    for (const version of ['invalid', '2.2.0']) {
      await release(version);
      expect((await request('/codex/upgrade')).status).toBe(502);
    }
    expect(await readFile(path.join(root, 'current.json'), 'utf8')).toEqual(original);
    expect(await connection()).toMatchObject({ runtime: { version: '2.1.0' } });
    await release('2.10.0');
    expect(await (await request('/codex/upgrade')).json()).toMatchObject({ changed: true });
    expect(await connection()).toMatchObject({ source: 'managed', runtime: { version: '2.10.0' } });
    expect((await readdir(root)).filter((name) => name.startsWith('release-'))).toHaveLength(1);
    await writeFile(external, script('2.2.0'));
    expect((await request('/codex/source', { source: 'external' })).status).toBe(502);
    expect(await connection()).toMatchObject({ source: 'managed', runtime: { version: '2.10.0' } });
    await writeFile(external, script('1.0.0'));
    expect((await request('/codex/source', { source: 'external' })).status).toBe(200);
    expect(await connection()).toMatchObject({
      source: 'external',
      canSwitchSource: true,
      runtime: { version: '1.0.0' },
    });
    expect((await request('/codex/source', { source: 'managed' })).status).toBe(200);
    expect(await readFile(external, 'utf8')).toEqual(script('1.0.0'));
    bridge.close();
    const reopened = new CodexAdapter([external], root);
    try {
      expect(await reopened.probe()).toMatchObject({ version: '2.10.0' });
    } finally {
      reopened.close();
    }
  },
  15000,
);

it.skipIf(process.platform === 'win32')(
  'upgrades the old Antigravity layout, preserves it on a bad checksum and refuses a swap while ACP is active',
  async ({ onTestFinished }) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'work agy cli-'));
    const root = path.join(directory, 'agv');
    await mkdir(root);
    const script = (version: string) => `#!/usr/bin/env node
if (process.argv[2]==='--version') console.log('agy v${version}');
if (process.argv[2]==='acp') require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const {method,id} = JSON.parse(line);
  const result = method === 'initialize' ? {protocolVersion:1} : {sessionId:'test-native'};
  if (method === 'session/prompt') return;
  if (method === 'session/cancel') process.exit(0);
  console.log(JSON.stringify({id,result}));
});`;
    await writeFile(path.join(root, 'agy'), script('1.0.0'), { mode: 0o755 });
    await writeFile(path.join(directory, 'antigravity'), script('2.0.0'));
    const tar = path.join(directory, 'fake.tgz');
    await archive({ cwd: directory, file: tar, gzip: true }, ['antigravity']);
    const bytes = await readFile(tar);
    const url = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/fixture';
    let valid = false;
    let interrupt: (() => Promise<void>) | undefined;
    const download: typeof fetch = async (resource) => {
      if (resource === url) {
        await interrupt?.();
        return new Response(Uint8Array.from(bytes));
      }
      const sha512 = valid ? createHash('sha512').update(bytes).digest('hex') : '0'.repeat(128);
      return Response.json({ url, sha512 });
    };
    await symlink(process.execPath, path.join(directory, 'node'));
    const adapter = new GeminiAdapter(path.join(directory, 'sessions'), '', root, [directory]);
    adapter.permissionMode = () => 'full-access';
    const bridge = new AgentBridge(
      [adapter],
      undefined,
      workAgentInstallers(process.execPath, '', download),
    );
    onTestFinished(async () => {
      bridge.close();
      await rm(directory, { recursive: true, force: true });
    });
    const { request, connection } = fixture(directory, bridge);
    expect(await connection()).toMatchObject({
      source: 'managed',
      canUpgrade: true,
      runtime: { version: '1.0.0' },
    });
    expect((await request('/agv/upgrade')).status).toBe(502);
    expect(await readdir(root)).toEqual(['agy']);
    valid = true;
    let running = '';
    interrupt = async () => {
      running = await adapter.start(directory, 'hold');
    };
    expect((await request('/agv/upgrade')).status).toBe(409);
    expect(await connection()).toMatchObject({ cliBusy: true, runtime: { version: '1.0.0' } });
    expect((await request('/agv/upgrade')).status).toBe(409);
    expect((await adapter.read(running)).turns?.[0].task.status).toBe('running');
    await adapter.cancel(running);
    interrupt = undefined;
    expect((await request('/agv/upgrade')).status).toBe(200);
    expect(await connection()).toMatchObject({
      cliBusy: false,
      source: 'managed',
      runtime: { version: '2.0.0' },
    });
  },
  10000,
);
