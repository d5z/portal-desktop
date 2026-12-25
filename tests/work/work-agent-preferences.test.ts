import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { createLocalRequestHandler } from '../../desktop/main/app/protocol';
import { ChatProxy } from '../../desktop/main/chat/proxy';
import { ManagedCLI } from '../../desktop/main/agent-bridge/managed-cli';
import { signedIn } from '../../desktop/main/agent-bridge/catalog';
import { AgentBridge } from '../../desktop/main/agent-bridge/registry';
import { openAgentTerminal } from '../../desktop/main/agent-bridge/terminal';
import type { AgentAdapter } from '../../desktop/main/agent-bridge/types';
import { WorkNetwork } from '../../desktop/main/work/network';
import type { WorkAgentConnection, WorkAgentDescriptor } from '../../desktop/shared/work/executor';

vi.mock('electron', () => ({ protocol: {}, session: {} }));
vi.mock('../../desktop/main/agent-bridge/terminal', () => ({ openAgentTerminal: vi.fn() }));
vi.mock(import('../../desktop/main/agent-bridge/catalog'), async (original) => ({
  ...(await original()),
  signedIn: vi.fn(),
}));
vi.mock(import('../../desktop/main/agent-bridge/cli'), async (original) => ({
  ...(await original()),
  probeWorkCLI: async () => '1.0.0',
}));

const shell = 'beings://desktop';
const tasks = '/api/subagent/tasks';
const options = { model: 'private-model/variant:1', effort: 'high', noColor: true };
let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'work agent prefs-'));
  vi.mocked(signedIn).mockReset().mockResolvedValue(true);
  vi.mocked(openAgentTerminal).mockReset().mockResolvedValue(undefined);
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
});

function fixture() {
  const file = path.join(directory, 'work-agent-connections.json');
  const program = path.join(directory, 'private-binary.exe');
  const command = { program, args: [], env: { HOME: 'private-home' } };
  const cli = new ManagedCLI(
    undefined,
    async () => command,
    () => false,
  );
  vi.spyOn(cli, 'lookup').mockResolvedValue({
    source: 'external',
    command,
    external: command,
    executable: program,
    managed: undefined,
    release: undefined,
  });
  const setExecutable = vi
    .spyOn(cli, 'setExecutable')
    .mockImplementation(async (_file, allowCommit) => ({ changed: allowCommit!() }));
  const codex: AgentAdapter = {
    id: 'codex',
    name: 'Codex',
    cli,
    status: async () => ({ id: 'codex', name: 'Codex', available: true }),
    probe: async () => ({ name: 'Codex', version: '1.0.0', loginCommand: 'private-login' }),
    list: async () => ({ tasks: [], projects: [] }),
    start: vi.fn(async () => 'thread'),
    read: vi.fn(),
    cancel: vi.fn(),
    send: vi.fn(),
    close: vi.fn(),
  };
  const bridge = new AgentBridge([codex], file);
  const runtime = { directory, endpoint: 'one' };
  const network = new WorkNetwork(
    () => shell + '/',
    () => ({ ...runtime }),
  );
  network.bridge = bridge;
  network.readTasks = async () => ({ endpoint: runtime.endpoint, subagentReady: true, tasks: [] });
  const choose = vi.fn(async (_name: string): Promise<string | null> => program);
  network.chooseAgentExecutable = choose;
  const request = (
    resource: string,
    method = 'GET',
    body?: object,
    caller: 'shell' | 'scene' | 'missing' | 'foreign' = 'shell',
    signal?: AbortSignal,
  ) =>
    network.handle(
      new Request(shell + (resource === tasks ? tasks : '/api/work/agents' + resource), {
        method,
        headers: {
          'X-Being-Endpoint': runtime.endpoint,
          ...(caller !== 'missing' && {
            Origin: caller === 'foreign' ? 'https://remote.invalid' : shell,
          }),
          ...(caller === 'scene' && { 'X-Work-Scene': '' }),
          ...(body && { 'Content-Type': 'application/json' }),
        },
        body: body && JSON.stringify(body),
        signal,
      }),
    );
  const patch = async (resource: string, body: object) =>
    expect((await request(resource, 'PATCH', body)).status).toBe(200);
  const rows = async (): Promise<WorkAgentConnection[]> => (await request('')).json();
  const agents = async (): Promise<WorkAgentDescriptor[]> =>
    (await (await request(tasks)).json()).agents;
  return {
    bridge,
    network,
    codex,
    request,
    patch,
    rows,
    agents,
    choose,
    setExecutable,
    file,
    program,
    runtime,
  };
}

