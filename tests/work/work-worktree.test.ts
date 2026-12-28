import { execFile } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { WorkNetwork } from '../../desktop/main/work/network';
import { prepareTaskWorktree } from '../../desktop/main/work/worktree';

const exec = promisify(execFile);

it('dispatches independent website tasks in separate Git branches and keeps their project and review files together', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'being-worktrees-')));
  const project = path.join(directory, '网站 项目');
  const git = (...args: string[]) => exec('git', ['-C', project, ...args]);
  const endpoint = 'test';
  const dispatches: string[] = [];
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ endpoint, directory, pid: 7 }), async (_url, request) => {
    const { workdir } = JSON.parse(String(request?.body));
    dispatches.push(workdir);
    return Response.json({ task_id: 'sub_' + dispatches.length }, { status: 201 });
  });
  network.sceneIds = () => ['scene'];
  network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: true });
  const request = (url: string, method = 'GET', data?: object) => network.handle(new Request('beings://desktop/api/' + url, {
    method, headers: { 'X-Being-Endpoint': endpoint }, body: data && JSON.stringify(data),
  }));
  try {
    await exec('git', ['init', '-q', project]);
    await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
    await writeFile(path.join(directory, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 7000, token: 'fixture' }));
    const { id: projectId } = await (await request('subagent/projects', 'POST', { directory: project })).json();
    const create = (title: string) => network.context('create ' + JSON.stringify({ projectId, executor: 'internal', isolated: true, title }), undefined, 'scene').then(JSON.parse);
    const [home, examples] = await Promise.all([create('首页预览'), create('案例展示')]);
    const run = (id: string) => request('work/items/' + id + '/runs', 'POST', { scene_id: 'scene' });
    const empty = await run(home.id);
    expect(empty.status).toBe(422);
    expect(await empty.text()).toContain('首次 Git 提交');
    await writeFile(path.join(project, 'index.html'), 'baseline');
    await git('add', 'index.html');
    await git('-c', 'user.name=Tests', '-c', 'user.email=tests@localhost', 'commit', '-qm', 'baseline');
    // Both git worktree add commands now need the shared repository config lock.
    await git('config', 'branch.autoSetupMerge', 'always');
    await writeFile(path.join(project, 'index.html'), 'local edits');
    const responses = await Promise.all([run(home.id), run(examples.id)]);
    const snapshot = await network.snapshot();
    const errors = snapshot.items!.map(item => item.launches?.at(-1)?.error).filter(Boolean);
    expect(responses.map(response => response.status), errors.join('\n')).toEqual([201, 201]);
    expect(new Set(dispatches).size).toBe(2);
    expect(snapshot.projects.map(p => p.id)).toEqual([projectId]);
    for (const item of snapshot.items!) {
      const workspace = item.workspace!;
      expect(dispatches).toContain(workspace.directory);
      expect((await git('-C', workspace.directory, 'branch', '--show-current')).stdout.trim()).toBe(workspace.branch);
      expect(await readFile(path.join(workspace.directory, 'index.html'), 'utf8')).toBe('baseline');
      await writeFile(path.join(workspace.directory, 'index.html'), item.title);
      expect(await prepareTaskWorktree(project, { ...item, title: '改名后验收' })).toEqual(workspace);
      const add = (value: string) => request('work/items/' + item.id + '/artifacts', 'POST', { value });
      expect((await add('index.html')).status).toBe(409);
      const artifact = await add(path.join(workspace.directory, 'index.html'));
      expect(artifact.status).toBe(201);
      expect((await artifact.json()).artifacts).toContain(path.join(workspace.directory, 'index.html'));
      const moved = await request('work/items/' + item.id, 'PATCH', { isolated: false });
      expect(moved.status).toBe(409);
    }
    expect(await readFile(path.join(project, 'index.html'), 'utf8')).toBe('local edits');
    expect((await git('status', '--porcelain')).stdout.trimEnd()).toBe(' M index.html');
    const first = snapshot.items![0];
    await git('-C', first.workspace!.directory, 'switch', '-qc', 'other');
    await expect(prepareTaskWorktree(project, first)).rejects.toThrow('切换了分支');
  } finally { await rm(directory, { recursive: true, force: true }); }
});
