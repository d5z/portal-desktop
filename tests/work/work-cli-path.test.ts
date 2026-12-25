import { access, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { claudeCLI } from '../../desktop/main/agent-bridge/catalog';
import { CodexAdapter } from '../../desktop/main/agent-bridge/codex';
import { googleCLIAdapters } from '../../desktop/main/agent-bridge/gemini';
import { ManagedCLI } from '../../desktop/main/agent-bridge/managed-cli';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'work custom cli-'));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

it('persists an explicit executable across managed installations, upgrades and source changes', async () => {
  const directory = path.join(root, 'agent');
  const fallback = path.join(root, 'auto');
  const make = () =>
    new ManagedCLI(
      directory,
      async (dir) => {
        if (!dir) return { program: fallback, args: [], env: {} };
        const script = path.join(dir, 'managed.cjs');
        if (
          await access(script).then(
            () => true,
            () => false,
          )
        )
          return { program: process.execPath, args: [script], env: {} };
      },
      () => false,
    );
  const release = (version: string) => (dir: string) =>
    writeFile(path.join(dir, 'managed.cjs'), 'console.log(' + JSON.stringify(version) + ')');
  const cli = make();
  expect(await cli.setExecutable(process.execPath)).toEqual({ changed: true });
  expect(await make().lookup()).toMatchObject({
    source: 'external',
    executable: process.execPath,
    command: { program: process.execPath, args: [] },
  });
  expect(await cli.setExecutable(process.execPath)).toEqual({ changed: false });
  await cli.change('install', release('1.2.3'));
  const first = await make().lookup();
  expect(first).toMatchObject({ source: 'managed', executable: process.execPath });
  await cli.change('upgrade', release('2.0.0'));
  expect((await make().lookup()).release).not.toBe(first.release);
  await cli.change('external');
  expect((await make().lookup()).command?.program).toBe(process.execPath);
  await cli.change('managed');
  await cli.setExecutable(null);
  expect(await make().lookup()).toMatchObject({
    source: 'managed',
    executable: undefined,
    external: { program: fallback },
  });
});

it('rejects arguments, directories and invalid persisted paths without changing an existing choice', async () => {
  const cli = new ManagedCLI(
    root,
    async () => undefined,
    () => false,
  );
  await cli.setExecutable(process.execPath);
  const file = path.join(root, 'current.json');
  const original = await readFile(file, 'utf8');
  const plain = path.join(root, 'not-executable');
  await writeFile(plain, 'sample', { mode: 0o600 });
  for (const invalid of [
    'relative',
    root,
    plain,
    process.execPath + ' --flag',
    process.execPath + '\n',
  ]) {
    await expect(cli.setExecutable(invalid)).rejects.toMatchObject({ status: 400 });
    expect(await readFile(file, 'utf8')).toEqual(original);
  }
  for (const contents of [
    '{',
    JSON.stringify({ source: 'external', executable: '../untrusted' }),
    JSON.stringify({ source: 'external', executable: process.execPath, args: ['--flag'] }),
    JSON.stringify({ source: 'managed', release: '../other' }),
  ]) {
    await writeFile(file, contents);
    await expect(cli.lookup()).rejects.toMatchObject({ status: 502 });
  }
});

it('rechecks busy and cancellation state before replacing the active selection', async () => {
  let busy = true;
  const cli = new ManagedCLI(
    root,
    async () => undefined,
    () => busy,
  );
  await expect(cli.setExecutable(process.execPath)).rejects.toMatchObject({ status: 409 });
  busy = false;
  const saving = cli.setExecutable(process.execPath);
  await expect(cli.setExecutable(null)).rejects.toMatchObject({ status: 409 });
  busy = true;
  await expect(saving).rejects.toMatchObject({ status: 409 });
  busy = false;
  expect(await cli.setExecutable(process.execPath, () => false)).toEqual({ changed: false });
  expect((await cli.lookup()).command).toBeUndefined();
  await expect(access(path.join(root, 'current.json.tmp'))).rejects.toMatchObject({
    code: 'ENOENT',
  });
  expect(await cli.setExecutable(process.execPath)).toEqual({ changed: true });
  expect(await cli.setExecutable(null)).toEqual({ changed: true });
  expect((await cli.lookup()).command).toBeUndefined();
});

it('keeps executable overrides local to their adapter and strips interpreter overrides', async () => {
  vi.stubEnv('NODE_OPTIONS', '--require=not-a-module');
  const [agy, gemini] = googleCLIAdapters(root, root, process.execPath, [], '');
  const claude = claudeCLI(root, process.execPath, () => false);
  for (const cli of [gemini.cli, claude]) {
    expect((await cli.lookup()).executable).toBeUndefined();
    await cli.setExecutable(process.execPath);
    const { command } = await cli.lookup();
    expect(command).toMatchObject({ program: process.execPath, args: [] });
    expect(command?.env.NODE_OPTIONS).toBeUndefined();
  }
  expect((await agy.cli.lookup()).command).toBeUndefined();
});