it('persists the default agent without changing Work dispatch', async () => {
  const app = fixture();
  expect((await app.rows()).find((row) => row.defaultAgent)).toBeUndefined();
  await app.patch('', { defaultAgent: 'codex' });
  const restored = fixture();
  await restored.bridge.loadSettings();
  for (const state of [app, restored]) {
    const rows = await state.rows();
    expect(rows.find((row) => row.defaultAgent)?.id).toBe('codex');
    const agents = await state.agents();
    expect(agents.map((row) => row.id)).toEqual(['internal', 'codex']);
    expect(agents.find((row) => row.defaultAgent)).toMatchObject({
      id: 'codex',
    });
    expect(JSON.stringify(agents)).not.toContain('private-');
  }
  await restored.bridge.start('codex', directory, 'work task');
  expect(restored.codex.start).toHaveBeenCalledWith(directory, 'work task', undefined);
  expect(openAgentTerminal).not.toHaveBeenCalled();
  await restored.patch('/codex', { enabled: false });
  expect((await restored.agents()).some((row) => row.defaultAgent)).toBe(false);
  expect((await restored.request('', 'PATCH', { defaultAgent: 'codex' })).status).toBe(403);
  await restored.patch('', { defaultAgent: 'internal' });
  expect((await restored.rows()).find((row) => row.defaultAgent)?.id).toBe('internal');
  expect((await restored.agents()).find((row) => row.defaultAgent)?.id).toBe('internal');
  await restored.patch('', { defaultAgent: null });
  await app.bridge.loadSettings();
  expect((await app.rows()).find((row) => row.defaultAgent)).toBeUndefined();
});

it('ignores legacy CLI shortcuts while retaining agent and terminal settings', async () => {
  const { bridge, file, agents, rows, patch, request } = fixture();
  await writeFile(
    file,
    JSON.stringify({
      disabled: ['copilot'],
      defaultAgent: 'codex',
      cliFirst: ['codex'],
      terminalOptions: { codex: options },
    }),
  );
  await bridge.loadSettings();
  expect((await agents()).find((row) => row.defaultAgent)?.id).toBe('codex');
  expect((await agents()).some((row) => 'launchMode' in row)).toBe(false);
  const data = await rows();
  for (const row of data)
    for (const key of [
      'launchMode',
      'cliOptions',
      'cliFields',
      'terminalEnabled',
      'terminalOnly',
      'canOpenTerminal',
    ])
      expect(row).not.toHaveProperty(key);
  expect(JSON.stringify(data)).not.toContain(options.model);
  await patch('', { updateMode: 'off' });
  const saved = JSON.parse(await readFile(file, 'utf8'));
  expect(saved).toMatchObject({
    disabled: ['copilot'],
    defaultAgent: 'codex',
    terminalOptions: { codex: options },
  });
  expect(saved).not.toHaveProperty('cliFirst');
  expect(openAgentTerminal).not.toHaveBeenCalled();
  expect((await request('/codex/login', 'POST')).status).toBe(200);
  const [[command, args]] = vi.mocked(openAgentTerminal).mock.calls;
  expect(args).toEqual(['login']);
  expect(command.env.NO_COLOR).toBeUndefined();
});

it('keeps executable paths, login commands and terminal options out of Being responses', async () => {
  const { request, rows, program, network } = fixture();
  const local = (await rows()).find((row) => row.id === 'codex');
  expect(local).toMatchObject({
    executable: program,
    runtime: { loginCommand: 'private-login' },
  });
  const response = await request('', 'GET', undefined, 'scene');
  expect(response.status).toBe(200);
  const data: WorkAgentConnection[] = await response.json();
  expect(data.find((row) => row.id === 'codex')?.runtime?.version).toBe('1.0.0');
  expect(JSON.stringify(data)).not.toContain('private-');
  expect(JSON.parse(await network.context('connections'))).toEqual(data);
  for (const row of data) {
    for (const key of ['command', 'commandPath', 'cliOptions', 'executable'])
      expect(row).not.toHaveProperty(key);
    expect(row.runtime?.loginCommand).toBeUndefined();
  }
  expect((await rows()).find((row) => row.id === 'codex')?.executable).toBe(program);
});

