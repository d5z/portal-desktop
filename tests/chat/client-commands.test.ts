import { describe, it, expect, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ClientCommandServer } from '../../desktop/main/chat/client-server';
import { ApprovalDialogs } from '../../desktop/main/chat/approval-dialogs';
import { ToolApproval } from '../../desktop/main/chat/tool-approval';
import { handleClientCommand, type ClientHistory } from '../../desktop/renderer/chat/services/client-commands';

const history: ClientHistory = {
  context: async (id, limit) => {
    expect(limit).toBe(50);
    return id === 'empty' ? [] : [{ seq: 1, scene_id: id, role: 'user', content: '你好', at: '2026-09-21T00:00:00Z' }];
  },
  scenes: async () => [{ sceneId: 'a', messageCount: 2 }, { sceneId: 'b', label: '讨论', messageCount: 3, lastActive: '2026-09-21T00:00:00Z' }],
};
describe('client commands', () => {
  it('only returns metadata when inspecting Work requests and never dispatches a command', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'work-inspection-'));
    const file = path.join(directory, 'client.json');
    const execute = vi.fn(async () => 'unexpected business invocation');
    const log = vi.fn();
    const server = new ClientCommandServer(file, () => 'fixture', execute, log);
    try {
      await server.start();
      const { port, token } = JSON.parse(await readFile(file, 'utf8'));
      const inspect = async (args: string, endpoint = 'fixture') => {
        const response = await fetch(`http://127.0.0.1:${port}/command`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}` },
          body: JSON.stringify({ endpoint, verb: 'work-inspect', args }),
        });
        const body = await response.json();
        return body.error ? { error: body.error } : JSON.parse(body.text);
      };
      for (const query of ['help', '--help', 'cli', 'tool --help', 'cli goal', 'tool goal --help',
        'tool project add --help', 'cli task delete --help', 'tool goal plan', 'plan']) {
        expect(await inspect(query)).toEqual({ help: expect.any(String) });
      }
      for (const mode of ['tool', 'cli']) {
        expect(await inspect(mode + ' project create --help')).toEqual(await inspect(mode + ' project add --help'));
      }
      const input = { directory, name: 'New project' };
      expect(await inspect('tool project add --input ' + JSON.stringify(input))).toEqual({
        command:'add-project '+JSON.stringify(input),
      });
      for (const query of ['tool project create --input {}', 'cli task delete --help extra', 'tool goal plan --input {}']) {
        expect(await inspect(query)).toEqual({ error: expect.any(String) });
      }
      for (const [query, command] of [
        ['tool project add --input {"name":"--help"}', 'add-project {"name":"--help"}'],
        ['tool goal list', 'goals'],
        ['cli task delete --input {"item_id":"row"}', 'delete {"item_id":"row"}'],
        ['tool run start --input {}', 'run'],
        ['tool goal get goal_1', 'goal goal_1'],
        ['delete-goal {"goal_id":"row"}', 'delete-goal {"goal_id":"row"}'],
      ]) expect(await inspect(query)).toEqual({ command });
      expect(await inspect('private-argument', 'other')).toHaveProperty('error');
      expect(log).toHaveBeenLastCalledWith(expect.objectContaining({
        event:'client-command-failed',verb:'work-inspect',stage:'validate',status:409,
      }));
      const logged = JSON.stringify(log.mock.calls);
      expect(logged).not.toContain(token);
      expect(logged).not.toContain('private-argument');
      expect(execute).not.toHaveBeenCalled();
    } finally { await server.close(); await rm(directory, { recursive: true, force: true }); }
  });
  it('returns allow-once through the actual HTTP approval channel without cancelling consent', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'client-approval-'));
    let shown!: () => void;
    const ready = new Promise<void>(resolve => { shown = resolve; });
    const dialogs = new ApprovalDialogs(view => { if (view) shown(); });
    const approval = new ToolApproval(input => dialogs.request(input));
    const server = new ClientCommandServer(path.join(directory, 'client.json'), () => 'fixture', (request, signal) => approval.request(request, signal));
    try {
      await server.start();
      const { port, token } = JSON.parse(await readFile(path.join(directory, 'client.json'), 'utf8'));
      const post = () => fetch(`http://127.0.0.1:${port}/command`, { method:'POST', headers:{authorization:`Bearer ${token}`}, body:JSON.stringify({
        endpoint:'fixture',verb:'security-approve',args:JSON.stringify({tool:'portal_exec',workspace:directory,arguments:{command:'echo approved'}}),
      }) }).then(res => res.json());
      const response = post();
      await ready;
      const firstId = dialogs.current()!.id;
      const concurrent = post();
      dialogs.answer(firstId, true);
      expect(await response).toEqual({text:'allow-once'});
      await vi.waitFor(() => expect(dialogs.current()?.id).toBeTruthy());
      expect(dialogs.current()!.id).not.toBe(firstId);
      dialogs.answer(dialogs.current()!.id, true);
      expect(await concurrent).toEqual({text:'allow-once'});
      expect(dialogs.current()).toBeNull();
    } finally { await server.close(); await rm(directory, {recursive:true,force:true}); }
  });
  it('uses explicit or calling scene, gives actionable empty/missing errors', async () => {
    expect(await handleClientCommand(history, 'context', '', 'a')).toContain('Scene a');
    expect(await handleClientCommand(history, 'context', ' b ', 'a')).toContain('Scene b');
    expect(await handleClientCommand(history, 'context', 'empty')).toContain('no locally cached');
    await expect(handleClientCommand(history, 'context', '')).rejects.toThrow('No calling scene');
    await expect(handleClientCommand(history, 'context', 'a b')).rejects.toThrow('Usage');
    await expect(handleClientCommand(history, 'scenes', 'extra')).rejects.toThrow('Usage');
    await expect(handleClientCommand(history, 'shell', 'echo bad')).rejects.toThrow('unknown');
  });
  it('lists activity and counts and bounds large Unicode messages', async () => {
    const scenes = await handleClientCommand(history, 'scenes', '');
    expect(scenes.indexOf('b — 讨论')).toBeLessThan(scenes.indexOf('a |'));
    expect(scenes).toContain('messages: 3');
    const output = await handleClientCommand({ ...history, context: async () => Array.from({ length: 50 }, (_, seq) => ({ seq, role: 'being', content: '文'.repeat(50_000) })) }, 'context', 'a');
    expect(output.length).toBeLessThan(49_000);
    expect(output).toContain('[truncated]');
  });
  it('authenticates local requests and rejects Being changes before and during reads', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'client-commands-'));
    let endpoint = 'https://fixture.test/a';
    let switchDuringRead = false;
    const server = new ClientCommandServer(path.join(directory, 'client.json'), () => endpoint, async request => {
      if (switchDuringRead) endpoint = 'https://fixture.test/b';
      return handleClientCommand(history, request.verb, request.args, request.sceneId);
    });
    try {
      await server.start();
      const { port, token } = JSON.parse(await readFile(path.join(directory, 'client.json'), 'utf8'));
      const post = (authorization = `Bearer ${token}`, override = {}) => fetch(`http://127.0.0.1:${port}/command`, { method: 'POST', headers: { authorization }, body: JSON.stringify({ endpoint: 'https://fixture.test/a', verb: 'context', args: '', sceneId: 'a', ...override }) });
      expect((await post('bad')).status).toBe(403);
      expect((await post(undefined, { endpoint: 'https://fixture.test/b' })).status).toBe(409);
      expect((await (await post()).json()).text).toContain('你好');
      switchDuringRead = true;
      expect((await post()).status).toBe(409);
    } finally { await server.close(); await rm(directory, { recursive: true, force: true }); }
  });
});
