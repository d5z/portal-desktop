import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { claudeCLI } from '../../desktop/main/agent-bridge/catalog';
import { probeWorkCLI } from '../../desktop/main/agent-bridge/cli';
import { latestAgentVersion, workAgentInstallers } from '../../desktop/main/agent-bridge/install';
import { ManagedCLI } from '../../desktop/main/agent-bridge/managed-cli';
import { AgentBridge } from '../../desktop/main/agent-bridge/registry';
import { openAgentTerminal } from '../../desktop/main/agent-bridge/terminal';
import type { AgentAdapter } from '../../desktop/main/agent-bridge/types';
import { WorkNetwork } from '../../desktop/main/work/network';
import type { WorkAgentConnection } from '../../desktop/shared/work/executor';

vi.mock('../../desktop/main/agent-bridge/terminal', () => ({ openAgentTerminal: vi.fn() }));
vi.mock(import('../../desktop/main/agent-bridge/cli'), async (original) => ({
  ...(await original()),
  workCLIPath: () => [],
}));

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'work catalog-'));
  vi.mocked(openAgentTerminal).mockReset().mockResolvedValue(undefined);
  onTestFinished(() => rm(root, { recursive: true, force: true }));
});

function routes(bridge: AgentBridge) {
  const network = new WorkNetwork(
    () => 'beings://desktop/',
    () => ({ endpoint: '', directory: root }),
  );
  network.bridge = bridge;
  network.chooseAgentExecutable = async () => null;
  network.readTasks = async () => ({ endpoint: '', tasks: [] });
  const request = (resource = '', method = 'GET', body?: object, origin = 'beings://desktop') =>
    network.handle(
      new Request('beings://desktop/api/work/agents' + resource, {
        method,
        headers: { Origin: origin, 'X-Being-Endpoint': '', 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
      }),
    );
  return {
    request,
    rows: async (): Promise<WorkAgentConnection[]> => (await request()).json(),
  };
}

function adapter(id: string, cli: ManagedCLI): AgentAdapter {
  return {
    id,
    name: id,
    cli,
    status: async () => ({ id, name: id, available: true }),
    probe: async () => {
      const { command } = await cli.lookup();
      return {
        name: id,
        version: command && (await probeWorkCLI(command.program, command.args, command.env)),
      };
    },
    list: async () => ({ projects: [], tasks: [] }),
    start: vi.fn(),
    read: vi.fn(),
    send: vi.fn(),
    cancel: vi.fn(),
    close: vi.fn(),
  };
}

it('looks up versions only for known agents without forwarding credentials or following redirects', async () => {
  const get = vi.fn(async () => Response.json({ version: '1.2.3' }));
  expect(await latestAgentVersion('https://example.com/', get)).toBeUndefined();
  expect(get).not.toHaveBeenCalled();
  expect(await latestAgentVersion('claude', get)).toBe('1.2.3');
  expect(get).toHaveBeenCalledWith(
    'https://registry.npmjs.org/@anthropic-ai%2fclaude-code/latest',
    expect.objectContaining({ credentials: 'omit', redirect: 'error' }),
  );
  get.mockResolvedValueOnce(new Response(null, { status: 503 }));
  expect(await latestAgentVersion('agv', get)).toBeUndefined();
  expect(get).toHaveBeenLastCalledWith(
    expect.stringMatching(/^https:\/\/antigravity-cli-auto-updater-.*\/manifests\//),
    expect.anything(),
  );
});

it('limits the catalog, lookups and launches to agents with a Work adapter', async () => {
  const installers = workAgentInstallers(process.execPath, 'fixture-pnpm');
  expect(Object.keys(installers).sort()).toEqual(['agv', 'claude', 'codex', 'gemini']);
  const fetcher = vi.fn();
  const bridge = new AgentBridge([adapter('codex', stubCLI('codex'))], undefined, installers);
  const { request, rows } = routes(bridge);
  expect((await rows()).map(({ id }) => id)).toEqual(['internal', 'codex']);
  for (const id of ['copilot', 'opencode2', 'dsh', 'openclaw', 'qwen', 'kimi', 'pi']) {
    expect(await latestAgentVersion(id, fetcher)).toBeUndefined();
    for (const action of ['install', 'upgrade', 'login', 'choose-executable'])
      expect((await request('/' + id + '/' + action, 'POST')).status).toBe(400);
    expect((await request('/' + id, 'PATCH', { enabled: true })).status).toBe(400);
    await expect(bridge.start(id, root, 'task')).rejects.toMatchObject({ status: 400 });
  }
  expect(fetcher).not.toHaveBeenCalled();
  expect(openAgentTerminal).not.toHaveBeenCalled();
  expect(await readdir(root)).toEqual([]);
});

it.each(['hoisted', 'nested'])(
  'resolves the %s Claude binary and passes only fixed login arguments',
  async (layout) => {
    const suffix = process.platform === 'win32' ? '.exe' : '';
    const platform = '@anthropic-ai/claude-code-' + process.platform + '-' + process.arch;
    const cli = claudeCLI(root, process.execPath, () => false);
    const { request } = routes(new AgentBridge([adapter('claude', cli)]));
    const modules = path.join(root, 'claude', 'node_modules');
    const file = path.join(
      modules,
      layout === 'nested' ? '@anthropic-ai/claude-code/node_modules' : '',
      platform,
      'claude' + suffix,
    );
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, 'console.log("1.0.0")', { mode: 0o755 });
    await writeFile(
      path.join(root, 'claude', 'current.json'),
      JSON.stringify({ source: 'managed' }),
    );
    expect((await request('/claude/login', 'POST')).status).toBe(200);
    expect(openAgentTerminal).toHaveBeenCalledWith(
      expect.objectContaining({ program: file, args: [] }),
      ['auth', 'login'],
    );
  },
);

it('refuses unsupported routes, unregistered commands, cross-origin calls and extra login parameters', async () => {
  const { request } = routes(new AgentBridge([adapter('codex', stubCLI('codex'))]));
  expect((await request('/codex/terminal', 'POST')).status).toBe(404);
  expect((await request('/unknown/login', 'POST')).status).toBe(400);
  expect((await request('/codex/login?args=other', 'POST')).status).toBe(400);
  expect(
    (await request('/codex/login', 'POST', { program: 'other', args: ['untrusted'] })).status,
  ).toBe(400);
  expect((await request('/codex/login', 'POST', undefined, 'https://foreign.test')).status).toBe(
    403,
  );
  expect(openAgentTerminal).not.toHaveBeenCalled();
});

it('reports only supported sign-in exit codes and never returns the CLI account output', async () => {
  const cases = [
    ['codex', 'login status', 0],
    ['claude', 'auth status', 1],
    ['agv', 'login --status', 7],
  ] as const;
  const adapters = cases.map(([id, check, code]) => {
    const script = `
      const action = process.argv.slice(1).join(" ");
      if (action === "--version") console.log("1.0.0");
      else {
        console.log("private-account");
        console.error("private-diagnostics");
        process.exit(action === ${JSON.stringify(check)} ? ${code} : ${code === 0 ? 1 : 0});
      }`;
    const command = { program: process.execPath, args: ['-e', script, '--'], env: {} };
    return adapter(
      id,
      new ManagedCLI(
        undefined,
        async () => command,
        () => false,
      ),
    );
  });
  const { rows } = routes(new AgentBridge(adapters));
  const data = await rows();
  expect(data.slice(1).map((row) => row.signedIn)).toEqual([true, false, undefined]);
  expect(JSON.stringify(data)).not.toContain('private-');
});

function stubCLI(id: string, options: { busy?: boolean; external?: boolean } = {}) {
  const directory = path.join(root, id);
  return new ManagedCLI(
    directory,
    async (dir) => {
      if (!dir && !options.external) return;
      const args =
        dir && dir !== directory
          ? [path.join(dir, 'cli.cjs')]
          : ['-e', 'console.log("1.0.0")', '--'];
      return { program: process.execPath, args, env: {} };
    },
    () => !!options.busy,
  );
}

it('persists opt-in modes, returns before a registry reply and clears reminders when switched off', async () => {
  const file = path.join(root, 'settings.json');
  let resolve!: (version: string) => void;
  const pending = new Promise<string>((done) => {
    resolve = done;
  });
  const latest = vi.fn(() => pending);
  const install = vi.fn();
  const bridge = new AgentBridge(
    [adapter('gemini', stubCLI('gemini'))],
    file,
    { gemini: install },
    latest,
  );
  const { request, rows } = routes(bridge);
  const mode = (updateMode: string) => request('', 'PATCH', { updateMode });
  expect((await mode('unsupported')).status).toBe(400);
  expect((await request('', 'PATCH', { updateMode: 'auto', command: 'other' })).status).toBe(400);
  await bridge.checkUpdates();
  expect(latest).not.toHaveBeenCalled();
  expect((await mode('remind')).status).toBe(200);
  expect((await rows())[0]).toMatchObject({ updateMode: 'remind', checkingUpdates: true });
  const check = bridge.checkUpdates();
  const restored = new AgentBridge([], file);
  await restored.loadSettings();
  expect(restored.updateMode).toBe('remind');
  resolve('1.2.0');
  await check;
  expect(latest).toHaveBeenCalledTimes(1);
  const result = await rows();
  expect(result[0].checkingUpdates).toBe(false);
  expect(result[1].latestVersion).toBe('1.2.0');
  expect(install).not.toHaveBeenCalled();
  expect((await mode('off')).status).toBe(200);
  expect((await rows())[1].latestVersion).toBeUndefined();
  await restored.loadSettings();
  expect(restored.updateMode).toBe('off');
});

it('auto-updates only idle managed Work executors and protects releases used for sign-in', async () => {
  const agents = [
    adapter('gemini', stubCLI('gemini')),
    adapter('external', stubCLI('external', { external: true })),
    adapter('busy', stubCLI('busy', { busy: true })),
    adapter('disabled', stubCLI('disabled')),
    adapter('codex', stubCLI('codex')),
  ];
  const installed = vi.fn(async (dir: string) =>
    writeFile(path.join(dir, 'cli.cjs'), 'console.log("1.1.0")'),
  );
  const installers = Object.fromEntries(agents.map(({ id }) => [id, installed]));
  const latest = vi.fn(async () => '1.1.0');
  const file = path.join(root, 'settings.json');
  const bridge = new AgentBridge(agents, file, installers, latest);
  await bridge.setExecutionEnabled('disabled', false);
  await bridge.login('codex');
  await bridge.setUpdateMode('auto');
  await bridge.checkUpdates();
  expect(latest).not.toHaveBeenCalledWith('external');
  expect(latest).not.toHaveBeenCalledWith('busy');
  expect(installed).toHaveBeenCalledTimes(1);
  expect((await agents[0].probe!())?.version).toBe('1.1.0');
  for (const { cli } of agents.slice(1)) expect((await cli!.lookup()).release).toBeUndefined();
  const restored = new AgentBridge([], file);
  await restored.loadSettings();
  expect(restored.updateMode).toBe('auto');
  expect(restored.executionEnabled('disabled')).toBe(false);
});

it('keeps a sign-in request and a concurrent update mutually exclusive', async () => {
  const cli = stubCLI('codex');
  const latest = vi.fn(async () => '2.0.0');
  const bridge = new AgentBridge([adapter('codex', cli)], undefined, { codex: vi.fn() }, latest);
  const { request } = routes(bridge);
  await bridge.setUpdateMode('auto');
  vi.mocked(openAgentTerminal).mockImplementationOnce(async () => {
    expect((await request('/codex/login', 'POST')).status).toBe(409);
    expect((await request('/codex/upgrade', 'POST')).status).toBe(409);
    await bridge.checkUpdates();
    expect(latest).not.toHaveBeenCalled();
  });
  await bridge.login('codex');
  expect(vi.mocked(openAgentTerminal).mock.calls[0][1]).toEqual(['login']);
  expect(cli.retained).toBe(true);
});

it.each(['off', 'disabled', 'busy', 'closed'])(
  'retains the previous version when the CLI becomes %s during automatic installation',
  async (reason) => {
    const state = { busy: false };
    const cli = stubCLI('gemini', state);
    const directory = path.join(root, 'gemini');
    const current = path.join(directory, 'current.json');
    const original = JSON.stringify({ source: 'managed', release: 'release-active' });
    await mkdir(path.join(directory, 'release-active'), { recursive: true });
    await writeFile(current, original);
    await writeFile(path.join(directory, 'release-active', 'cli.cjs'), 'console.log("1.0.0")');
    const install = vi.fn(async (dir: string) => {
      await writeFile(path.join(dir, 'cli.cjs'), 'console.log("2.0.0")');
      if (reason === 'off') await bridge.setUpdateMode('off');
      if (reason === 'disabled') await bridge.setExecutionEnabled('gemini', false);
      if (reason === 'busy') state.busy = true;
      if (reason === 'closed') bridge.close();
    });
    const bridge: AgentBridge = new AgentBridge(
      [adapter('gemini', cli)],
      undefined,
      { gemini: install },
      async () => '2.0.0',
    );
    await bridge.setUpdateMode('auto');
    await bridge.checkUpdates();
    expect(install).toHaveBeenCalledTimes(1);
    expect(await readFile(current, 'utf8')).toBe(original);
    expect((await readdir(directory)).sort()).toEqual(['current.json', 'release-active']);
  },
);