it('uses explicit sign-out evidence for Work choices without polling login on every snapshot', async () => {
  const { bridge, network, rows, agents, request, codex } = fixture();
  const changed = vi.fn();
  network.onChanged = changed;
  const history = {
    id: 'agent_codex_thread',
    nativeId: 'thread',
    executor: 'codex',
    sceneId: 'main',
    status: 'done' as const,
    createdAt: 1,
  };
  codex.list = async () => ({ projects: [], tasks: [history] });
  vi.mocked(signedIn).mockResolvedValue(false);
  expect((await rows())[1]).toMatchObject({
    available: true,
    signedIn: false,
    enabled: true,
    canExecute: false,
  });
  expect((await agents())[1]).toMatchObject({ available: true, canExecute: false });
  expect((await bridge.snapshot()).tasks).toEqual([history]);
  expect(await bridge.descriptor('codex')).toMatchObject({ available: true, canExecute: false });
  expect(signedIn).toHaveBeenCalledTimes(1);
  expect((await request('/codex/login', 'POST')).status).toBe(200);
  await rows();
  expect(changed).toHaveBeenCalledTimes(1);
  vi.mocked(signedIn).mockResolvedValue(true);
  expect((await rows())[1].signedIn).toBe(true);
  expect((await agents())[1].canExecute).not.toBe(false);
  expect(changed).toHaveBeenCalledTimes(2);
});

it('ignores late probes and leaves an unknown login status runnable', async () => {
  const { bridge } = fixture();
  let finish!: (value: boolean) => void;
  vi.mocked(signedIn).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const first = bridge.connections();
  await vi.waitFor(() => expect(signedIn).toHaveBeenCalledTimes(1));
  vi.mocked(signedIn).mockResolvedValue(undefined);
  await bridge.connections();
  finish(false);
  await first;
  expect((await bridge.descriptor('codex'))?.canExecute).not.toBe(false);
});

it('refuses unsupported agents, incompatible options and extra fields before writing preferences', async () => {
  const { request, patch, file } = fixture();
  await patch('', { defaultAgent: 'internal' });
  const initial = await readFile(file, 'utf8');
  const invalid: [string, object][] = [
    ['', { defaultAgent: 'copilot' }],
    ['', { defaultAgent: 'unknown' }],
    ['', { defaultAgent: 1 }],
    ['/codex', { launchMode: 'cli' }],
    ['/codex', { launchMode: 'cli', enabled: true }],
    ['/copilot', { launchMode: 'chat' }],
    ['/internal', { launchMode: 'cli' }],
    ['/codex', { terminalEnabled: false }],
    ['/copilot', { terminalEnabled: false }],
    ['/codex', { cliOptions: options }],
    ['/dsh', { cliOptions: { model: 'gpt' } }],
    ['/dsh', { cliOptions: { effort: 'low' } }],
    ['/dsh', { cliOptions: { noColor: true } }],
    ['/codex', { executable: 'untrusted' }],
    ['/codex?other=1', { cliOptions: {} }],
  ];
  for (const cliOptions of [
    null,
    [],
    { effort: 'xhigh' },
    { noColor: false },
    { model: '--other' },
    { model: 'name; run' },
    { model: 'sk-placeholder' },
    { args: ['--other'] },
    { env: { PATH: 'other' } },
    { permission: 'full-access' },
  ])
    invalid.push(['/codex', { cliOptions }]);
  for (const [resource, body] of invalid)
    expect((await request(resource, 'PATCH', body)).status, JSON.stringify(body)).toBe(400);
  expect(await readFile(file, 'utf8')).toBe(initial);
});

it('recognizes the Electron dev shell without Origin only on direct requests from its page', async () => {
  const { bridge, runtime } = fixture();
  const shellURL = () => 'http://localhost:5173/';
  const work = new WorkNetwork(shellURL, () => runtime);
  work.bridge = bridge;
  const handle = createLocalRequestHandler('', new ChatProxy(() => null, vi.fn()), {
    shellURL,
    work,
  });
  const login = async (referrer: string, headers: Record<string, string> = {}) =>
    (
      await handle(
        new Request(shell + '/api/work/agents/codex/login', {
          method: 'POST',
          referrer,
          headers: { 'X-Being-Endpoint': runtime.endpoint, ...headers },
        }),
      )
    ).status;
  expect(await login('')).toBe(403);
  expect(await login('https://remote.invalid/')).toBe(403);
  expect(await login(shellURL() + 'preview.html')).toBe(403);
  expect(await login('', { Referer: shellURL() })).toBe(403);
  expect(await login(shellURL(), { Origin: 'https://remote.invalid' })).toBe(403);
  expect(await login(shellURL(), { 'X-Work-Scene': 'main' })).toBe(403);
  expect(openAgentTerminal).not.toHaveBeenCalled();
  expect(await login(shellURL())).toBe(200);
  expect(openAgentTerminal).toHaveBeenCalledTimes(1);
});