it.skipIf(process.platform === 'win32')(
  'keeps missing custom paths offline until an explicit switch or reset',
  async () => {
    const custom = path.join(root, "chosen CLI's executable");
    const automatic = path.join(root, 'gemini');
    const managed = path.join(root, 'managed');
    const [_, gemini] = googleCLIAdapters(
      root,
      managed,
      process.execPath,
      [root, path.dirname(process.execPath)],
      '',
    );
    const script = (version: string) =>
      '#!/usr/bin/env node\nif (process.argv.length === 3 && process.argv[2] === "--version") console.log(' +
      JSON.stringify(version) +
      ')';
    await writeFile(automatic, script('1.0.0'), { mode: 0o700 });
    await writeFile(custom, script('2.0.0'), { mode: 0o700 });
    await gemini.cli.change('install', async (dir) => {
      const parent = path.join(dir, 'node_modules/@google/gemini-cli/bundle');
      await mkdir(parent, { recursive: true });
      await writeFile(path.join(parent, 'gemini.js'), script('3.0.0'));
    });
    await gemini.cli.setExecutable(custom);
    expect((await gemini.probe()).version).toBe('2.0.0');
    const bad = path.join(root, 'wrong');
    await writeFile(bad, script('no version'), { mode: 0o700 });
    await expect(gemini.cli.setExecutable(bad)).rejects.toMatchObject({ status: 502 });
    expect((await gemini.probe()).version).toBe('2.0.0');
    await rm(custom);
    expect(await gemini.cli.lookup()).toMatchObject({
      source: 'external',
      executable: custom,
      command: undefined,
      external: undefined,
    });
    expect((await gemini.status()).available).toBe(false);
    await gemini.cli.change('managed');
    expect((await gemini.probe()).version).toBe('3.0.0');
    await expect(gemini.cli.change('external')).rejects.toMatchObject({ status: 409 });
    await gemini.cli.setExecutable(null);
    await gemini.cli.change('external');
    expect((await gemini.probe()).version).toBe('1.0.0');
  },
);

it.skipIf(process.platform === 'win32')(
  'validates Codex and ACP handshakes before committing a renamed executable',
  async ({ onTestFinished }) => {
    // Keep the Unix socket below the macOS path limit, independently of the TMPDIR length.
    const home = await mkdtemp('/tmp/work-cli-');
    vi.stubEnv('CODEX_HOME', home);
    const socket = path.join(home, 'app-server-control', 'app-server-control.sock');
    let opened = false;
    const server = createServer((connection) => {
      opened = true;
      connection.destroy();
    });
    onTestFinished(async () => {
      server.close();
      await rm(home, { force: true, recursive: true });
    });
    await mkdir(path.dirname(socket));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(socket, resolve);
    });
    await chmod(socket, 0o600);
    const [agy] = googleCLIAdapters(
      root,
      root,
      process.execPath,
      [path.dirname(process.execPath)],
      '',
    );
    const codex = new CodexAdapter([], path.join(root, 'codex'));
    const selected = path.join(root, 'standalone tool');
    const broken = path.join(root, 'broken tool');
    const script = (protocol: number) => `#!/usr/bin/env node
if (process.argv[2] === '--version') console.log('1.2.3');
else if (['acp','app-server'].includes(process.argv[2])) {
  if (${protocol} === 0 && process.argv[2] === 'app-server') process.exit(17);
  require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
    const {id} = JSON.parse(line);
    if (id) console.log(JSON.stringify({id,result:{protocolVersion:${protocol}}}));
  });
}`;
    await writeFile(selected, script(1), { mode: 0o700 });
    await writeFile(broken, script(0), { mode: 0o700 });
    try {
      for (const adapter of [agy, codex]) {
        await adapter.cli.setExecutable(selected);
        expect((await adapter.probe()).version).toBe('1.2.3');
        await expect(adapter.cli.setExecutable(broken)).rejects.toMatchObject({ status: 502 });
        expect((await adapter.cli.lookup()).command?.program).toBe(selected);
      }
      expect(opened).toBe(false);
      await rm(selected);
      for (const adapter of [agy, codex]) {
        expect((await adapter.status()).available).toBe(false);
        expect(await adapter.cli.setExecutable(null)).toEqual({ changed: true });
        expect((await adapter.cli.lookup()).executable).toBeUndefined();
      }
    } finally {
      codex.close();
      agy.close();
    }
  },
);