it('restricts preference writes, executable selection and launches to the shell', async () => {
  const { request, choose, setExecutable } = fixture();
  const actions: [string, string, object?][] = [
    ['', 'PATCH', { defaultAgent: 'codex' }],
    ['', 'PATCH', { updateMode: 'auto' }],
  ];
  for (const action of ['login', 'choose-executable', 'reset-executable']) {
    const route = '/codex/' + action;
    actions.push([route, 'POST']);
    expect((await request(route, 'POST', { file: 'other' })).status).toBe(400);
    expect((await request(route + '?file=other', 'POST')).status).toBe(400);
  }
  for (const [resource, method, body] of actions)
    for (const caller of ['missing', 'scene', 'foreign'] as const)
      expect((await request(resource, method, body, caller)).status, caller + ' ' + resource).toBe(
        403,
      );
  expect(choose).not.toHaveBeenCalled();
  expect(setExecutable).not.toHaveBeenCalled();
  expect(openAgentTerminal).not.toHaveBeenCalled();
});

it('applies only the native file selection, treats cancellation as a no-op and resets separately', async () => {
  const { request, choose, setExecutable, program } = fixture();
  const select = () => request('/codex/choose-executable', 'POST');
  choose.mockResolvedValueOnce(null);
  expect(await (await select()).json()).toEqual({ changed: false });
  expect(setExecutable).not.toHaveBeenCalled();
  expect(await (await select()).json()).toEqual({ changed: true });
  expect(choose).toHaveBeenCalledWith('Codex');
  expect(setExecutable).toHaveBeenCalledWith(program, expect.any(Function));
  expect((await request('/codex/reset-executable', 'POST')).status).toBe(200);
  expect(setExecutable).toHaveBeenLastCalledWith(null, expect.any(Function));
  expect(choose).toHaveBeenCalledTimes(2);
});

it('rechecks the Being before probing and again before swapping the selected executable', async () => {
  const { request, choose, setExecutable, program, runtime } = fixture();
  const select = () => request('/codex/choose-executable', 'POST');
  choose.mockImplementationOnce(async () => {
    expect((await request('/codex/login', 'POST')).status).toBe(409);
    runtime.endpoint = 'two';
    return program;
  });
  expect((await select()).status).toBe(409);
  expect(setExecutable).not.toHaveBeenCalled();
  setExecutable.mockImplementationOnce(async (_file, allowCommit) => {
    runtime.endpoint = 'three';
    return { changed: allowCommit!() };
  });
  expect((await select()).status).toBe(409);
  expect(openAgentTerminal).not.toHaveBeenCalled();
});

it('drops an aborted picker result and releases the launch lock', async () => {
  const { request, choose, program, setExecutable } = fixture();
  const controller = new AbortController();
  choose.mockImplementationOnce(async () => {
    controller.abort();
    return program;
  });
  const result = await request(
    '/codex/choose-executable',
    'POST',
    undefined,
    'shell',
    controller.signal,
  );
  expect(result.status).toBe(409);
  expect(setExecutable).not.toHaveBeenCalled();
  expect((await request('/codex/login', 'POST')).status).toBe(200);
  expect(openAgentTerminal).toHaveBeenCalledTimes(1);
});

it('rejects invalid active permissions and prevents both Work and login', async () => {
  const { file, bridge } = fixture();
  await writeFile(file, JSON.stringify({ disabled: [], permissions: { codex: 'unsupported' } }));
  await expect(bridge.loadSettings()).rejects.toThrow();
  await expect(bridge.start('codex', directory, 'test')).rejects.toMatchObject({ status: 403 });
  await expect(bridge.login('codex')).rejects.toMatchObject({ status: 403 });
  expect(openAgentTerminal).not.toHaveBeenCalled();
});
