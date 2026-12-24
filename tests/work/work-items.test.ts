import { workInputReceipt } from '../../desktop/shared/work/prompts';
import { execFileSync } from 'node:child_process';
import { expect, it, vi } from 'vitest';
import { unzipSync, zipSync } from 'fflate';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { archiveWorkDeliveries } from '../../desktop/main/work/deliveries';
import { workCliCommand } from '../../desktop/main/work/commands';
import { resultWithPortalCallback } from '../../desktop/main/work/queries/results';
import { currentWorkEndpoint } from '../../desktop/main/work/runtime';
import { parseConnection } from '../../desktop/main/chat/connection';
import { permissionSubject } from '../../desktop/main/portal/service-record';
import { WorkNetwork } from '../../desktop/main/work/network';
import { WorkItems } from '../../desktop/main/work/items';
import * as snapshots from '../../desktop/main/work/queries/snapshot';
import * as portal from '../../desktop/main/work/portal';
import * as sessions from '../../desktop/main/work/runs/sessions';
import { AgentBridge } from '../../desktop/main/agent-bridge/registry';
import { AgentError } from '../../desktop/main/agent-bridge/protocol';
import type { AgentAdapter } from '../../desktop/main/agent-bridge/types';
import type { SceneTask, SubagentTaskDetail } from '../../desktop/shared/subagent/tasks';
import { submittedWorkSplits } from '../../desktop/shared/work/split';
import { workAcceptanceEffects, type WorkItem, type WorkItemFields } from '../../desktop/shared/work/domain';

it('publishes identical parallel deliveries once without replacing a changed archive', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-archive-')));
  try {
    const archive = path.join(root, 'archive');
    const inputs = [path.join(root, 'a'), path.join(root, 'b')];
    const [a, b] = await Promise.all(inputs.map(async directory => {
      await mkdir(directory);
      await writeFile(path.join(directory, 'report.txt'), 'same');
      return (await archiveWorkDeliveries(archive, directory, '[result](report.txt)'))[0];
    }));
    expect(a.source).not.toBe(b.source);
    expect(a.path).toBe(b.path);
    await writeFile(a.source, 'edit');
    expect(await readFile(a.path, 'utf8')).toBe('same');
    await writeFile(a.path, 'user');
    await expect(archiveWorkDeliveries(archive, inputs[1], '[result](report.txt)')).rejects.toThrow();
    expect(await readFile(a.path, 'utf8')).toBe('user');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('archives the declared output without capturing a parallel task or its reference page', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-parallel-files-')));
  try {
    for (const name of ['home-card.html', 'data.csv', 'case-card.html', 'index.html']) await writeFile(path.join(root, name), name);
    const summary = '| 项目 | 结果 |\n|---|---|\n| 新增文件 | `home-card.html` |\n\n并行任务正在改 `case-card.html`。来源为 `index.html`。另附[数据](data.csv)。';
    const files = await archiveWorkDeliveries(path.join(root, 'archive'), root, summary);
    expect(files.map(file => file.name)).toEqual(['home-card.html','data.csv']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.each(['交付文件：', '已新建 '])('uses the %s delivery paragraph instead of unchanged files mentioned in a scope check', async prefix => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-delivery-scope-')));
  try {
    await writeFile(path.join(root, 'REVIEW-1208-R1.txt'), 'REVIEW-SUBAGENT-OK\n');
    await writeFile(path.join(root, 'previous.txt'), 'Earlier delivery');
    const summary = `## Result\n\n${prefix}\`${path.join(root, 'REVIEW-1208-R1.txt')}\`，未改动目录内任何已有文件。\n\n- 范围核对：目录内仅有原文件 \`previous.txt\`（sha256 与 mtime 均未变）和本任务新建的 \`REVIEW-1208-R1.txt\`，未修改/新建其他文件`;
    const files = await archiveWorkDeliveries(path.join(root, 'archive'), root, summary);
    expect(files.map(file => file.name)).toEqual(['REVIEW-1208-R1.txt']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('archives a workdir file when the entire reply is its absolute path', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work delivery path ')));
  try {
    const output = path.join(root, 'delivery.txt');
    await writeFile(output, 'Confirmed delivery');
    const [file] = await archiveWorkDeliveries(path.join(root, 'archive'), root, output);
    expect(file).toMatchObject({ name: 'delivery.txt', source: output });
    expect(await readFile(file!.path, 'utf8')).toBe('Confirmed delivery');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('includes standalone companion files beside a linked report', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-companions-')));
  try {
    for (const name of ['report.md', 'data.csv', 'input.txt']) await writeFile(path.join(root, name), name);
    const files = await archiveWorkDeliveries(path.join(root, 'archive'), root, '[报告](report.md)\n\ndata.csv\n\n参考 `input.txt`。');
    expect(files.map(file => file.name)).toEqual(['report.md', 'data.csv']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('archives standalone script, data and image paths from a mixed delivery', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-mixed-')));
  try {
    const names = ['calculate_fee.py', 'rate.txt', 'fee.json', '核对.ts', '结果截图.jpg'];
    for (const name of names) await writeFile(path.join(root, name), name);
    const files = await archiveWorkDeliveries(path.join(root, 'archive'), root, names.join('\n'));
    expect(files.map(file => file.name)).toEqual(names);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('keeps every version of the relative Office paths in a Pi result and a mixed deliverables list', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-office-')));
  const names = ['现金流 2026.xlsx', '季度说明.docx', '管理层 汇报.pptx'];
  const paths = names.map(name => '导出/' + name);
  const summaries = [
    '## Result\n\n' + paths.join('\n'),
    [
      '## Result\n',
      '交付文件：',
      '- ' + paths[0],
      '- `' + paths[1] + '`',
      '- [汇报](导出/管理层%20汇报.pptx)',
      '- 输入示例\n  ~~~\n  原始数据.csv\n  ~~~',
      '\n参考 `原始数据.csv`。',
    ].join('\n'),
  ];
  try {
    await mkdir(path.join(root, '导出'));
    await writeFile(path.join(root, '原始数据.csv'), 'input');
    const revisions = [];
    for (const [version, summary] of summaries.entries()) {
      for (const file of paths)
        await writeFile(path.join(root, file), zipSync({ 'revision.txt': Buffer.from(file + version) }));
      const files = await archiveWorkDeliveries(path.join(root, 'archive'), root, summary);
      revisions.push(files);
    }
    expect(revisions.map(files => files.map(file => file.name))).toEqual([names, names]);
    for (const [version, files] of revisions.entries()) {
      for (const [index, file] of files.entries())
        expect(Buffer.from(unzipSync(await readFile(file.path))['revision.txt']).toString()).toBe(paths[index] + version);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('keeps the offline package and its assets across three delivery revisions', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-offline-')));
  const names = ['showcase.zip', 'styles.css', 'filter.js'];
  const references = names.map(name => '`' + name + '`').join('、');
  try {
    const revisions = [];
    const styles = ['body { margin: 0 }', 'body { margin: 1rem }', 'body { margin: 1rem }'];
    const filters = ['showAll()', 'showAll()', 'showSelected()'];
    for (let version = 0; version < styles.length; version++) {
      const assets = { 'styles.css': Buffer.from(styles[version]), 'filter.js': Buffer.from(filters[version]) };
      await writeFile(path.join(root, 'showcase.zip'), zipSync(assets));
      for (const [name, bytes] of Object.entries(assets)) await writeFile(path.join(root, name), bytes);
      const files = await archiveWorkDeliveries(path.join(root, 'archive'), root, references);
      expect(files.map(file => file.name)).toEqual(names);
      revisions.push(files);
    }
    for (const [version, [zip, css, js]] of revisions.entries()) {
      const archive = unzipSync(await readFile(zip.path));
      expect(Buffer.from(archive['styles.css']).toString()).toBe(styles[version]);
      expect(Buffer.from(archive['filter.js']).toString()).toBe(filters[version]);
      expect(await readFile(css.path, 'utf8')).toBe(styles[version]);
      expect(await readFile(js.path, 'utf8')).toBe(filters[version]);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.each(['交付文件：', '## 交付物', '**Deliverables**:'])('archives filenames and links listed under %s', async heading => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-delivery-list-')));
  try {
    for (const name of ['report.md', 'data.csv', 'previous.txt']) await writeFile(path.join(root, name), name);
    const summary = heading + '\n\n- [报告](report.md)\n- `data.csv`\n\n参考了旧文件 `previous.txt`。';
    const files = await archiveWorkDeliveries(path.join(root, 'archive'), root, summary);
    expect(files.map(file => file.name)).toEqual(['report.md', 'data.csv']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.each([
  'foreground',
  'background',
  'during-read',
  'during-save',
  'snapshot',
  'remote-408',
  'remote-429',
  'remote-503',
  'remote-409',
])('isolates queued Work and callbacks throughout a same-address %s takeover', async (mode) => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-capacity-')));
  const owner = parseConnection('https://example.org/work/?token=owner');
  const otherAccount = parseConnection('https://example.org/work/?token=other');
  const { endpoint } = owner;
  const pid = 7;
  const callbackOwners: string[] = [];
  let engine = owner;
  let connection = owner;
  let connectionRevision = crypto.randomUUID();
  const runtime = () =>
    currentWorkEndpoint(
      directory,
      { connection, connectionRevision, snapshotSettings: { workspace: directory } },
      {
        state: {
          phase: 'connected',
          message: '',
          logs: [],
          pid,
          beingEndpoint: endpoint,
          runtimePath: directory,
          managed: true,
        },
        runningSubject: mode !== 'background' ? permissionSubject(engine) : undefined,
      },
      {
        state: {
          pid: mode === 'background' ? pid : undefined,
          supported: true,
          enabled: true,
          installed: true,
          running: true,
          existing: false,
          message: '',
        },
        installedService:
          mode === 'background'
            ? {
                root: directory,
                existing: false,
                label: 'service',
                file: '',
                beingEndpoint: endpoint,
                environment: { HEART_PORTAL_PERMISSION_SUBJECT: permissionSubject(engine) },
              }
            : null,
      },
    );

  const tasks: SceneTask[] = Array.from({ length: 6 }, (_, i) => ({
    id: 'sub_busy' + i,
    sceneId: 'another-scene',
    status: 'running',
    createdAt: Date.now(),
  }));
  const busy = {
    isError: true,
    content: [
      {
        type: 'text',
        text: '6/6 sub-agent tasks already running; retry after a running task completes',
      },
    ],
  };
  let ready = true;
  const prompts: string[] = [];
  const fetcher = vi.fn<typeof fetch>(async (_, init) => {
    const { brief, event_id } = JSON.parse(String(init?.body));
    if (event_id) {
      callbackOwners.push(permissionSubject(engine));
      if (mode.startsWith('remote-') && callbackOwners.length === 1) return new Response(null, { status: Number(mode.slice(7)) });
      return Response.json({ delivered: true });
    }
    if (tasks.length >= 6) return Response.json(busy, { status: 409 });
    prompts.push(brief);
    const id = 'sub_resume' + prompts.length;
    tasks.push({ id, sceneId: 'scene', status: 'running', createdAt: Date.now() });
    return Response.json({ task_id: id }, { status: 201 });
  });
  const desktop = () => {
    const network = new WorkNetwork(() => 'beings://desktop/', runtime, fetcher);
    network.confirmCommand = async () => true;
    network.sceneIds = () => ['scene', 'another-scene'];
    network.readTasks = async () => ({ endpoint, tasks, subagentReady: ready });
    return network;
  };
  let network = desktop();
  const request = (resource: string, body?: object, method = body ? 'POST' : 'GET') =>
    network.handle(
      new Request('beings://desktop/api/work/' + resource, {
        method,
        headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
      }),
    );
  const create = async (title: string) =>
    (await (await request('items', { title, stage: 'todo' })).json()).id;
  try {
    await writeFile(
      path.join(directory, '.portal-ready.json'),
      JSON.stringify({ pid: 7, nonce: 'fixture' }),
    );
    await writeFile(
      path.join(directory, '.portal-work.json'),
      JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture' }),
    );

    const first = await create('only for the first account');
    const receipt = await request('items/' + first + '/runs', {
      executor: 'internal',
      scene_id: 'scene',
      request_id: 'scoped',
    });
    expect(receipt.status).toBe(202);
    tasks.length = 0;
    tasks.push({
      id: 'sub_done',
      sceneId: 'scene',
      status: 'failed',
      error: 'previous result',
      createdAt: Date.now(),
      endedAt: Date.now() + 1,
    });
    ready = false;
    await network.collectResults();
    expect((await network.snapshot()).results?.entries).toHaveLength(1);
    await new WorkItems(
      path.join(directory, 'work-projects', 'items'),
      undefined,
      permissionSubject(owner),
    ).update(endpoint, (data) => {
      data.results.push({
        id: 'agent_codex_work:turn',
        taskId: 'agent_codex_work',
        sceneId: 'scene',
        executor: 'codex',
        status: 'done',
        title: 'owner',
        summary: 'private',
        at: Date.now(),
      });
    });
    engine = connection = otherAccount;
    connectionRevision = crypto.randomUUID();
    ready = true;
    tasks.length = 0;
    await network.collectResults();
    const other = await network.snapshot();
    expect.soft(other.items).toEqual([]);
    expect.soft(other.results?.entries).toEqual([]);
    expect.soft(prompts).toEqual([]);
    connection = owner;
    connectionRevision = crypto.randomUUID();
    network = desktop();
    await network.collectResults();
    expect.soft(prompts).toEqual([]);
    expect.soft(callbackOwners).toEqual([]);
    engine = owner;
    if (mode === 'snapshot') {
      const snapshot = snapshots.dispatchSnapshot;
      const interrupt = vi
        .spyOn(snapshots, 'dispatchSnapshot')
        .mockImplementationOnce(async (...args) => {
          const data = await snapshot(...args);
          connection = otherAccount;
          connectionRevision = crypto.randomUUID();
          return data;
        });
      try {
        await network.collectResults();
        expect(interrupt).toHaveBeenCalled();
      } finally {
        interrupt.mockRestore();
        connection = owner;
        connectionRevision = crypto.randomUUID();
      }
      network = desktop();
      expect
        .soft(
          (await network.snapshot()).items?.find((item) => item.id === first)?.launches?.at(-1)
            ?.status,
        )
        .toBe('queued');
    }
    if (mode.startsWith('during-')) {
      const actual = portal.portalRequest;
      const interrupted = new Set<string>();
      const send = vi.spyOn(portal, 'portalRequest').mockImplementation(async (...args) => {
        const route = args[2];
        const change = () => {
          interrupted.add(route);
          connection = otherAccount;
          connectionRevision = crypto.randomUUID();
        };
        const launch = args[6];
        if (mode === 'during-save' && launch?.beforePortalSubmit) {
          const save = launch.beforePortalSubmit;
          launch.beforePortalSubmit = async (admission) => {
            await save(admission);
            change();
          };
        } else change();
        try {
          return await actual(...args);
        } finally {
          connection = owner;
          connectionRevision = crypto.randomUUID();
        }
      });
      try {
        await network.collectResults();
      } finally {
        send.mockRestore();
      }
      expect(interrupted).toEqual(new Set(['/api/subagent/tasks', '/api/subagent/results']));
      const paused = await network.snapshot();
      expect
        .soft(paused.items?.find((item) => item.id === first)?.launches?.at(-1)?.status)
        .toBe('queued');
      expect
        .soft(
          paused.results?.entries.find((item) => item.id === 'agent_codex_work:turn')?.delivery
            ?.unconfirmed,
        )
        .not.toBe(true);
      expect.soft(prompts).toEqual([]);
      expect.soft(callbackOwners).toEqual([]);
      network = desktop();
    }
    await network.collectResults();
    await network.collectResults();
    if (mode.startsWith('remote-')) {
      network = desktop();
      const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60000);
      try {
        await network.collectResults();
      } finally {
        now.mockRestore();
      }
      const review = (await network.snapshot()).results?.entries.find(
        (item) => item.id === 'agent_codex_work:turn',
      );
      expect.soft(review?.portalCallback).toBe('sent');
      expect.soft(review?.delivery?.retryAt).toBeUndefined();
    }
    expect.soft(prompts).toHaveLength(1);
    const subject = permissionSubject(owner);
    expect(callbackOwners).toEqual(mode.startsWith('remote-') ? [subject, subject] : [subject]);
    expect((await network.snapshot()).results?.entries).toHaveLength(2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('queues saturated internal launches without blockers and drains once per available slot across restart', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-capacity-')));
  const endpoint = 'fixture';
  const tasks: SceneTask[] = Array.from({ length: 6 }, (_, i) => ({
    id: 'sub_busy' + i, sceneId: 'another-scene', status: 'running', createdAt: Date.now(),
  }));
  const busy = { isError: true, content: [{ type: 'text', text: '6/6 sub-agent tasks already running; retry after a running task completes' }] };
  let ready = true;
  const prompts: string[] = [];
  const popups = vi.fn();
  const fetcher = vi.fn<typeof fetch>(async (_, init) => {
    const { brief } = JSON.parse(String(init?.body));
    if (brief.includes('环境错误')) return Response.json({ isError: true, content: [{ type: 'text', text: '没有执行权限' }] }, { status: 409 });
    if (tasks.length >= 6) return Response.json(busy, { status: 409 });
    prompts.push(brief);
    const id = 'sub_resume' + prompts.length;
    tasks.push({ id, sceneId: 'scene', status: 'running', createdAt: Date.now() });
    return Response.json({ task_id: id }, { status: 201 });
  });
  const desktop = () => {
    const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, pid: 7, endpoint }), fetcher);
    network.confirmCommand = async () => true;
    network.sceneIds = () => ['scene', 'another-scene'];
    network.readTasks = async () => ({ endpoint, tasks: ready ? tasks : [], subagentReady: ready });
    network.onBlockersChanged = popups;
    return network;
  };
  let network = desktop();
  const request = (resource: string, body?: object, method = body ? 'POST' : 'GET') =>
    network.handle(new Request('beings://desktop/api/work/' + resource, {
      method, headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
    }));
  const create = async (title: string) => (await (await request('items', { title, stage: 'todo' })).json()).id;
  try {
    await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
    await writeFile(path.join(directory, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture' }));
    const first = await create('工具执行与持续工作验收标准');
    const prior = await create('待复查的材料');
    const waiting = await create('汇总材料');
    const second = await create('下一项');
    const stop = await create('不再需要');
    const run = (id: string) => request(`items/${id}/runs`, { executor: 'internal', scene_id: 'scene', request_id: 'batch-one', instruction: '保留补充要求' });
    const receipt = await run(first);
    expect(receipt.status).toBe(202);
    expect(await receipt.json()).toMatchObject({ status: 'queued', work_id: first, request_id: 'batch-one' });
    expect((await run(first)).status).toBe(202);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const dependencies = (dependsOn: string[]) => request(`items/${waiting}/automation`, { scene_id: 'scene', dependsOn });
    expect((await request(`items/${prior}`, { stage: 'done' }, 'PATCH')).ok).toBe(true);
    expect((await dependencies([prior])).ok).toBe(true);
    expect((await run(waiting)).status).toBe(202);
    expect((await request(`items/${prior}`, { stage: 'todo' }, 'PATCH')).ok).toBe(true);
    expect((await run(second)).status).toBe(202);
    expect((await run(stop)).status).toBe(202);
    expect((await request('items/batch', { ids: [stop], stage: 'cancelled' })).ok).toBe(true);
    expect(popups).not.toHaveBeenCalled();
    network = desktop();
    const requests = fetcher.mock.calls.length;
    await network.collectResults();
    await network.collectResults();
    expect(fetcher).toHaveBeenCalledTimes(requests);
    expect((await (await request('items/' + first + '/dispatch')).json()).status).toBe('queued');
    tasks.shift();
    // A restarted Portal already has a PID while its Pi runtime is still connecting.
    ready = false;
    await network.collectResults();
    expect((await (await request('items/' + first + '/dispatch')).json()).status).toBe('queued');
    expect(fetcher).toHaveBeenCalledTimes(requests);
    expect(popups).not.toHaveBeenCalled();
    ready = true;
    await Promise.all([network.collectResults(), network.collectResults()]);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('工具执行与持续工作验收标准');
    expect(prompts[0]).toContain('保留补充要求');
    expect(await (await run(first)).json()).toMatchObject({ status: 'started', task_id: 'sub_resume1' });
    // The queued task with a reopened prerequisite must leave the free slot for the next task.
    tasks.shift();
    await network.collectResults();
    await network.collectResults();
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('下一项');
    expect((await (await request(`items/${waiting}/dispatch`)).json()).status).toBe('queued');
    expect(JSON.parse(await network.context('share ' + JSON.stringify({ item_id: waiting }))).content).toContain('等待前置');
    expect((await request(`items/${prior}`, undefined, 'DELETE')).ok).toBe(true);
    network = desktop();
    expect(await (await request(`items/${waiting}/dispatch`)).json()).toMatchObject({
      status: 'failed', request_id: 'batch-one', error: expect.stringContaining('前置任务已删除'),
    });
    expect((await run(waiting)).status).toBe(409);
    expect((await dependencies([])).ok).toBe(true);
    tasks.shift();
    await network.collectResults();
    expect(prompts).toHaveLength(2);
    expect((await run(waiting)).status).toBe(201);
    expect(prompts[2]).toContain('汇总材料');
    expect(popups).not.toHaveBeenCalled();
    const bad = await run(await create('环境错误'));
    expect(bad.status).toBe(409);
    expect(await bad.json()).toEqual({ isError: true, content: [{ type: 'text', text: '没有执行权限' }] });
    expect(popups).toHaveBeenCalledTimes(1);
    expect(await (await request('blockers')).json()).toMatchObject([{ reason: '没有执行权限' }]);
    const revoked=await create('关闭前排队');
    expect((await run(revoked)).status).toBe(202);
    const cutoff=Date.now();
    tasks.shift();
    network=desktop();
    network.readTasks=async()=>({endpoint,tasks,subagentReady:true,subagentEnabled:true,subagentDisabledAt:cutoff});
    const priorRequests=fetcher.mock.calls.length;
    await network.collectResults();
    await network.collectResults();
    expect((await (await request('items/'+revoked+'/dispatch')).json()).status).toBe('failed');
    expect(fetcher).toHaveBeenCalledTimes(priorRequests);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('keeps Pi queue order after a competing launch and immediately reuses a rejected slot', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-queue-order-')));
  const endpoint = 'fixture';
  const attempts: string[] = [];
  let full = true;
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, pid: 7, endpoint }), async (_, init) => {
    const { brief } = JSON.parse(String(init?.body));
    attempts.push(brief);
    if (full) return Response.json({ isError: true, content: [{ type: 'text', text: '执行名额已满' }],
      structuredContent: { code: 'subagent_capacity_reached', capacity: 1 } }, { status: 409 });
    if (brief.includes('第一项')) return Response.json({ error: '没有执行权限' }, { status: 409 });
    return Response.json({ task_id: 'sub_next' });
  });
  network.sceneIds = () => ['scene'];
  network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: true });
  const command = async (verb: string, input: object) => JSON.parse(await network.context(verb + ' ' + JSON.stringify(input), undefined, 'scene'));
  try {
    await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
    await writeFile(path.join(directory, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture' }));
    const first = await command('create', { title: '第一项', executor: 'internal' });
    const second = await command('create', { title: '第二项', executor: 'internal' });
    for (const item of [first, second]) expect((await command('run', { item_id: item.id })).status).toBe('queued');
    await network.collectResults();
    expect(attempts).toHaveLength(3);
    full = false;
    await network.collectResults();
    expect(attempts.slice(2)).toEqual([expect.stringContaining('第一项'), expect.stringContaining('第一项'), expect.stringContaining('第二项')]);
    const { items } = await network.snapshot();
    expect(items?.find(row => row.id === first.id)?.launches?.at(-1)).toMatchObject({ status: 'failed', error: '没有执行权限' });
    expect(items?.find(row => row.id === second.id)?.runIds).toEqual(['sub_next']);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it.each(['internal', 'codex', 'deepseek'])('reconciles an accepted %s launch and preserves the goal revisions of both HTML deliveries', async executor => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-reconcile-')));
  const endpoint = 'fixture';
  const runtime = () => ({ directory, pid: 7, endpoint });
  const root = executor === 'internal' ? 'sub_fixture' : `agent_${executor}_native`;
  const results = new Map<string, SubagentTaskDetail>();
  const tasks: SceneTask[] = [];
  const html = path.join(directory, '议程 (活动).html');
  const related = path.join(directory, 'sign-in.html');
  let followUp = '';
  const createTask = (id: string, session: string, parentTaskId?: string) => {
    const task: SceneTask = { id, session, parentTaskId, workdir: directory, sceneId: 'scene', status: 'running', createdAt: Date.now() };
    tasks.push(task);
    return task;
  };
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    if (String(url).endsWith('/results')) return Response.json({ delivered: true });
    if (String(url).endsWith('/messages')) {
      followUp = JSON.parse(String(init?.body)).message;
      createTask('sub_followup', tasks[0].session!, root);
      return Response.json({ task_id: 'sub_followup' });
    }
    const key = new Headers(init?.headers).get('X-Work-Launch');
    expect(key).toMatch(/^[a-f0-9-]{36}$/);
    createTask(root, `work-${key}`);
    return new Response('accepted then gateway timed out', { status: 504, headers: { 'Content-Type': 'text/plain' } });
  });
  const turns: NonNullable<SubagentTaskDetail['turns']> = [];
  const nativeStart = vi.fn<AgentAdapter['start']>(async (_directory, message, _model, onCreated) => {
    await onCreated?.('native');
    const task = createTask(root, 'native');
    turns.push({ task: { ...task, id: `${root}:first` }, steps: [{ at: task.createdAt, kind: 'started', input: message }] });
    throw new AgentError('accepted then gateway timed out', 504);
  });
  const bridge = new AgentBridge([{
    id: executor, name: executor, status: async () => ({ id: executor, name: executor, available: true }),
    list: async () => ({ projects: [], tasks: tasks.map(task => ({ ...task, executor, nativeId: 'native' })) }),
    start: nativeStart, read: async () => ({ taskId: root, steps: [], turns }),
    send: async (_id, message) => { followUp = message; return { turnId: 'second' }; }, cancel: async () => {}, close: () => {},
  }]);
  const createNetwork = () => {
    const network = new WorkNetwork(() => 'beings://desktop/', runtime, fetcher);
    network.sceneIds = () => ['scene'];
    network.readTasks = async () => ({ endpoint, tasks: executor === 'internal' ? tasks : [], subagentReady: true });
    network.readDetails = async (_endpoint, ids) => ids.flatMap(id => results.get(id) || []);
    if (executor !== 'internal') network.bridge = bridge;
    return network;
  };
  let network = createNetwork();
  const request = (url: string, method = 'GET', body?: object, headers?: Record<string, string>) => network.handle(new Request(`beings://desktop/api/${url}`, {
    method, headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body),
  }));
  try {
    await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
    await writeFile(path.join(directory, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture' }));
    const goalFields = { title: '筹备社区开放日', outcome: '离线管理开放日', acceptanceCriteria: ['志愿者能在手机查看'], status: 'active' };
    const goal = JSON.parse(await network.context(`create-goal ${JSON.stringify(goalFields)}`, undefined, 'scene'));
    expect(goal).toMatchObject({ version: 1, work_url: `beings://work/${goal.id}` });
    expect(JSON.parse(await network.context('goals'))).toMatchObject([{ id: goal.id }]);
    const supporting = await (await request('work/goals', 'POST', {
      ...goalFields, title: '另一个受支持的目标', outcome: '不参与此任务的执行要求', acceptanceCriteria: ['单独验收'],
    })).json();
    const project = await (await request('subagent/projects', 'POST', { directory })).json();
    expect(project.goalId).toBeUndefined();
    const linked = JSON.parse(await network.context(`link-project ${JSON.stringify({ project_id: project.id, goal_id: goal.id })}`));
    expect(linked).toMatchObject({ id: project.id, goalId: goal.id });
    const plan = { title: '会议议程', description: '会议议程', executor, projectId: project.id, stage: 'todo', priority: 'none', labels: [], dueDate: '', parentId: '',
      goal: '离线浏览议程', specification: '带分类筛选', acceptanceCriteria: ['有空态'], goalIds: [supporting.id] };
    const item = await (await request('work/items', 'POST', plan)).json();
    const launch = await request(`work/items/${item.id}/runs`, 'POST', { scene_id: 'scene', instruction: plan.specification });
    expect(launch.status).toBe(504);
    if (executor === 'internal') expect(await launch.text()).toBe('accepted then gateway timed out');
    const launchedPrompt = executor === 'internal' ? JSON.parse(String(fetcher.mock.calls[0][1]?.body)).brief : nativeStart.mock.calls[0][1];
    expect(launchedPrompt).toBe('任务：会议议程\n交付：离线浏览议程\n带分类筛选\n验收：有空态\n' + workInputReceipt);
    const changedGoal = { ...goalFields, goal_id: goal.id, expectedVersion: 1, outcome: '增加无障碍筛选提示' };
    const invalidGoal = await request(`work/goals/${goal.id}`, 'PATCH', { ...changedGoal, acceptanceCriteria: ['首页可打开', '验'.repeat(134)] });
    expect(invalidGoal.status).toBe(400);
    expect(await invalidGoal.text()).toContain('第 2 条验收条件');
    expect(JSON.parse(await network.context(`update-goal ${JSON.stringify(changedGoal)}`))).toMatchObject({ version: 2 });
    expect((await request(`work/goals/${goal.id}`, 'PATCH', changedGoal)).status).toBe(409);
    network = createNetwork();
    bridge.invalidate();
    const recovered = await (await request(`work/items/${item.id}/dispatch`)).json();
    expect(recovered).toMatchObject({ task_id: root, status: 'started', stage: 'in_progress' });
    expect(await (await request(`work/items/${item.id}/runs`, 'POST', { scene_id: 'scene' })).json()).toMatchObject({ task_id: root, status: 'started' });
    expect(tasks).toHaveLength(1);
    expect(executor === 'internal' ? fetcher : nativeStart).toHaveBeenCalledTimes(1);
    expect((await request('work/items/batch', 'POST', { ids: [item.id], stage: 'done' })).status).toBe(409);
    expect((await request('work/items/order', 'POST', { id: item.id, before: '', stage: 'done' })).status).toBe(409);
    expect((await request(`work/items/${item.id}`, 'PATCH', { ...plan, stage: 'done' })).status).toBe(409);
    const finish = async (source: string, followup = false) => {
      await writeFile(html, source);
      await writeFile(related, '<h1>另一个任务的签到页</h1>');
      const task = tasks.at(-1)!;
      const endedAt = Date.now();
      task.status = 'done';
      task.endedAt = endedAt;
      const message = { kind: 'message' as const, at: endedAt,
        output: followup ? `新版保存为 \`${html}\`。参考了[帮助](https://example.invalid/help.html)。`
          : `本轮交付：[议程](<${html}>)。同目录的 \`${related}\` 由另一项任务交付。` };
      if (executor === 'internal') results.set(task.id, { taskId: task.id, steps: [message] });
      else if (followup) turns.push({ task: { ...task, id: `${root}:second` }, steps: [message] });
      else { Object.assign(turns[0].task, { status: 'done', endedAt }); turns[0].steps.push(message); }
      bridge.invalidate();
      if (!followup) {
        const early = await request(`subagent/tasks/${root}/messages`, 'POST', { message: '增加标题搜索' });
        expect(early.status).toBe(409);
        expect(tasks).toHaveLength(1);
      }
      await network.collectResults();
    };
    const directLink = (add: boolean) => request(`work/items/${item.id}/goals`, 'PATCH', { goalId: supporting.id, add });
    expect(await (await directLink(false)).json()).toMatchObject({ id: item.id, goalIds: [] });
    await finish('<h1>首版议程</h1>');
    if (executor === 'codex') {
      // After reconnecting, Codex can lose the end state of a turn Work already collected.
      Object.assign(tasks[0], { status: 'unknown', latestTurnId: turns[0].task.id });
      turns[0].task.status = 'unknown';
      bridge.invalidate();
      expect((await network.snapshot()).tasks.find(task => task.id === root)?.status).toBe('done');
      expect(await (await request(`subagent/tasks/${root}`)).json()).toMatchObject({ turns: [{ task: { status: 'done' } }] });
    }
    expect(await (await directLink(true)).json()).toMatchObject({ id: item.id, goalIds: [supporting.id] });
    const changed = { ...plan, stage: 'review', specification: '加搜索', expectedVersion: 1 };
    expect((await request(`work/items/${item.id}`, 'PATCH', changed)).status).toBe(200);
    expect((await request(`work/items/${item.id}`, 'PATCH', changed)).status).toBe(409);
    const stale = await request(`subagent/tasks/${root}/messages`, 'POST', { message: '增加标题搜索' }, { 'X-Work-Plan-Version': '1' });
    expect(stale.status).toBe(409);
    expect(followUp).toBe('');
    const continuation = { task_id: root, scene_id: 'scene', message: '增加标题搜索' };
    await network.context(`send ${JSON.stringify(continuation)}`, undefined, 'scene');
    expect(followUp).toBe('增加标题搜索');
    if (executor === 'internal') {
      const calls = fetcher.mock.calls.filter(([url]) => String(url).endsWith('/messages'));
      expect(calls).toHaveLength(1);
      expect(JSON.parse(String(calls[0][1]?.body))).toEqual({ message: continuation.message });
    }
    expect((await request('work/items/batch', 'POST', { ids: [item.id], stage: 'done' })).status).toBe(409);
    const prematureCancel = await request('work/items/batch', 'POST', { ids: [item.id], stage: 'cancelled' });
    expect(prematureCancel.status).toBe(409);
    expect(await prematureCancel.text()).toContain('停止运行');
    await finish('<h1>新版议程</h1><input type="search">', true);
    const delivered: WorkItem = await (await request(`work/items/${item.id}`)).json();
    expect(delivered.planHistory?.map(row => row.version)).toEqual([1, 2]);
    expect(delivered.executions?.map(row => [row.planVersion, row.deliveryVersion])).toEqual([[1, 1], [2, 2]]);
    expect(delivered.goalIds).toEqual([supporting.id]);
    expect(delivered.executions?.map(row => row.goalRevision)).toEqual([{ goalId: goal.id, version: 1 }, { goalId: goal.id, version: 2 }]);
    expect(delivered.executions?.map(row => row.files?.map(file => file.source))).toEqual([[html], [html]]);
    expect(await readFile(delivered.executions![0].files![0].path, 'utf8')).toBe('<h1>首版议程</h1>');
    expect(await readFile(delivered.executions![1].files![0].path, 'utf8')).toContain('type="search"');
    const [v1, v2] = delivered.executions!;
    const selection = { source: html, resultId: v2.resultId, from: v1.resultId };
    const diff = await request(`work/items/${item.id}/file-diff`, 'POST', selection);
    expect(diff.status).toBe(200);
    expect(await diff.json()).toMatchObject({ added: 1, removed: 1, lines: expect.arrayContaining(['-<h1>首版议程</h1>']) });
    expect((await request(`work/items/${item.id}/file-diff`, 'POST', { ...selection, source: related })).status).toBe(404);
    const copy = () => request(`work/items/${item.id}/file-copy`, 'POST', { source: html, resultId: v1.resultId });
    const restored = await copy();
    expect(restored.status).toBe(201);
    expect(await readFile((await restored.json()).path, 'utf8')).toBe('<h1>首版议程</h1>');
    expect((await copy()).status).toBe(409);
    expect(await readFile(html, 'utf8')).toContain('type="search"');
    const historical = JSON.parse(await network.context(`result ${delivered.executions![0].resultId}`, undefined, 'scene'));
    expect(historical).toMatchObject({ deliveryVersion: 1, files: delivered.executions![0].files });
    const itemPath = `work/items/${item.id}`;
    await Promise.all([
      network.context('update ' + JSON.stringify({ item_id: item.id, priority: 'high' }), undefined, 'scene'),
      request(itemPath, 'PATCH', { labels: ['验收'] }),
    ]);
    expect(await (await request(itemPath)).json()).toMatchObject({ title: plan.title, priority: 'high', labels: ['验收'], stage: 'review' });
    const acceptance = `${itemPath}/acceptance`;
    const accept = { resultId: v2.resultId, expectedVersion: 2 };
    const archive = v2.files![0].path;
    const bytes = await readFile(archive);
    const tampered = Buffer.from(bytes);
    tampered[0] ^= 1;
    await writeFile(archive, tampered);
    expect((await request(`work/results/${v2.resultId}/files/0`)).status).toBe(409);
    expect((await request(`${itemPath}/file-diff`, 'POST', { ...selection, from: v2.resultId })).status).toBe(409);
    expect((await request(`${itemPath}/file-copy`, 'POST', selection)).status).toBe(409);
    expect((await request(acceptance, 'POST', accept)).status).toBe(409);
    expect((await (await request(itemPath)).json()).stage).toBe('review');
    await writeFile(archive, bytes);
    expect((await request(`work/results/${v2.resultId}/files/0`)).status).toBe(200);
    expect((await request(acceptance, 'GET')).status).toBe(405);
    expect((await request(acceptance, 'POST', { resultId: v2.resultId })).status).toBe(400);
    expect((await request(acceptance, 'POST', accept, { 'X-Being-Endpoint': 'other' })).status).toBe(409);
    expect((await request(acceptance, 'POST', { ...accept, resultId: v1.resultId })).status).toBe(409);
    expect((await request(acceptance, 'POST', { ...accept, expectedVersion: 1 })).status).toBe(409);
    expect((await request(itemPath, 'PATCH', { stage: 'done' })).status).toBe(409);
    await expect(network.context('update ' + JSON.stringify({ item_id: item.id, stage: 'done' }), undefined, 'scene')).rejects.toThrow('验收');
    expect((await request('work/items/order', 'POST', { id: item.id, before: '', stage: 'done' })).status).toBe(409);
    expect((await request('work/items/batch', 'POST', { ids: [item.id], stage: 'done' })).status).toBe(409);
    const attention = await request('work/attention');
    expect(attention.status).toBe(200);
    expect((await request('work/attention', 'POST', {})).status).toBe(405);
    expect((await request('work/attention', 'GET', undefined, { 'X-Being-Endpoint': 'other' })).status).toBe(409);
    expect(await attention.json()).toEqual(JSON.parse(await network.context('attention')));
    expect((await (await request(`work/items/${item.id}`)).json()).stage).toBe('review');
    const criterionPath = itemPath + '/criteria';
    const check = { resultId: v2.resultId, planVersion: v2.planVersion, index: 0, verdict: 'fail', evidence: '搜索无匹配结果时为空白' };
    expect((await request(criterionPath, 'POST', { ...check, resultId: v1.resultId })).status).toBe(409);
    expect((await request(criterionPath, 'POST', { ...check, planVersion: 1 })).status).toBe(409);
    expect((await request(criterionPath, 'POST', { ...check, index: 3 })).status).toBe(400);
    expect((await request(criterionPath, 'POST', { ...check, evidence: ' ' })).status).toBe(400);
    expect((await request(criterionPath, 'POST', check)).status).toBe(200);
    expect((await request(acceptance, 'POST', accept)).status).toBe(409);
    expect((await request('work/items/batch', 'POST', { ids: [item.id], stage: 'done' })).status).toBe(409);
    expect((await request(criterionPath, 'POST', { ...check, verdict: 'pass', evidence: '在 390px 窗口已显示空态说明' })).status).toBe(200);
    const [accepted, repeat] = await Promise.all([
      request(acceptance, 'POST', accept),
      network.context('accept ' + JSON.stringify({ item_id: item.id, ...accept }), undefined, 'scene').then(JSON.parse),
    ]);
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual(repeat);
    expect(repeat).toMatchObject({ id: item.id, resultId: v2.resultId, stage: 'done', acceptedDeliveryVersion: 2 });
    expect(await (await request('work/attention')).json()).toEqual([]);
    const closed = await (await request(`work/items/${item.id}`)).json() as WorkItem;
    expect(closed.planHistory).toEqual(delivered.planHistory);
    expect(closed).toMatchObject({ acceptedResultId: v2.resultId, acceptedPlanVersion: 2 });
    expect(closed.stageHistory?.filter(event => event.to === 'done')).toHaveLength(1);
    expect(JSON.parse(await network.context(`goal ${goal.id}`))).toMatchObject({ version: 2, projects: [{ id: project.id, tasks: [{ id: item.id, stage: 'done', acceptedDeliveryVersion: 2 }] }] });
    expect((await request(itemPath, 'PATCH', { stage: 'blocked' })).status).toBe(200);
    expect((await request(itemPath, 'PATCH', { stage: 'done', specification: '补充要求' })).status).toBe(409);
    expect((await request(itemPath, 'PATCH', { stage: 'done' })).status).toBe(200);
    expect((await request(`subagent/projects/${project.id}`, 'PATCH', { goalId: '', expectedGoalId: goal.id })).status).toBe(200);
    const directDelivery = (await network.snapshot()).goalTaskDeliveries?.[item.id];
    expect(directDelivery?.files).toEqual(v2.files?.map(({ name, path, source },index) => ({ name, path, source, snapshotUrl: 'beings://desktop/api/work/results/' + encodeURIComponent(v2.resultId) + '/files/' + index })));
    expect(directDelivery?.acceptance).toMatchObject({ accepted: true });
    expect(await (await directLink(false)).json()).toMatchObject({ id: item.id, goalIds: [] });
    expect((await network.snapshot()).goalTaskDeliveries?.[item.id]).toBeUndefined();
    expect(await (await request(itemPath)).json()).toMatchObject({ executions: delivered.executions, acceptedResultId: v2.resultId });
    const revised = await request(itemPath, 'PATCH', { specification: '搜索结果需支持键盘选择', expectedVersion: 2 });
    expect(await revised.json()).toMatchObject({ stage: 'review', acceptedPlanVersion: 2 });
    expect((await request(acceptance, 'POST', accept)).status).toBe(409);
    expect((await request(acceptance, 'POST', { ...accept, expectedVersion: 3 })).status).toBe(409);
    const confirmed = { ...accept, expectedVersion: 3, deliveryPlanVersion: 2 };
    expect((await request(acceptance, 'POST', confirmed)).status).toBe(200);
    expect(await (await request(itemPath)).json()).toMatchObject({ stage: 'done', acceptedPlanVersion: 3, executions: delivered.executions });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('archives a result when its task starts and finishes during a ledger read', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-fast-result-')));
  const endpoint = 'fixture';
  const html = path.join(directory, 'gallery.html');
  const tasks: SceneTask[] = [];
  let blockLedger = false;
  let ledgerReadStarted!: () => void;
  let resumeLedgerRead!: () => void;
  const readingLedger = new Promise<void>(resolve => { ledgerReadStarted = resolve; });
  const ledgerGate = new Promise<void>(resolve => { resumeLedgerRead = resolve; });
  const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
    const createdAt = Date.now();
    tasks.push({ id: 'sub_gallery', sceneId: 'scene', workdir: directory,
      session: `work-${new Headers(init?.headers).get('X-Work-Launch')}`, status: 'done', createdAt, endedAt: createdAt });
    return Response.json({ task_id: 'sub_gallery' });
  });
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint, pid: 7 }), fetcher);
  network.sceneIds = () => ['scene'];
  network.confirmCommand = async () => true;
  network.readTasks = async () => {
    if (blockLedger) {
      blockLedger = false;
      ledgerReadStarted();
      await ledgerGate;
    }
    return { endpoint, tasks, subagentReady: true };
  };
  network.readDetails = async () => [{ taskId: 'sub_gallery', steps: [{ kind: 'message', at: Date.now(), output: `[照片墙](<${html}>)` }] }];
  const command = async (args: string) => JSON.parse(await network.context(args, undefined, 'scene'));
  let collecting: Promise<void> | undefined;
  try {
    await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
    await writeFile(path.join(directory, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture' }));
    await writeFile(html, '<h1>照片墙</h1>');
    const { project } = await command(`add-project ${JSON.stringify({ directory })}`);
    const item = await command(`create ${JSON.stringify({ title: '生成照片墙', projectId: project.id, executor: 'internal' })}`);
    blockLedger = true;
    collecting = network.collectResults();
    await readingLedger;
    expect(await command(`run ${JSON.stringify({ item_id: item.id })}`)).toMatchObject({ task_id: 'sub_gallery' });
    resumeLedgerRead();
    await collecting;
    const [outcome] = await command(`results ${item.id}`);
    expect(outcome).toMatchObject({ stage: 'review', result: { deliveryVersion: 1, files: [{ source: html }] } });
    const file = outcome.result.files[0];
    const selection = JSON.stringify({ item_id: item.id, resultId: outcome.result.id, source: html });
    const reveal = network.revealFile = vi.fn(async () => ({ ok: true as const }));
    expect(await command('delivery-file ' + selection)).toMatchObject({ path: html, snapshotPath: file.path });
    await command('reveal-file ' + selection);
    expect(reveal).toHaveBeenLastCalledWith(html);
    await rm(html);
    network.confirmCommand = vi.fn(async () => false);
    expect(await command('reveal-file ' + selection)).toEqual({ cancelled: true });
    expect(reveal).toHaveBeenCalledTimes(1);
    network.confirmCommand = vi.fn(async () => true);
    expect(await command('delivery-file ' + selection)).toMatchObject({ path: file.path });
    await command('reveal-file ' + selection);
    expect(reveal).toHaveBeenLastCalledWith(file.path);
    expect(await readFile(outcome.result.files[0].path, 'utf8')).toBe('<h1>照片墙</h1>');
  } finally { resumeLedgerRead(); await collecting; await rm(directory, { recursive: true, force: true }); }
});

it('tracks an internal retry from the Portal tool receipt and recovers older empty active runs', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-retry-receipt-')));
  const endpoint = 'fixture';
  const tasks: SceneTask[] = [{ id: 'sub_first', sceneId: 'scene', workdir: directory, createdAt: Date.now(), endedAt: Date.now(), status: 'failed' }];
  const receipt = { content: [{ type: 'text', text: JSON.stringify({ task_id: 'sub_retry', status: 'running' }) }] };
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint, pid: 7 }), async () => Response.json(receipt), directory);
  network.sceneIds = () => ['scene'];
  network.confirmCommand = async () => true;
  network.readTasks = async () => ({ endpoint, tasks, subagentReady: true });
  const command = async (args: string) => JSON.parse(await network.context(args, undefined, 'scene'));
  try {
    await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
    await writeFile(path.join(directory, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture' }));
    const { project } = await command(`add-project ${JSON.stringify({ directory })}`);
    const item = await command(`create ${JSON.stringify({ title: '核对现有文件', projectId: project.id, executor: 'internal', notifyBeing: false })}`);
    const store = new WorkItems(path.join(directory, 'items'));
    await store.update(endpoint, data => {
      const row = data.items.find(row => row.id === item.id)!;
      row.runIds = ['sub_first'];
      row.activeRun = JSON.parse('{}');
      row.runPlans = { undefined: 1 };
    });
    const restored = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint, pid: 7 }), async (_, init) => {
      expect(JSON.parse(String(init?.body))).toEqual({ defer_callback: true });
      return Response.json(receipt);
    }, directory);
    restored.readTasks = network.readTasks;
    const reply = await restored.handle(new Request('beings://desktop/api/subagent/tasks/sub_first/retry', {
      method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: '{}',
    }));
    expect(await reply.json()).toEqual(receipt);
    const saved = (await new WorkItems(path.join(directory, 'items')).read(endpoint)).items[0];
    expect(saved.activeRun).toEqual({ taskId: 'sub_retry' });
    expect(saved.runPlans).not.toHaveProperty('undefined');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('restores review before dispatch when a saved acceptance predates the task requirements', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-stale-acceptance-'));
  const endpoint = 'fixture';
  const ledger = path.join(directory, 'work-projects', 'items');
  const store = new WorkItems(ledger);
  const fields: WorkItemFields = { title: '已验收的任务', stage: 'done', executor: '', projectId: '', parentId: '', priority: 'none', description: '', labels: [], dueDate: '' };
  try {
    const task = await store.create(endpoint, fields);
    const next = await store.create(endpoint, { ...fields, title: '汇总交付', stage: 'todo' });
    const firstPlan = task.planHistory![0];
    const accepted = { from: 'review' as const, to: 'done' as const, at: firstPlan.at + 1 };
    const changed = { ...firstPlan, version: 2, at: firstPlan.at + 2, specification: '追加离线要求' };
    await store.update(endpoint, ({ items, results }) => {
      const [prior, dependent] = items;
      const run = { taskId: 'sub_accepted', executor: 'internal', status: 'done' as const, at: accepted.at, planVersion: 1, deliveryVersion: 1 };
      results.push({ ...run, id: run.taskId, workItemId: prior.id, sceneId: 'scene', title: prior.title, summary: '首版交付', delivered: true });
      Object.assign(prior, { specification: changed.specification, updatedAt: changed.at, planHistory: [firstPlan, changed],
        acceptedResultId: run.taskId, acceptedPlanVersion: 1, acceptedDeliveryVersion: 1, stageHistory: [accepted] });
      items.push({ ...prior, id: 'work_no_accepted_plan', acceptedPlanVersion: undefined },
        { ...prior, id: 'work_no_plan_history', planHistory: undefined }, { ...prior, id: 'work_current', acceptedPlanVersion: 2 });
      dependent.wakeup = { id: 'dependent', executor: 'internal', sceneId: 'scene', instruction: '汇总文件', status: 'armed', kind: 'task_done', itemId: prior.id };
      prior.runIds = [run.taskId];
      prior.executions = [{ ...run, resultId: run.taskId }];
    });
    const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint }));
    network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: false });
    await network.collectResults();
    const items = (await network.snapshot()).items!;
    const repaired = items.find(item => item.id === task.id)!;
    expect(repaired).toMatchObject({ stage: 'review', acceptedResultId: 'sub_accepted', acceptedPlanVersion: 1, acceptedDeliveryVersion: 1,
      planHistory: [firstPlan, changed], stageHistory: [accepted, { from: 'done', to: 'review', at: changed.at }] });
    expect(JSON.parse(await network.context(task.id))).toMatchObject({
      delivery: { status: 'available', id: 'sub_accepted' }, attention: { kind: 'review_delivery', id: 'sub_accepted' },
    });
    expect(items.find(item => item.id === next.id)?.wakeup?.status).toBe('armed');
    expect(items.slice(2).map(item => item.stage)).toEqual(['done', 'done', 'done']);
    await network.context('note ' + JSON.stringify({ item_id: task.id, value: '开始复核' }));
    expect((await new WorkItems(ledger).read(endpoint)).items[0].stageHistory).toEqual(repaired.stageHistory);
    const receipt = await network.context('accept ' + JSON.stringify({ item_id: task.id, resultId: 'sub_accepted', expectedVersion: 2, deliveryPlanVersion: 1 }));
    expect(JSON.parse(receipt)).toMatchObject({ stage: 'done', resultId: 'sub_accepted', acceptedDeliveryVersion: 1 });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('links tasks directly to goals and reorders tasks in the same group without changing their stages', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-goal-order-')));
  const endpoint = 'fixture';
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, pid: 7, endpoint }));
  network.confirmCommand = async () => true;
  network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: true });
  const request = (route: string, method = 'GET', body?: object) => network.handle(new Request('beings://desktop/api/work/' + route, {
    method, headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  }));
  try {
    const goal = await (await request('goals', 'POST', { title: '目标', outcome: '交付', acceptanceCriteria: ['可用'], status: 'active' })).json();
    const fields = { title: '首项', description: '', stage: 'todo', executor: '', projectId: '', priority: 'high', labels: [], dueDate: '', parentId: '' };
    const first = await (await request('items', 'POST', fields)).json();
    const second = await (await request('items', 'POST', { ...fields, title: '次项', stage: 'in_progress' })).json();
    const route = 'items/' + first.id + '/goals';
    expect(network.matches('/api/work/' + route)).toBe(true);
    for (const add of [true, true, false, true]) {
      const response = await request(route, 'PATCH', { goalId: goal.id, add });
      expect(response.status).toBe(200);
      expect((await response.json()).goalIds).toEqual(add ? [goal.id] : []);
    }
    expect((await (await request('goals/' + goal.id)).json()).tasks.map((row: WorkItem) => row.id)).toEqual([first.id]);
    const group = { field: 'priority', value: 'high' };
    for (const edge of ['before', 'after']) {
      const order = await request('items/order', 'POST', { id: first.id, [edge]: second.id, group });
      expect(order.status).toBe(200);
      const items = (await network.snapshot()).items!;
      expect(items.map(item => item.id)).toEqual(edge === 'before' ? [first.id, second.id] : [second.id, first.id]);
      expect(items.find(item => item.id === first.id)?.stage).toBe('todo');
      expect(items.find(item => item.id === second.id)?.stage).toBe('in_progress');
    }
    expect((await request('items/order', 'POST', { id: first.id, before: second.id, group: { ...group, value: 'low' } })).status).toBe(409);
    expect((await request('items/order', 'POST', { id: first.id, before: second.id, after: second.id })).status).toBe(400);
    expect((await network.snapshot()).items!.map(item => item.id)).toEqual([second.id, first.id]);
    expect((await request('goals/' + goal.id, 'DELETE')).status).toBe(200);
    expect((await (await request('items/' + first.id)).json()).goalIds).toEqual([]);
    expect((await request(route, 'PATCH', { goalId: goal.id, add: true })).status).toBe(404);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it.each(['manual', 'queued', 'automatic'])('resumes %s Pi dispatch interrupted before sending to Portal', async mode => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-pi-presend-')));
  const endpoint = 'fixture';
  const original = path.join(directory, 'original');
  const checkpoint = path.join(directory, 'checkpoint');
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ task_id: 'sub_once' }, { status: 201 }));
  const open = (store: string) => {
    const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, pid: 7, endpoint }), fetcher, store);
    network.sceneIds = () => ['scene'];
    network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: true });
    return network;
  };
  let network = open(original);
  const post = async (route: string, body: object) => network.handle(new Request('beings://desktop/api/work/items' + route, {
    method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }));
  try {
    await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
    await writeFile(path.join(directory, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture', launchAdmission: 'epoch' }));
    const { id } = await (await post('', { title: 'Generate a report', executor: 'internal' })).json();
    const run = () => post('/' + id + '/runs', { scene_id: 'scene', request_id: 'report' });
    if (mode === 'queued') {
      fetcher.mockResolvedValueOnce(Response.json({ structuredContent: { code: 'subagent_capacity_reached', capacity: 1 } }, { status: 409 }));
      expect((await (await run()).json()).status).toBe('queued');
      fetcher.mockClear();
    } else if (mode === 'automatic') {
      const dependency = await (await post('', { title: 'Input', stage: 'done' })).json();
      await post('/' + id + '/automation', { scene_id: 'scene', wakeup: { kind: 'task_done', itemId: dependency.id, executor: 'internal', instruction: 'Use the input' } });
    }
    // Capture the on-disk state at client exit, before Portal admits the launch.
    const start = vi.spyOn(sessions, 'startSession').mockImplementationOnce(async () => {
      await cp(original, checkpoint, { recursive: true });
      return Response.json({ error: 'Portal unavailable' }, { status: 503 });
    });
    try {
      if (mode === 'manual') expect((await run()).status).toBe(503);
      else await network.collectResults();
    } finally { start.mockRestore(); }
    expect(fetcher).not.toHaveBeenCalled();
    expect((await network.snapshot()).items?.find(item => item.id === id)?.launches?.at(-1)?.status).toBe('failed');

    network = open(checkpoint);
    await network.collectResults();
    if (mode === 'manual') {
      expect(fetcher).not.toHaveBeenCalled();
      expect((await run()).status).toBe(201);
    }
    await network.collectResults();
    expect(fetcher).toHaveBeenCalledTimes(1);
    const item = (await network.snapshot()).items?.find(item => item.id === id);
    expect(item).toMatchObject({ runIds: ['sub_once'], launches: [{ status: 'started', recovery: { portalAdmission: 'epoch' } }] });
    if (mode === 'automatic') expect(item?.wakeup).toMatchObject({ status: 'started', runId: 'sub_once' });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('shows an interrupted dispatch as unconfirmed across read-only task views', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-check-dispatch-')));
  const endpoint = 'fixture';
  try {
    const store = new WorkItems(path.join(directory, 'work-projects', 'items'));
    const { id } = await store.create(endpoint, { title: 'Report', description: '', projectId: '', executor: 'internal',
      stage: 'todo', priority: 'none', labels: [], dueDate: '', parentId: '' }, 'user', undefined, 'scene');
    await store.update(endpoint, data => {
      data.items[0].launches = [{ id: 'report', sceneId: 'scene', status: 'starting' }];
    });
    const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint }));
    network.readTasks = async () => ({ endpoint, tasks: [] });
    expect((await network.snapshot()).items?.[0].launches?.[0].status).toBe('unconfirmed');
    expect(JSON.parse(await network.context('progress', undefined, 'scene')).targets[0].dispatch).toBe('unconfirmed');
    const interrupted = { id, dispatch:'unconfirmed', latest_run:{status:'unconfirmed'}, signal:{kind:'check'}, attention:{kind:'check_dispatch',id:'report'} };
    expect(JSON.parse(await network.context(id, undefined,'scene'))).toMatchObject(interrupted);
    expect(JSON.parse(await network.context('read-items {"scope":"scene"}', undefined,'scene')).entries).toMatchObject([interrupted]);
    expect(JSON.parse(await network.context('attention')).map((row:WorkItem)=>row.id)).toEqual([id]);
    expect(JSON.parse(await network.context('share ' + JSON.stringify({ item_id: id }))).content).toContain('派发待核对');
    expect((await new WorkItems(path.join(directory, 'work-projects', 'items')).read(endpoint)).items[0].launches?.[0].status).toBe('starting');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('allows a fresh launch only after the original Portal admission is proven absent', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-missing-admission-')));
  const endpoint = 'fixture';
  const runtime = () => ({ directory, pid: 7, endpoint });
  const keys: string[] = [];
  const prompts: string[] = [];
  let verified = false;
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    const route = new URL(String(url)).pathname;
    if (route.endsWith('/resolve')) {
      expect(route).toBe(`/api/subagent/dispatches/${keys[0]}/resolve`);
      expect(JSON.parse(String(init?.body))).toEqual({ admission: 'fixture-epoch' });
      return Response.json({ status: verified ? 'not_accepted' : 'unconfirmed' });
    }
    keys.push(new Headers(init?.headers).get('X-Work-Launch')!);
    prompts.push(JSON.parse(String(init?.body)).brief);
    return keys.length === 1 ? new Response('not connected', { status: 408 }) : Response.json({ task_id: 'sub_retried' });
  });
  const open = () => {
    const network = new WorkNetwork(() => 'beings://desktop/', runtime, fetcher);
    network.sceneIds = () => ['scene'];
    network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: true });
    return network;
  };
  let network = open();
  const request = (route: string, method = 'GET', body?: object) => network.handle(new Request(`beings://desktop/api/${route}`, {
    method, headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  }));
  try {
    await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
    await writeFile(path.join(directory, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture', launchAdmission: 'fixture-epoch' }));
    const project = await (await request('subagent/projects', 'POST', { directory })).json();
    const item = await (await request('work/items', 'POST', { title: '生成 HTML', description: '', stage: 'todo', executor: 'internal',
      projectId: project.id, priority: 'none', labels: [], dueDate: '', parentId: '' })).json();
    const launch = () => request(`work/items/${item.id}/runs`, 'POST', { scene_id: 'scene', instruction: '保留现有文件，仅生成预览。' });
    expect((await launch()).status).toBe(408);
    expect(await (await launch()).json()).toMatchObject({ status: 'unconfirmed' });
    expect(keys).toHaveLength(1);
    network = open();
    verified = true;
    expect(await (await request(`work/items/${item.id}/dispatch`)).json()).toMatchObject({ status: 'failed' });
    const [blocker] = await (await request('work/blockers')).json();
    expect((await request('work/blockers', 'POST', { id: blocker.id, action: 'retry' })).status).toBe(200);
    expect(prompts[0]).toContain('保留现有文件，仅生成预览。');
    expect(prompts[1]).toBe(prompts[0]);
    expect(await (await launch()).json()).toMatchObject({ task_id: 'sub_retried', status: 'started' });
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it.each(['running', 'finished', 'previously collected'] as const)('syncs a %s native continuation to the blocked item and its Being card', async scenario => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-native-continuation-')));
  const endpoint = 'fixture';
  const sceneId = 'scene';
  const root = 'sub_original';
  const continued = 'sub_continued';
  const goalRevision = { goalId: 'goal_fixture', version: 1 };
  try {
    const store = new WorkItems(path.join(directory, 'work-projects', 'items'));
    const fields: WorkItemFields = { title: 'Recover delivery', description: '', projectId: '', executor: 'internal',
      stage: 'in_progress', priority: 'none', labels: [], dueDate: '', parentId: '', acceptanceCriteria: [] };
    const item = await store.create(endpoint, fields, 'user', undefined, sceneId);
    const parent = await store.create(endpoint, { ...fields, title: 'Release', stage: 'todo' });
    await store.update(endpoint, data => {
      const saved = data.items[0];
      saved.parentId = parent.id;
      saved.launches = [{ id: 'batch', sceneId, status: 'started', taskId: root }];
      data.items.find(row => row.id === parent.id)!.runGroups = [{ id: 'group', launchId: 'batch', sceneId, runs: [{ itemId: item.id }] }];
      saved.runIds = ['sub_prior_session', root];
      saved.activeRun = { taskId: root };
      saved.runPlans = { [root]: 1 };
      saved.runGoals = { [root]: goalRevision };
    });
    const at = Date.now();
    const tasks: SceneTask[] = [{ id: root, sceneId, status: 'failed', createdAt: at, endedAt: at, error: 'Missing input' }];
    const onChanged = vi.fn();
    const open = () => {
      const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint }));
      network.readTasks = async () => ({ endpoint, tasks, subagentReady: true });
      network.readDetails = async (_endpoint, ids) => ids.map(taskId => ({ taskId, steps: [{ kind: 'message', at: at + 3, output: 'Recovery delivered' }] }));
      network.onChanged = onChanged;
      return network;
    };
    let network = open();
    const groupMember = async () => {
      const response = await open().handle(new Request(`beings://desktop/api/work/items/${parent.id}/run-groups/group`, { headers: { 'X-Being-Endpoint': endpoint } }));
      return (await response.json()).runs[0];
    };
    const progress = async () => {
      const response = await network.handle(new Request('beings://desktop/api/work/progress', {
        headers: { 'X-Being-Endpoint': endpoint, 'X-Work-Scene': sceneId },
      }));
      expect(response.status).toBe(200);
      return (await response.json()).targets[0];
    };
    await network.collectResults();
    expect(await progress()).toMatchObject({ id: item.id, stage: 'blocked', decision: 'Missing input' });
    tasks.push({ id: 'sub_independent', sceneId, status: 'done', createdAt: at + 1, endedAt: at + 1 });
    await network.collectResults();
    expect(await progress()).toMatchObject({ id: item.id, stage: 'blocked', execution: { runId: root + ':' } });
    const running = scenario === 'running';
    const next: SceneTask = { id: continued, parentTaskId: root, sceneId, status: running ? 'running' : 'done', createdAt: at + 2,
      endedAt: running ? undefined : at + 3 };
    tasks.push(next);
    if (scenario !== 'previously collected') {
      // Portal resumed the failed session before the next Work collection tick.
      const request = (route: string, method = 'GET', body?: object) => network.handle(new Request('beings://desktop/api/work/' + route, {
        method, headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
      }));
      const [issue] = await (await request('blockers')).json();
      expect((await request('blockers', 'POST', { id: issue.id, action: 'retry', note: '重新执行' })).status).toBe(409);
      expect((await request('items/' + item.id, 'PATCH', { stage: 'cancelled' })).status).toBe(409);
      expect((await request('blockers', 'POST', { id: issue.id, action: 'abandon' })).status).toBe(409);
    }
    if (scenario === 'previously collected') {
      const saved = new WorkItems(path.join(directory, 'work-projects', 'items'));
      await saved.update(endpoint, data => {
        data.results.push({ id: continued, taskId: continued, workItemId: item.id, sceneId, executor: 'internal', status: 'done',
          title: item.title, summary: 'Recovery delivered', at: at + 3, deliveryVersion: 1 });
        data.items[0].executions!.push({ resultId: continued, taskId: continued, executor: 'internal', status: 'done', at: at + 3, deliveryVersion: 1 });
      });
      network = open();
    }
    onChanged.mockClear();
    await network.collectResults();
    expect(onChanged).toHaveBeenCalledWith(endpoint);
    if (running) {
      const resumed = await progress();
      expect(resumed).toMatchObject({ id: item.id, stage: 'in_progress', execution: { runId: continued + ':' } });
      expect(resumed).not.toHaveProperty('decision');
      expect(await groupMember()).toMatchObject({ run_id: root, status: 'running' });
      next.status = 'done';
      next.endedAt = at + 3;
      await network.collectResults();
    }
    const review = await progress();
    expect(review).toMatchObject({ id: item.id, stage: 'review', execution: { runId: continued + ':' },
      result: { id: continued, summary: 'Recovery delivered' } });
    expect(review).not.toHaveProperty('decision');
    expect(await groupMember()).toMatchObject({ run_id: root, result_id: continued, status: 'done', delivery_version: 1 });
    const reloaded = await new WorkItems(path.join(directory, 'work-projects', 'items')).read(endpoint);
    expect(reloaded.items[0]).toMatchObject({
      runIds: ['sub_prior_session', root], activeRun: { taskId: continued }, runRoots: { [continued]: root },
      executions: [{ taskId: root, status: 'failed' }, { taskId: continued, status: 'done', planVersion: 1, goalRevision, deliveryVersion: 1 }],
    });
    // Being can request a revision directly from Portal while reviewing that delivery.
    const revision: SceneTask = { id: 'sub_revision', parentTaskId: continued, sceneId, status: 'running', createdAt: at + 4 };
    tasks.push(revision);
    await network.collectResults();
    expect(await progress()).toMatchObject({ stage: 'in_progress', execution: { taskId: revision.id } });
    Object.assign(revision, { status: 'timeout', endedAt: at + 5, error: '修订执行超时' });
    await network.collectResults();
    expect(await progress()).toMatchObject({ stage: 'blocked', result: { id: revision.id, status: 'timeout' }, decision: '修订执行超时' });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it.each(['manual', 'queued', 'automatic'])('rechecks a reopened prerequisite before admitting a %s Pi launch', async mode => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-reopen-')));
  const endpoint = 'fixture';
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ task_id: 'sub_report' }, { status: 201 }));
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, pid: 7, endpoint }), fetcher);
  network.sceneIds = () => ['scene'];
  network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: true });
  const command = async (name: string, input: object) => JSON.parse(await network.context(name + ' ' + JSON.stringify(input), undefined, 'scene'));
  try {
    await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
    await writeFile(path.join(directory, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture' }));
    const prior = await command('create', { title: '材料', stage: 'done' });
    const task = await command('create', { title: '汇总', executor: 'internal' });
    const wakeup = mode === 'automatic' ? { kind: 'dependencies', executor: 'internal', instruction: '汇总已验收的材料' } : undefined;
    await command('automate', { item_id: task.id, dependsOn: [prior.id], wakeup });
    const start = () => command('run', { item_id: task.id });
    if (mode === 'queued') {
      fetcher.mockResolvedValueOnce(Response.json({ structuredContent: { code: 'subagent_capacity_reached', capacity: 1 } }, { status: 409 }));
      expect((await start()).status).toBe('queued');
      fetcher.mockClear();
    }
    const submit = sessions.startSession;
    const preflight = vi.spyOn(sessions, 'startSession').mockImplementationOnce(async (...args) => {
      await command('update', { item_id: prior.id, stage: 'todo' });
      return submit(...args);
    });
    try {
      if (mode === 'manual') await expect(start()).rejects.toThrow('材料');
      else await network.collectResults();
    } finally { preflight.mockRestore(); }
    expect(fetcher).not.toHaveBeenCalled();
    const pending = (await network.snapshot()).items?.find(row => row.id === task.id);
    expect(pending?.launches?.at(-1)?.status).toBe(mode === 'queued' ? 'queued' : undefined);
    if (mode === 'automatic') expect(pending?.wakeup?.status).toBe('armed');
    await command('update', { item_id: prior.id, stage: 'done' });
    if (mode === 'manual') await start();
    await network.collectResults();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect((await network.snapshot()).items?.find(row => row.id === task.id)?.runIds).toEqual(['sub_report']);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('keeps shared prerequisites independent of hierarchy, manual launch and automatic startup', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-dependencies-')));
  const tasks: SceneTask[] = [];
  const briefs: string[] = [];
  const open = () => {
    const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, pid: 7, endpoint: 'fixture' }), async (_, init) => {
      briefs.push(JSON.parse(String(init?.body)).brief);
      const id = 'sub_merge_' + briefs.length;
      tasks.push({ id, status: 'running', sceneId: 'scene', createdAt: Date.now() });
      return Response.json({ task_id: id }, { status: 201 });
    });
    network.sceneIds = () => ['scene'];
    network.readTasks = async () => ({ endpoint: 'fixture', tasks, subagentReady: true });
    return network;
  };
  let network = open();
  const command = async (name: string, input: object) => JSON.parse(await network.context(name + ' ' + JSON.stringify(input), undefined, 'scene'));
  try {
    await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
    await writeFile(path.join(directory, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture' }));
    const a = await command('create', { title: '共同材料' });
    const b = await command('create', { title: '数据', stage: 'done' });
    const c = await command('create', { title: '访谈', stage: 'done' });
    const x = await command('create', { title: '报告', executor: 'internal' });
    const y = await command('create', { title: '演示', executor: 'internal' });
    const wakeup = { kind: 'dependencies', executor: 'internal', instruction: '汇总' };
    await command('automate', { item_id: x.id, dependsOn: [a.id, b.id, a.id], wakeup });
    const detail = await network.handle(new Request(`beings://desktop/api/work/items/${x.id}?view=overview`, {
      headers: { 'X-Being-Endpoint': 'fixture' },
    }));
    const overview = await detail.json();
    expect(overview).toMatchObject({ dependsOn: [a.id, b.id], dependencyWakeupStatus: 'armed' });
    expect(overview).not.toHaveProperty('wakeup');
    expect((await network.snapshot()).items!.find(item => item.id === x.id)?.wakeup?.kind).toBe('dependencies');
    await command('automate', { item_id: y.id, dependsOn: [a.id, c.id], wakeup });
    await command('automate', { item_id: y.id, wakeup: null });
    await expect(command('automate', { item_id: a.id, dependsOn: [x.id] })).rejects.toThrow('循环');
    await expect(command('automate', { item_id: x.id, dependsOn: ['missing'] })).rejects.toThrow('同项目');
    await expect(command('dispatch', { item_id: y.id, before: '' })).rejects.toThrow('共同材料');
    await expect(command('run', { item_id: y.id })).rejects.toThrow('共同材料');
    await expect(command('update', { item_id: y.id, stage: 'done' })).rejects.toThrow('共同材料');
    await command('update', { item_id: y.id, stage: 'cancelled' });
    await expect(command('update', { item_id: y.id, stage: 'done' })).rejects.toThrow('共同材料');
    await expect(command('run', { item_id: y.id })).rejects.toThrow('共同材料');
    await command('update', { item_id: y.id, stage: 'review' });
    await command('automate', { item_id: y.id, handoff: { executor: 'internal', instruction: '审核演示' } });
    await network.collectResults();
    expect(briefs).toHaveLength(0);
    await command('update', { item_id: y.id, stage: 'todo' });
    const ledger = new WorkItems(path.join(directory, 'work-projects', 'items'));
    await ledger.update('fixture', ({items, results}) => {
      const prior = items.find(row => row.id === b.id)!;
      const run = { taskId: 'sub_data', status: 'done' as const, executor: 'internal', at: Date.now(), planVersion: 1, deliveryVersion: 1 };
      results.push({ ...run, id: run.taskId, workItemId: prior.id, sceneId: 'scene', title: prior.title, summary: '数据摘要' + '详细内容'.repeat(100), delivered: true });
      Object.assign(prior, { runIds: [run.taskId], executions: [{ ...run, resultId: run.taskId }],
        acceptedResultId: run.taskId, acceptedDeliveryVersion: 1, acceptedPlanVersion: 1 });
    });
    network = open();
    const items = (await network.snapshot()).items!;
    expect(items.every(item => !item.parentId)).toBe(true);
    expect(items.find(item => item.id === x.id)?.dependsOn).toEqual([a.id, b.id]);
    const progress = JSON.parse(await network.context('progress', undefined, 'scene'));
    expect(progress.targets.filter((task: WorkItem & { prerequisiteId?: string }) => task.prerequisiteId === a.id)).toHaveLength(2);
    const list = (scene:string,scope='') => network.context('read-items'+scope,undefined,scene).then(text=>JSON.parse(text).entries);
    expect(await list('scene')).toEqual([]);
    const sceneArgs=' {"scope":"scene"}';
    expect(await list('other',sceneArgs)).toEqual([]);
    const sceneTasks=await list('scene',sceneArgs);
    expect(sceneTasks).toHaveLength(5);
    expect(sceneTasks.find((row:WorkItem)=>row.id===x.id).signal).toMatchObject({kind:'waiting',detail:expect.stringContaining('共同材料')});
    await network.collectResults();
    expect(briefs).toHaveLength(0);
    await command('update', { item_id: a.id, stage: 'review' });
    const preview = async () => workAcceptanceEffects((await network.snapshot()).items!).get(a.id)?.map(row => row.id);
    expect(await preview()).toEqual([x.id]);
    await command('automate', { item_id: x.id, wakeup: { ...wakeup, kind: 'at', at: Date.now() + 60_000 } });
    expect(await preview()).toBeUndefined();
    await command('automate', { item_id: x.id, wakeup: { ...wakeup, kind: 'ready' } });
    expect(await preview()).toEqual([x.id]);
    await command('update', { item_id: a.id, stage: 'done' });
    await network.collectResults();
    await network.collectResults();
    expect(briefs).toHaveLength(1);
    expect(briefs[0]).toMatch(/共同材料[\s\S]*数据/);
    expect(briefs[0]).not.toContain('访谈');
    expect(briefs[0]).toContain('数据摘要' + '详细内容'.repeat(100));
    await command('run', { item_id: y.id });
    expect(briefs[1]).toMatch(/共同材料[\s\S]*访谈/);
    expect(briefs[1]).not.toContain('数据');
    network = open();
    const started = (await network.snapshot()).items!.find(row => row.id === x.id)!;
    expect(started.launches?.at(-1)?.recovery?.inputs).toEqual([
      { itemId: b.id, title: '数据', resultId: 'sub_data', deliveryVersion: 1, planVersion: 1 },
    ]);
    const report = async () => (await list('scene', sceneArgs)).find((row: WorkItem) => row.id === x.id);
    expect((await report()).inputs).toEqual({ count: 1, changed: 0 });
    await command('update', { item_id: b.id, stage: 'review' });
    expect((await report()).inputs).toEqual({ count: 1, changed: 1 });
    expect(briefs).toHaveLength(2);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('recovers the original automatic wakeup and its delivery after a lost receipt and restart', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-wakeup-recovery-')));
  const endpoint = 'fixture';
  const runtime = () => ({ directory, endpoint, pid: 7 });
  const tasks: SceneTask[] = [];
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    expect(new URL(String(url)).pathname).toBe('/api/subagent/tasks');
    expect(new Headers(init?.headers).get('X-Work-Launch')).toBeTruthy();
    return new Response('reply lost', { status: 408 });
  });
  const open = () => {
    const network = new WorkNetwork(() => 'beings://desktop/', runtime, fetcher);
    network.sceneIds = () => ['scene'];
    network.readTasks = async () => ({ endpoint, tasks, subagentReady: true });
    network.readDetails = async (_endpoint, ids) => ids.map(taskId => ({ taskId, steps: [{ at: Date.now(), kind: 'message', output: 'Original delivery' }] }));
    return network;
  };
  const request = (network: WorkNetwork, route: string, body?: object) => network.handle(new Request('beings://desktop/api/' + route, {
    method: body ? 'POST' : 'GET', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  }));
  try {
    await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
    await writeFile(path.join(directory, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture', launchAdmission: 'fixture-epoch' }));
    const network = open();
    const project = await (await request(network, 'subagent/projects', { directory })).json();
    const dependency = await (await request(network, 'work/items', { title: 'Accepted dependency', stage: 'done', projectId: project.id })).json();
    const item = await (await request(network, 'work/items', { title: 'Automatic task', projectId: project.id, executor: 'internal' })).json();
    const resource = 'work/items/' + item.id;
    const automation = { scene_id: 'scene', wakeup: { kind: 'task_done', itemId: dependency.id, executor: 'internal', instruction: 'Produce the delivery.' } };
    expect((await request(network, resource + '/automation', automation)).status).toBe(200);
    await network.collectResults();
    const pending = await (await request(network, resource)).json();
    expect(pending).toMatchObject({ wakeup: { status: 'starting' }, launches: [{ status: 'unconfirmed', recovery: { automatic: 'wakeup' } }] });
    const restarted = open();
    expect((await request(restarted, resource + '/automation', { scene_id: 'scene', wakeup: null })).status).toBe(409);
    tasks.push({ id: 'sub_original_wakeup', sceneId: 'scene', session: 'work-' + pending.launches[0].recovery.key,
      status: 'done', createdAt: Date.now(), endedAt: Date.now() });
    await restarted.collectResults();
    await restarted.collectResults();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await (await request(restarted, resource)).json()).toMatchObject({
      stage: 'review', wakeup: { status: 'started', runId: 'sub_original_wakeup' }, runIds: ['sub_original_wakeup'],
      executions: [{ resultId: 'sub_original_wakeup', status: 'done', deliveryVersion: 1 }],
    });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('reuses the original batch receipt after a child switches to its fallback executor', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-group-fallback-')));
  const endpoint = 'fixture';
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint }));
  network.sceneIds = () => ['scene'];
  network.readTasks = async () => ({ endpoint, tasks: [] });
  const start = vi.fn(async () => String(start.mock.calls.length));
  let backupReady = false;
  const adapters: AgentAdapter[] = ['codex', 'deepseek', 'agv'].map(id => ({
    id, name: id, status: async () => ({ id, name: id, available: id === 'agv' || (id === 'deepseek' && backupReady) }),
    list: async () => ({ projects: [], tasks: [] }), read: async id => ({ taskId: id, steps: [] }),
    start, send: async () => {}, cancel: async () => {}, close: () => {},
  }));
  network.bridge = new AgentBridge(adapters);
  const request = (route: string, body?: object) => network.handle(new Request('beings://desktop/api/' + route, {
    method: body ? 'POST' : 'GET', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  }));
  try {
    const project = await (await request('subagent/projects', { directory })).json();
    const parent = await (await request('work/items', { title: 'Parent', projectId: project.id })).json();
    const children = await Promise.all(['codex', 'agv'].map(async executor =>
      (await request('work/items', { title: executor, projectId: project.id, parentId: parent.id, executor })).json()));
    const resource = `work/items/${parent.id}/run-groups`;
    const input = { scene_id: 'scene', request_id: 'fallback-group', runs: [
      { item_id: children[0].id, executor: 'codex', fallback_executor: 'deepseek' }, { item_id: children[1].id, executor: 'agv' },
    ] };
    expect((await request(resource, input)).status).toBe(202);
    await vi.waitFor(async () => {
      await network.collectResults();
      const blocked = await (await request(resource + '/fallback-group')).json();
      expect(blocked.runs).toMatchObject([{ status: 'failed', executor: 'deepseek' }, { status: 'running', executor: 'agv' }]);
    });
    const [blocker] = await (await request('work/blockers')).json();
    expect(blocker).toMatchObject({ itemId: children[0].id, executor: 'deepseek' });
    backupReady = true;
    network.bridge.invalidate();
    expect((await request('work/blockers', { id: blocker.id, action: 'retry' })).status).toBe(200);
    await vi.waitFor(async () => {
      const response = await request(resource + '/fallback-group');
      expect((await response.json()).runs.every((row: { run_id?: string }) => row.run_id)).toBe(true);
    });
    const beforeReplay = await (await request(resource + '/fallback-group')).json();
    const replay = await request(resource, input);
    expect(replay.status).toBe(200);
    const saved = await replay.json();
    expect(saved.runs).toEqual(beforeReplay.runs);
    expect(saved.runs).toMatchObject([
      { item_id: children[0].id, executor: 'deepseek', run_id: expect.stringMatching(/^agent_deepseek_/) },
      { item_id: children[1].id, executor: 'agv', run_id: expect.stringMatching(/^agent_agv_/) },
    ]);
    expect(saved.runs.every((run: { error?: string }) => run.error === undefined)).toBe(true);
    expect(start).toHaveBeenCalledTimes(2);

    // Reopen a ledger with two admitted children and one member still awaiting admission.
    const third = await (await request('work/items', { title: 'Third', projectId: project.id, parentId: parent.id, executor: 'agv' })).json();
    const ledger = new WorkItems(path.join(directory, 'work-projects', 'items'));
    await ledger.update(endpoint, state => {
      state.items.find(row => row.id === parent.id)!.runGroups![0].runs.push({ itemId: third.id, executor: 'agv' });
    });
    const reopen = () => {
      const client = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint }));
      client.sceneIds = network.sceneIds;
      client.readTasks = network.readTasks;
      client.bridge = network.bridge;
      return client;
    };
    const restored = reopen();
    const query = (operation: string, client = restored) => client.context(operation + ' ' + JSON.stringify({
      item_id: parent.id, request_id: 'fallback-group',
    }), undefined, 'scene').then(JSON.parse);
    expect(await query('read-run-group')).toMatchObject({ attention: true, next_step: expect.stringContaining('resume-group'), runs: [
      { run_id: saved.runs[0].run_id }, { run_id: saved.runs[1].run_id }, { status: 'pending' },
    ] });
    await Promise.all([query('resume-run-group'), query('resume-run-group')]);
    await vi.waitFor(async () => expect((await query('read-run-group')).runs[2].run_id).toBeTruthy());
    await query('resume-run-group');
    expect(start).toHaveBeenCalledTimes(3);

    // One group member keeps its original thread after an interrupted turn.
    const recoveryLedger = new WorkItems(path.join(directory, 'work-projects', 'items'));
    const taskId = saved.runs[1].run_id;
    const interrupted = { id: taskId + ':one', taskId, workItemId: children[1].id, executor: 'agv', title: 'Child',
      status: 'interrupted' as const, at: 1, sceneId: 'scene', summary: 'Interrupted' };
    await recoveryLedger.update(endpoint, data => {
      const child = data.items.find(row => row.id === children[1].id)!;
      data.results.push(interrupted);
      child.executions = [{ taskId, resultId: interrupted.id, status: 'interrupted', executor: 'agv', at: 1 }];
      data.pending = data.pending.filter(row => row.taskId !== taskId);
      data.pending.push({ taskId, sceneId: 'scene', submittedAt: 2, message: 'Verify the existing file', offlineNotified: true });
    });
    expect((await query('read-run-group', reopen())).runs[1]).toMatchObject({ run_id: taskId, status: 'unknown' });
    await recoveryLedger.update(endpoint, data => {
      const failure = { ...interrupted, id: taskId + ':retry', status: 'failed' as const, at: 3, summary: 'Retry failed' };
      data.results.push(failure);
      data.items.find(row => row.id === children[1].id)!.executions!.push({
        taskId, resultId: failure.id, executor: 'agv', status: 'failed', at: 3,
      });
      data.pending = data.pending.filter(row => row.taskId !== taskId);
    });
    expect((await query('read-run-group', reopen())).runs[1]).toMatchObject({ status: 'failed', error: 'Retry failed' });
    await recoveryLedger.update(endpoint, data => {
      data.pending.push({ taskId, sceneId: 'scene', submittedAt: 4, message: 'Retry after fixing the input' });
    });
    expect((await query('read-run-group', reopen())).runs[1]).toMatchObject({ run_id: taskId, status: 'running' });
    await recoveryLedger.update(endpoint, data => {
      data.pending = data.pending.filter(row => row.taskId !== taskId);
      const result = { ...interrupted, id: taskId + ':two', status: 'done' as const, summary: 'File verified', at: 5, deliveryVersion: 1 };
      data.results.push(result);
      data.items.find(row => row.id === children[1].id)!.executions!.push({
        taskId, resultId: result.id, executor: 'agv', status: 'done', at: result.at, deliveryVersion: 1,
      });
    });
    expect((await query('read-run-group', reopen())).runs[1]).toMatchObject({ run_id: taskId, result_id: taskId + ':two', status: 'done', delivery_version: 1 });
    await query('resume-run-group');
    expect(start).toHaveBeenCalledTimes(3);
  } finally { network.bridge.close(); await rm(directory, { recursive: true, force: true }); }
});

it('sends to the original scene and keeps the last notification visible beyond the first results page', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-notifications-')));
  const endpoint = 'fixture';
  const runtime = () => ({ directory, endpoint, pid: 7 });
  const ledger = new WorkItems(path.join(directory, 'work-projects', 'items'));
  const network = new WorkNetwork(() => 'beings://desktop/', runtime, async (_, init) => {
    const body = JSON.parse(String(init?.body));
    expect(body.scene_id).toBe('source');
    expect(body.defer_callback).toBeUndefined();
    return Response.json({ task_id: 'sub_original' });
  });
  network.sceneIds = () => ['source', 'dispatch'];
  network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: true });
  try {
    await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
    await writeFile(path.join(directory, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture' }));
    const item = JSON.parse(await network.context('create {"title":"通知来源对话","executor":"internal"}', undefined, 'source'));
    const run = JSON.parse(await network.context('run ' + JSON.stringify({ item_id: item.id }), undefined, 'dispatch'));
    expect(run.task_id).toBe('sub_original');
    await ledger.update(endpoint, data => {
      const result = { id: run.task_id, taskId: run.task_id, executor: 'internal', status: 'done' as const, sceneId: 'source', at: Date.now(), summary: 'ok', title: item.title };
      data.items[0].executions = [{ ...result, resultId: result.id }];
      data.results.push({ ...result, workItemId: item.id, internalCallback: 'sent' });
      for (let i = 1; i <= 51; i++) data.results.push({ ...result, at: result.at + i, id: 'sub_other' + i, taskId: 'sub_other' + i });
    });
    const restored = new WorkNetwork(() => 'beings://desktop/', runtime);
    restored.readTasks = network.readTasks;
    const snapshot = await restored.snapshot();
    expect(snapshot.results?.entries.some(row => row.id === run.task_id)).toBe(false);
    expect(snapshot.items?.[0].latestCallback).toBe('sent');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('makes a persisted result available while notification delivery is still pending', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-pending-callback-'));
  const endpoint = 'fixture';
  let started!: () => void;
  let finish!: () => void;
  const deliveryStarted = new Promise<void>(resolve => { started = resolve; });
  const holdDelivery = new Promise<void>(resolve => { finish = resolve; });
  const rows = new WorkItems(path.join(directory, 'work-projects', 'items'));
  const result = { id: 'agent_codex_fixture:turn', taskId: 'agent_codex_fixture', executor: 'codex', status: 'done' as const,
    summary: '审核完成', title: 'HTML 审核', sceneId: 'scene', at: Date.now(), deliveryVersion: 1 };
  let activePid: number | undefined;
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, pid: activePid, endpoint }), async () => {
    started();
    await holdDelivery;
    return Response.json({ delivered: true });
  });
  network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: true });
  network.readDetails = async () => [];
  let publishing: Promise<void> | undefined;
  try {
    await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
    await writeFile(path.join(directory, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture' }));
    await rows.update(endpoint, data => { data.results.push(result); });
    // Keep the pending notification while the new connection waits for its Portal.
    await network.collectResults();
    expect((await rows.read(endpoint)).results).toEqual([result]);
    activePid = 7;
    publishing = network.collectResults();
    await deliveryStarted;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const read = network.context('results', undefined, 'scene').then(JSON.parse);
      await expect(Promise.race([read, new Promise(resolve => { timer = setTimeout(() => resolve('timeout'), 2000); })]))
        .resolves.toEqual([result]);
    } finally { clearTimeout(timer); }
  } finally {
    finish();
    await publishing;
    await rm(directory, { recursive: true, force: true });
  }
});

it('keeps plans separate from runs, collects native results once and restores review, notes and artifacts', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-items-')));
  const project = path.join(root, 'project');
  const endpoint = 'fixture';
  const runtime = () => ({ directory: root, pid: 7, endpoint });
  const posted: { event_id?: string }[] = [];
  const native: SceneTask[] = [];
  const internal: SceneTask[] = [];
  const details = new Map<string, SubagentTaskDetail>();
  let nativeOnline = true;
  const steer = vi.fn(async () => {});
  const send = vi.fn(async () => ({ turnId: 'followup' }));
  const network = new WorkNetwork(() => 'beings://desktop/', runtime, async (url, init) => {
    expect(['http://127.0.0.1:4321/api/subagent/results', 'http://127.0.0.1:4321/api/work/questions/answered']).toContain(String(url));
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer fixture');
    const payload = JSON.parse(String(init?.body));
    posted.push(payload);
    if (payload.event_id === 'agent_codex_lost:lost') throw new Error('Connection closed after submit');
    if (payload.event_id === 'agent_codex_bad:bad') return Response.json({ error: 'Invalid Work result' }, { status: 400 });
    return Response.json({ delivered: true });
  });
  network.readTasks = async () => ({ endpoint, tasks: internal, subagentReady: true });
  network.confirmCommand = async () => true;
  network.sceneIds = () => ['scene'];
  network.bridge = new AgentBridge([{
    id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: nativeOnline, message: nativeOnline ? undefined : 'CLI 连接已断开' }),
    list: async () => ({ projects: [], tasks: native }),
    start: async (directory, message) => {
      const task: SceneTask = { id: 'agent_codex_fixture', nativeId: 'fixture', executor: 'codex', workdir: directory,
        status: 'running', createdAt: Date.now(), sceneId: '', brief: message };
      native.push(task);
      details.set(task.id, { taskId: task.id, steps: [], turns: [{ task: { ...task, id: task.id + ':turn' },
        steps: [{ at: task.createdAt, kind: 'started', input: message }, { at: task.createdAt, kind: 'message', output: '完成验收' }] }] });
      return 'fixture';
    },
    read: async () => details.get(native[0].id)!,
    send, steer, cancel: async () => {}, close: () => {},
  }]);
  const request = (url: string, method = 'GET', body?: object, sceneId = 'scene') => network.handle(new Request('beings://desktop/api/' + url, {
    method, headers: { 'X-Being-Endpoint': endpoint, 'X-Work-Scene': sceneId, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  }));
  try {
    await mkdir(project);
    await writeFile(path.join(project, 'result.txt'), '验收结果');
    await writeFile(path.join(root, 'outside.txt'), 'outside');
    await writeFile(path.join(root, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
    await writeFile(path.join(root, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture', questionCallbacks: true }));
    await new WorkItems(path.join(root, 'work-projects', 'items')).update(endpoint, data => {
      data.results.push({ id: 'agent_codex_lost:lost', taskId: 'agent_codex_lost', executor: 'codex', sceneId: '', title: '回执丢失', summary: '', status: 'done', at: Date.now() });
      data.results.push({ id: 'agent_codex_bad:bad', taskId: 'agent_codex_bad', executor: 'codex', sceneId: '', title: '无效回执', summary: '', status: 'done', at: Date.now() });
    });
    const savedProject = await (await request('subagent/projects', 'POST', { directory: project })).json();
    const projectRules = await request(`subagent/projects/${savedProject.id}`, 'PATCH', { executor: 'codex' });
    expect(projectRules.status).toBe(200);
    expect(JSON.parse(await network.context(`project ${savedProject.id}`)).project.rules).toEqual({ executor: 'codex' });
    const fields: WorkItemFields = { title: '验证产物', description: '读取项目中的验收文件', projectId: savedProject.id, executor: '',
      stage: 'todo', priority: 'high', labels: ['质量'], dueDate: '2026-11-24', parentId: '' };
    const response = await request('work/items', 'POST', fields);
    expect(response.status).toBe(201);
    const plan: WorkItem = await response.json();
    expect(native).toHaveLength(0);
    const child = JSON.parse(await network.context('create ' + JSON.stringify({ ...fields, title: '检查记录', parentId: plan.id })));
    const statusUpdate = await request('work/items/batch', 'POST', { ids: [child.id], stage: 'in_progress' });
    expect(statusUpdate.status).toBe(200);
    expect(await statusUpdate.json()).toMatchObject([{ id: child.id, stage: 'in_progress', runIds: [] }]);
    expect((await request('work/items/' + plan.id, 'PATCH', { ...fields, parentId: child.id })).status).toBe(409);
    expect((await request('work/items/' + plan.id + '/artifacts', 'POST', { value: '../outside.txt' })).status).toBe(400);
    expect((await request('work/items/' + plan.id + '/artifacts', 'POST', { value: 'result.txt' })).status).toBe(201);
    await network.context('note ' + JSON.stringify({ item_id: plan.id, value: '只检查项目范围。' }));
    const dispatchPath = `work/items/${plan.id}/dispatch`;
    const dispatchBody = { scene_id: 'scene', before: child.id };
    const dispatchResponse = await request(dispatchPath, 'POST', dispatchBody);
    expect(dispatchResponse.status).toBe(201);
    const firstDispatch = await dispatchResponse.json();
    expect(native).toHaveLength(0);
    expect(await (await request(`work/items/${plan.id}`)).json()).toMatchObject({ stage: 'todo', dispatch: firstDispatch });
    expect((await request(dispatchPath, 'POST', dispatchBody)).status).toBe(409);
    expect((await request(dispatchPath, 'PATCH', { dispatch_id: firstDispatch.id, queued: false })).status).toBe(200);
    const dispatch = await (await request(dispatchPath, 'POST', dispatchBody)).json();
    expect(dispatch.id).not.toBe(firstDispatch.id);
    expect((await request(dispatchPath, 'PATCH', { dispatch_id: dispatch.id, queued: true })).status).toBe(200);
    const run = { item_id: plan.id, dispatch_id: dispatch.id, executor: 'codex' };
    await expect(network.context('run ' + JSON.stringify({ ...run, dispatch_id: 'stale' }), undefined, 'scene')).rejects.toThrow('接管请求已变化');
    expect(native).toHaveLength(0);
    const receipt = JSON.parse(await network.context('run ' + JSON.stringify(run), undefined, 'scene'));
    expect(receipt).toMatchObject({ work_url: `beings://work/${plan.id}`, next_step: expect.stringContaining('派发轮只确认启动') });
    expect(JSON.parse(await network.context('run ' + JSON.stringify(run), undefined, 'scene'))).toMatchObject({ status: 'started', task_id: receipt.task_id });
    expect(native).toHaveLength(1);
    expect(receipt.task_id).toBe(native[0].id);
    expect((await request(`subagent/tasks/${receipt.task_id}/steer`, 'POST', { message: '补充说明' })).status).toBe(200);
    expect(steer).toHaveBeenCalledWith('fixture', '补充说明');
    expect((await request('work/items/' + plan.id + '/runs', 'POST', { scene_id: 'scene', request_id: 'new-run' })).status).toBe(409);
    expect((await network.snapshot()).items?.map(row => row.id)).toEqual([plan.id, child.id]);
    expect((await network.snapshot()).items?.find(row => row.id === plan.id)).toMatchObject({ stage: 'in_progress', executor: 'codex', runIds: [receipt.task_id] });
    const busyDelete = await request(`work/items/${plan.id}`, 'DELETE');
    expect(busyDelete.status).toBe(409);
    expect(await busyDelete.json()).toMatchObject({ error: '请等派发或执行结束后再删除任务。' });
    native[0].status = 'done';
    details.get(native[0].id)!.turns![0].task.status = 'done';
    internal.push({ id: 'sub_fixture', status: 'failed', sceneId: 'scene', createdAt: Date.now(), endedAt: Date.now(), brief: '内置失败' });
    network.bridge.invalidate();
    await Promise.all([network.collectResults(), network.collectResults()]);
    await network.collectResults();
    expect(posted).toHaveLength(3);
    expect(posted.filter(event => event.event_id === 'agent_codex_lost:lost')).toHaveLength(1);
    expect(posted).toEqual(expect.arrayContaining([expect.objectContaining({ event_id: 'agent_codex_bad:bad' }), expect.objectContaining({ task_id: receipt.task_id, scene_id: 'scene', summary: '完成验收' })]));
    const result = JSON.parse(await network.context('results'));
    expect(result).toHaveLength(4);
    expect(result.find((row: { id: string }) => row.id === 'agent_codex_lost:lost')).toMatchObject({ delivered: false, delivery: { retryAt: expect.any(Number) } });
    expect(result.find((row: { id: string }) => row.id === 'agent_codex_bad:bad')).toMatchObject({ delivered: false, delivery: { error: '回执送达失败（HTTP 400）' } });
    expect(result.find((row: { taskId: string }) => row.taskId === receipt.task_id)).toMatchObject({ delivered: true, status: 'done', planVersion: 1, deliveryVersion: 1 });
    expect(JSON.parse(await network.context('results', undefined, 'scene'))).toEqual(result.filter((row: { sceneId: string }) => row.sceneId === 'scene'));
    const selected = await network.context(`results ${plan.id} ${child.id}`, undefined, 'scene');
    expect(selected.trim().split('\n')).toHaveLength(4);
    expect(JSON.parse(selected)).toMatchObject([
      { work_id: plan.id, work_url: `beings://work/${plan.id}`, stage: 'review', result: { taskId: receipt.task_id, summary: '完成验收' } },
      { work_id: child.id, stage: 'in_progress', result: null },
    ]);
    expect(JSON.parse(await network.context(`results ${plan.id}`, undefined, 'other-scene'))[0].result).toBeNull();
    const context = JSON.parse(await network.context(plan.id));
    expect(context).toMatchObject({ id: plan.id, stage: 'review', latest_run: { id: receipt.task_id, status: 'done' },
      delivery: { status: 'available', version: 1 }, attention: { kind: 'review_delivery' } });
    expect(context).not.toHaveProperty('conversation');
    const full = await (await request(`work/items/${plan.id}`)).json();
    expect(full).toMatchObject({ stage: 'review', runIds: [receipt.task_id], artifacts: [path.join(project, 'result.txt')],
      stageHistory: [{ from: 'todo', to: 'in_progress', at: expect.any(Number) }, { from: 'in_progress', to: 'review', at: expect.any(Number) }],
      notes: [expect.objectContaining({ text: '只检查项目范围。' })] });
    const log = JSON.parse(await network.context('read-run-log ' + JSON.stringify({ task_id: receipt.task_id })));
    expect(log.entries.at(-1).text).toBe('完成验收');
    const questions = `work/items/${plan.id}/questions`;
    const question = await (await request(questions, 'POST', { prompt: '选择导出格式', blocking: true })).json();
    expect(question.resume).toMatchObject({ taskId: receipt.task_id, sceneId: 'scene' });
    expect(await (await request(`work/items/${plan.id}`)).json()).toMatchObject({ stage: 'blocked' });
    const acceptance = { resultId: receipt.task_id + ':turn', expectedVersion: 1 };
    const blockedAcceptance = await request(`work/items/${plan.id}/acceptance`, 'POST', acceptance);
    expect(blockedAcceptance.status).toBe(409);
    expect(await blockedAcceptance.json()).toEqual({ error: '任务已离开待验收状态。' });
    expect((await request(questions, 'POST', { id: question.id, action: 'answer', answer: '使用 HTML' })).status).toBe(200);
    await network.collectResults();
    expect(posted.at(-1)).toEqual({ item_id: plan.id, question_id: question.id, task_id: receipt.task_id, scene_id: 'scene' });
    expect((await request('work/items/' + plan.id, 'PATCH', { notifyBeing: 'false' })).status).toBe(400);
    expect((await request('work/items/' + plan.id, 'PATCH', { notifyBeing: false })).status).toBe(200);
    expect((await network.snapshot()).items?.find(row => row.id === plan.id)).toMatchObject({
      notifyBeing: false, latestCallback: 'sent', planHistory: [{ version: 1 }],
    });
    const continuation = { message: '应用版式', question_id: question.id };
    const continuationRequest = `subagent/tasks/${receipt.task_id}/messages`;
    expect((await request(continuationRequest, 'POST', continuation, 'other-scene')).status).toBe(409);
    // The recorded answer also consumes the follow-up budget. A rejected attempt must remain resumable.
    expect((await request(continuationRequest, 'POST', { ...continuation, message: '文'.repeat(5_333) })).status).toBe(400);
    expect((await request(continuationRequest, 'POST', continuation)).status).toBe(200);
    const resumed = (await network.snapshot()).items?.find(row => row.id === plan.id);
    expect(resumed?.questions?.find(q => q.id === question.id)?.resume?.resumedTaskId).toBe(receipt.task_id);
    // Edits after dispatch affect the next turn, including after a desktop restart.
    expect((await request('work/items/' + plan.id, 'PATCH', { notifyBeing: true })).status).toBe(200);
    const followupPrompt = '用户对「选择导出格式」的答复：使用 HTML\n\n应用版式';
    expect(send).toHaveBeenLastCalledWith('fixture', followupPrompt, undefined);
    expect((await request(continuationRequest, 'POST', continuation)).status).toBe(409);
    expect((await network.snapshot()).items?.find(row => row.id === plan.id)?.stage).toBe('in_progress');
    expect(JSON.parse(await network.context(`results ${plan.id}`, undefined, 'scene'))[0]).toMatchObject({ stage: 'in_progress', result: null });
    nativeOnline = false;
    network.bridge.invalidate();
    await network.collectResults();
    const offline = (await (await request('work/blockers')).json()).find((row: { itemId: string }) => row.itemId === plan.id);
    expect(offline).toMatchObject({ executor: 'codex', reason: 'CLI 连接已断开', checkOnly: true });
    expect(JSON.parse(await network.context(`results ${plan.id}`, undefined, offline.sceneId))[0].pendingDecisions)
      .toEqual([{ executor: 'codex', reason: offline.reason, checkOnly: true }]);
    expect(JSON.parse(await network.context(`results ${plan.id}`, undefined, 'another-scene'))[0].pendingDecisions).toEqual([]);
    expect((await request('work/blockers', 'POST', { id: offline.id, action: 'retry' })).status).toBe(409);
    network.confirmCommand = vi.fn(async () => false);
    const resolveOffline = () => network.context('resolve-blocker ' + JSON.stringify({ id: offline.id, action: 'ignore' }), undefined, 'scene');
    expect(JSON.parse(await resolveOffline())).toEqual({ cancelled: true });
    vi.mocked(network.confirmCommand).mockResolvedValueOnce(true);
    await resolveOffline();
    expect(network.confirmCommand).toHaveBeenCalledTimes(2);
    await network.collectResults();
    expect((await (await request('work/blockers')).json()).some((row: { itemId: string }) => row.itemId === plan.id)).toBe(false);
    nativeOnline = true;
    native[0].status = 'failed';
    details.get(native[0].id)!.turns!.push({
      task: { ...native[0], id: native[0].id + ':followup', error: '续聊失败' },
      steps: [{ kind: 'started', at: Date.now(), input: followupPrompt }],
    });
    network.bridge.invalidate();
    await network.collectResults();
    expect((await network.snapshot()).items?.find(row => row.id === plan.id)?.stage).toBe('blocked');
    const blockers = await (await request('work/blockers')).json();
    const nativeFailure = blockers.find((row: { itemId: string }) => row.itemId === plan.id);
    expect(nativeFailure).toMatchObject({ executor: 'codex', taskId: receipt.task_id, reason: '续聊失败' });
    expect((await request('work/blockers', 'POST', { id: nativeFailure.id, action: 'ignore' })).ok).toBe(true);
    await network.collectResults();
    expect((await (await request('work/blockers')).json()).some((row: { id: string }) => row.id === nativeFailure.id)).toBe(false);
    expect((await network.snapshot()).items?.find(row => row.id === plan.id)?.stage).toBe('blocked');
    expect(JSON.parse(await network.context(`results ${plan.id}`, undefined, 'scene'))[0]).toMatchObject({
      stage: 'blocked', result: { id: receipt.task_id + ':followup', sceneId: 'scene', summary: '续聊失败' },
    });
    expect(JSON.parse(await network.context(`results ${plan.id}`, undefined, 'other-scene'))[0].result).toBeNull();
    expect((await request('work/items/order', 'POST', { id: child.id, before: plan.id, stage: 'blocked' })).status).toBe(200);
    expect((await network.snapshot()).items?.map(row => [row.id, row.stage])).toEqual([[child.id, 'blocked'], [plan.id, 'blocked']]);
    expect((await request('work/items/batch', 'POST', { ids: [plan.id, child.id], stage: 'done' })).status).toBe(409);
    expect((await network.snapshot()).items?.map(row => row.stage)).toEqual(['blocked', 'blocked']);
    expect((await request('work/items/batch', 'POST', { ids: [child.id], stage: 'done' })).status).toBe(200);
    expect((await request(`work/items/${plan.id}`, 'PATCH', { stage: 'cancelled' })).status).toBe(200);
    expect((await request('work/results/read', 'POST', { id: receipt.task_id + ':turn' })).status).toBe(200);
    const restarted = new WorkNetwork(() => 'beings://desktop/', runtime);
    restarted.readTasks = network.readTasks;
    restarted.sceneIds = network.sceneIds;
    const persisted = await restarted.snapshot();
    expect(persisted.items?.map(row => row.stage)).toEqual(['done', 'cancelled']);
    expect(persisted.items?.find(row => row.id === plan.id)).toMatchObject({ notifyBeing: true, latestCallback: 'suppressed' });
    expect(posted).not.toContainEqual(expect.objectContaining({ event_id: receipt.task_id + ':followup' }));
    expect(persisted.results?.entries.find(row => row.id === receipt.task_id + ':turn')).toMatchObject({ read: true, portalCallback: 'sent' });
    expect(persisted.results?.entries.find(row => row.id === 'agent_codex_lost:lost')?.portalCallback).toBe('retrying');
    expect(posted.filter(event => event.event_id === 'agent_codex_lost:lost')).toHaveLength(1);
    expect(persisted.results?.entries.find(row => row.id === 'agent_codex_bad:bad')?.portalCallback).toBe('failed');
    expect(JSON.parse(await restarted.context('run ' + JSON.stringify(run), undefined, 'scene'))).toMatchObject({ task_id: receipt.task_id, status: 'started' });
    const manual = await request('work/items', 'POST', { ...fields, title: '生成 HTML 草稿', stage: 'in_progress' });
    expect(manual.status).toBe(201);
    expect(await manual.json()).toMatchObject({ stage: 'in_progress', runIds: [] });
    const edited = await request(`work/items/${child.id}`, 'PATCH', { ...fields, parentId: plan.id, stage: 'in_progress' });
    expect(edited.status).toBe(200);
    expect(await edited.json()).toMatchObject({ stage: 'in_progress', runIds: [] });
    expect((await request('work/items/batch', 'POST', { ids: [child.id], stage: 'todo' })).status).toBe(200);
    const ordered = await request('work/items/order', 'POST', { id: child.id, before: '', stage: 'in_progress' });
    expect(ordered.status).toBe(200);
    expect(await ordered.json()).toMatchObject({ id: child.id, stage: 'in_progress', runIds: [] });
    expect(native).toHaveLength(1);
    native[0].status = 'failed';
    network.bridge.invalidate();
    const latestTurn = details.get(native[0].id)!.turns!.at(-1)!;
    latestTurn.task.status = 'done';
    const sendsBeforeRetry = send.mock.calls.length;
    expect((await request(`subagent/tasks/${receipt.task_id}/retry`, 'POST', {})).status).toBe(409);
    expect(send).toHaveBeenCalledTimes(sendsBeforeRetry);
    latestTurn.task.status = 'failed';
    expect((await request(`subagent/tasks/${receipt.task_id}/retry`, 'POST', {})).status).toBe(201);
    expect(send).toHaveBeenLastCalledWith('fixture', followupPrompt, receipt.task_id + ':followup');
    expect((await network.snapshot()).items?.find(row => row.id === plan.id)?.stage).toBe('in_progress');
    const task = { id: 'sub_html', sceneId: 'scene', status: 'done', createdAt: Date.now(), endedAt: Date.now() } as const;
    const readDetails = vi.fn().mockRejectedValueOnce(new Error('执行日志暂时不可用')).mockResolvedValue([
      { taskId: task.id, steps: [{ kind: 'message', output: '报名页已生成，移动端校验通过。' }] },
    ]);
    network.readDetails = readDetails;
    internal.push(task);
    await network.collectResults();
    expect((await network.snapshot()).results?.entries.some(row => row.id === task.id)).toBe(false);
    await network.collectResults();
    expect((await network.snapshot()).results?.entries.find(row => row.id === task.id)?.summary).toBe('报名页已生成，移动端校验通过。');
    expect(readDetails).toHaveBeenCalledTimes(2);
    const grandchild = JSON.parse(await network.context('create ' + JSON.stringify({ ...fields, title: '生成交付说明页', parentId: child.id })));
    vi.mocked(network.confirmCommand).mockResolvedValueOnce(true);
    const removed = await request(`work/items/${child.id}`, 'DELETE');
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ id: child.id });
    expect((await request(`work/items/${child.id}`)).status).toBe(404);
    expect(await (await request(`work/items/${grandchild.id}`)).json()).toMatchObject({ parentId: plan.id });
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('finds a late launch after the Being command stops waiting and replays the same receipt', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-launch-')));
  const endpoint = 'fixture';
  const runtime = () => ({ directory: root, endpoint });
  const network = new WorkNetwork(() => 'beings://desktop/', runtime);
  network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: true });
  network.sceneIds = () => ['scene'];
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const released = new Promise<void>(resolve => { release = resolve; });
  const start = vi.fn(async () => {
    enter();
    await released;
    return 'late';
  });
  network.bridge = new AgentBridge([{
    id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: true }),
    list: async () => ({ projects: [], tasks: [] }), read: async () => ({ taskId: '', steps: [] }),
    start, send: async () => {}, cancel: async () => {}, close: () => {},
  }]);
  const request = (url: string, method = 'GET', body?: object) => network.handle(new Request('beings://desktop/api/' + url, {
    method, headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  }));
  try {
    const project = await (await request('subagent/projects', 'POST', { directory: root })).json();
    const plan = await (await request('work/items', 'POST', {
      title: '慢启动验收', description: '', projectId: project.id, executor: 'codex', stage: 'todo',
      priority: 'none', labels: [], dueDate: '', parentId: '',
    })).json();
    const run = 'run ' + JSON.stringify({ item_id: plan.id });
    const caller = new AbortController();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const first = network.context(run, caller.signal, 'scene');
    await entered;
    await vi.advanceTimersByTimeAsync(6000);
    const pending = JSON.parse(await first);
    caller.abort();
    vi.useRealTimers();
    expect(pending).toMatchObject({ work_id: plan.id, status: 'starting' });
    expect(pending).toMatchObject(JSON.parse(await network.context('status ' + plan.id)));
    expect(JSON.parse(await network.context(run, undefined, 'scene'))).toEqual(pending);
    release();
    await vi.waitFor(async () => {
      expect(JSON.parse(await network.context('status ' + plan.id))).toMatchObject({ status: 'started', task_id: 'agent_codex_late' });
    });
    expect(JSON.parse(await network.context(run, undefined, 'scene'))).toMatchObject({ task_id: 'agent_codex_late' });
    expect(await (await request(`work/items/${plan.id}`)).json()).toMatchObject({ stage: 'in_progress', runIds: ['agent_codex_late'] });
    expect(start).toHaveBeenCalledTimes(1);
  } finally {
    release();
    vi.useRealTimers();
    await rm(root, { recursive: true, force: true });
  }
});

it('hands off review and wakes on a dependency, all children, or time only once', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-automation-')));
  const endpoint = 'fixture';
  const runtime = () => ({ directory: root, pid: 7, endpoint });
  const submitted: SceneTask[] = [];
  const verdicts = new Map<string, string>();
  const callbacks: string[] = [];
  const workflowCallbacks: Array<Record<string, unknown>> = [];
  const fetcher: typeof fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body));
    if (String(url).endsWith('/messages')) {
      const parentTaskId = String(url).split('/').at(-2)!;
      const worker = submitted.find(task => task.id === parentTaskId)!;
      const id = 'sub_' + (submitted.length + 1);
      submitted.push({ id, parentTaskId, sceneId: worker.sceneId, workdir: worker.workdir, brief: body.message, status: 'running', createdAt: Date.now() });
      return Response.json({ task_id: id }, { status: 201 });
    }
    if (String(url).endsWith('/tasks')) {
      expect(body.defer_callback).toBe(true);
      const id = 'sub_' + (submitted.length + 1);
      submitted.push({ id, sceneId: body.scene_id, workdir: body.workdir, brief: body.brief, status: 'running', createdAt: Date.now() });
      return Response.json({ task_id: id });
    }
    callbacks.push(body.scene_id);
    if (body.workflow) {
      workflowCallbacks.push(body);
    }
    return Response.json({ delivered: true });
  };
  const bridge = new AgentBridge(['codex', 'deepseek'].map(executor => ({
    id: executor, name: executor,
    status: async () => ({ id: executor, name: executor, available: true }),
    list: async () => ({ projects: [], tasks: submitted.filter(task => task.executor === executor) }),
    start: async (directory: string, message: string) => {
      const nativeId = String(submitted.length + 1);
      submitted.push({ id: `agent_${executor}_${nativeId}`, nativeId, executor, workdir: directory,
        status: 'running', createdAt: Date.now(), sceneId: '', brief: message });
      return nativeId;
    },
    read: async (id: string) => {
      const task = submitted.find(task => task.nativeId === id)!;
      return { taskId: task.id, steps: [], turns: [{ task: { ...task, id: task.id + ':turn' }, steps: [
        { kind: 'started' as const, at: task.createdAt, input: task.brief },
        { kind: 'message' as const, at: task.createdAt, output: verdicts.get(task.id) || 'first result' },
      ] }] };
    },
    send: async () => {}, cancel: async () => {}, close: () => {},
  })));
  const connect = () => {
    const network = new WorkNetwork(() => 'beings://desktop/', runtime, fetcher);
    network.bridge = bridge;
    network.sceneIds = () => ['scene'];
    network.readTasks = async () => ({ endpoint, tasks: submitted.filter(task => !task.executor), subagentReady: true });
    network.readDetails = async (_endpoint, ids) => ids.map(taskId => ({ taskId, steps: [{ kind: 'message', at: Date.now(), output: 'Worker delivery' }] }));
    return network;
  };
  const network = connect();
  const command = async (name: string, input: object) => JSON.parse(await network.context(name + ' ' + JSON.stringify(input)));
  try {
    await writeFile(path.join(root, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
    await writeFile(path.join(root, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture', workflowCallbacks: true }));
    const savedProject = await network.handle(new Request('beings://desktop/api/subagent/projects', {
      method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
      body: JSON.stringify({ directory: root }),
    }));
    const project = await savedProject.json();
    const fields: WorkItemFields = { title: 'Primary', description: 'Initial requirements', projectId: project.id,
      executor: 'codex', stage: 'todo', priority: 'none', labels: [], dueDate: '', parentId: '' };
    execFileSync('git', ['-C', root, 'init', '-q']);
    execFileSync('git', ['-C', root, '-c', 'user.name=Work', '-c', 'user.email=work@localhost', 'commit', '--allow-empty', '-qm', 'website baseline']);
    const quote = '交付一个可以离线打开的首页。';
    const splitRef = await network.saveSplit(endpoint, 'scene', { title: '官网', body: quote + '\n另一项任务负责案例页。' });
    const primary = JSON.parse(await network.context('create ' + JSON.stringify({ ...fields, isolated: true, splitRef, quote }), undefined, 'scene'));
    expect(primary.next_step).toContain('portal_work 的 task.automate');
    const parent = await command('create', { ...fields, title: 'Parent', stage: 'blocked' });
    const child = await command('create', { ...fields, title: 'Child', parentId: parent.id });
    const otherChild = await command('create', { ...fields, title: 'Other child', parentId: parent.id, stage: 'done' });
    const extraChildren = [];
    for (const title of ['Copy', 'Cases', 'Offline assets']) {
      extraChildren.push(await command('create', { ...fields, title, parentId: parent.id, stage: 'done' }));
    }
    const waiting = JSON.parse(await network.context('create ' + JSON.stringify({ ...fields, title: 'Dependency' }), undefined, 'scene'));
    const draftStep = await command('create', { ...fields, title: '产品官网移动端验收' });
    const timed = await command('create', { ...fields, title: 'Timed' });
    const rule = { executor: 'deepseek', instruction: 'Check the output' };
    await expect(command('automate', { item_id: primary.id, scene_id: 'unknown', handoff: rule })).rejects.toThrow('当前客户端对话');
    await command('automate', { item_id: primary.id, scene_id: 'scene', handoff: rule });
    await command('automate', { item_id: parent.id, scene_id: 'scene', wakeup: { ...rule, kind: 'children_done' } });
    await command('automate', { item_id: waiting.id, scene_id: 'scene', wakeup: { ...rule, kind: 'task_done', itemId: primary.id } });
    const progress = JSON.parse(await network.context('progress', undefined, 'scene'));
    expect(progress.targets.find((row: WorkItem) => row.id === waiting.id)).toMatchObject({ stage: 'todo', waitingFor: '等待「Primary」验收完成。', prerequisiteId: primary.id });
    await expect(command('update', { item_id: waiting.id, stage: 'done' })).rejects.toThrow('等待「Primary」验收完成。');
    await command('automate', { item_id: draftStep.id, scene_id: 'scene', wakeup: { ...rule, kind: 'task_done', itemId: primary.id, enabled: false } });
    const initialNow = Date.now();
    await command('automate', { item_id: timed.id, scene_id: 'scene', wakeup: { ...rule, kind: 'at', at: initialNow + 60_000 } });
    await command('run', { item_id: primary.id, scene_id: 'scene' });
    await network.collectResults();
    expect(submitted).toHaveLength(1);
    expect(submitted[0].brief).toContain(quote);
    expect(submitted[0].brief).not.toContain('另一项任务');
    const assetNames = ['index.html', 'cases.html', 'cases.json', 'copy.md', 'site.css', 'site.js', 'release.zip'];
    for (const name of assetNames) await writeFile(path.join(submitted[0].workdir!, name), name);
    verdicts.set(submitted[0].id, 'first result ' + assetNames.map(name => '[' + name + '](' + name + ')').join(' '));
    submitted[0].status = 'done';
    bridge.invalidate();
    await Promise.all([network.collectResults(), network.collectResults()]);
    expect(submitted.map(task => task.executor)).toEqual(['codex', 'deepseek']);
    expect(submitted[1].brief).not.toContain(path.join(submitted[0].workdir!, 'release.zip'));
    expect(submitted[1].brief).not.toContain('first result');
    await expect(command('automate', { item_id: primary.id, scene_id: 'scene', handoff: null })).rejects.toThrow('请等待本轮审核结束');
    verdicts.set(submitted[1].id, 'Reviewer evidence only');
    submitted[1].status = 'done';
    bridge.invalidate();
    await network.collectResults();
    expect(callbacks).toEqual(['scene', 'scene']);
    expect(submitted).toHaveLength(2);
    await expect(command('update', { item_id: primary.id, stage: 'done' })).rejects.toThrow('请打开交付');
    const primaryDelivery = (await network.snapshot()).items!.find(item => item.id === primary.id)!.executions!.find(run => run.deliveryVersion)!;
    await command('accept', { item_id: primary.id, resultId: primaryDelivery.resultId, expectedVersion: primaryDelivery.planVersion || 1 });
    await command('update', { item_id: primary.id, specification: 'Verify the offline release archive' });
    await network.collectResults();
    expect(submitted).toHaveLength(2);
    expect((await network.snapshot()).items!.find(item => item.id === waiting.id)?.wakeup?.status).toBe('armed');
    await command('accept', { item_id: primary.id, resultId: primaryDelivery.resultId, expectedVersion: 2, deliveryPlanVersion: 1 });
    await command('update', { ...fields, item_id: child.id, title: 'Child', parentId: parent.id, stage: 'done' });
    const restarted = connect();
    const time = vi.spyOn(Date, 'now').mockReturnValue(initialNow + 60_001);
    try {
      await restarted.collectResults();
      await restarted.collectResults();
    } finally { time.mockRestore(); }
    expect(submitted).toHaveLength(5);
    expect(submitted[0].workdir).not.toBe(root);
    expect(submitted[1]).toMatchObject({ executor: 'deepseek', workdir: submitted[0].workdir });
    const items = (await restarted.snapshot()).items!;
    expect(items.find(item => item.id === primary.id)?.handoff).toMatchObject({ status: 'started', runId: submitted[1].id });
    expect(items.find(item => item.id === draftStep.id)?.wakeup).toMatchObject({ status: 'paused', itemId: primary.id });
    expect(items.filter(item => item.wakeup?.status === 'started')).toHaveLength(3);
    for (const child of [otherChild, ...extraChildren]) {
      expect(submitted[2].brief).toContain('前置任务「' + child.title + '」已完成');
      expect(submitted[2].brief).not.toContain(child.id);
    }
    expect(submitted[3].brief).toContain(primary.title);
    const archivedZip = items.find(item => item.id === primary.id)?.executions?.[0].files?.find(file => file.name === 'release.zip');
    expect(archivedZip).toBeDefined();
    expect(submitted[1].brief).toContain(archivedZip!.path);
    expect(submitted[3].brief).toContain(archivedZip!.path);
    expect(submitted[3].brief).not.toContain('first result');
    expect(submitted[3].brief).not.toContain('Reviewer evidence only');
    const config = await restarted.handle(new Request(`beings://desktop/api/subagent/projects/${project.id}`, {
      method: 'PATCH', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
      body: JSON.stringify({ executor: 'codex', handoff: rule }),
    }));
    expect(config.status).toBe(200);
    const inherited = JSON.parse(await restarted.context('create ' + JSON.stringify({ ...fields, title: 'Inherits project rules', executor: '' })));
    await restarted.context('run ' + JSON.stringify({ item_id: inherited.id }), undefined, 'scene');
    expect(submitted[5].executor).toBe('codex');
    submitted[5].status = 'done';
    bridge.invalidate();
    await restarted.collectResults();
    expect(submitted[6].executor).toBe('deepseek');
    expect(submitted[6].brief).toContain(rule.instruction);
    expect((await restarted.snapshot()).items?.find(item => item.id === inherited.id)?.handoff).toMatchObject({ status: 'started', runId: submitted[6].id });

    const projectRules = await restarted.handle(new Request(`beings://desktop/api/subagent/projects/${project.id}`, {
      method: 'PATCH', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
      body: JSON.stringify({ executor: 'internal', handoff: rule, portalCallback: true }),
    }));
    expect(await projectRules.json()).toMatchObject({ rules: { executor: 'internal', handoff: rule, portalCallback: true } });
    const flow = JSON.parse(await restarted.context('create ' + JSON.stringify({ ...fields, title: 'Release review', executor: '' })));
    const run = await restarted.context('run ' + JSON.stringify({ item_id: flow.id }), undefined, 'scene');
    const worker = submitted.at(-1)!;
    expect(JSON.parse(run).task_id).toBe(worker.id);
    await restarted.collectResults();
    expect(workflowCallbacks).toHaveLength(0);
    Object.assign(worker, { status: 'done', endedAt: Date.now() });
    bridge.invalidate();
    await restarted.collectResults();
    const reviewer = submitted.at(-1)!;
    expect(reviewer.executor).toBe('deepseek');
    expect(reviewer.brief).toContain('Worker delivery');
    expect(workflowCallbacks).toHaveLength(0);
    const beforeReview = callbacks.length;
    reviewer.status = 'done';
    bridge.invalidate();
    // A local capability mismatch is provably before fetch. A 503 after
    // submission is covered separately and must never authorize replay.
    const readyFile = path.join(root, '.portal-ready.json');
    const ready = await readFile(readyFile);
    await writeFile(readyFile, JSON.stringify({ pid: runtime().pid, nonce: crypto.randomUUID() }));
    try {
      await restarted.collectResults();
    } finally {
      await writeFile(readyFile, ready);
    }
    expect(callbacks).toHaveLength(beforeReview);
    expect(workflowCallbacks).toHaveLength(0);
    const retry = connect();
    const getFlow = async () => (await retry.snapshot()).items!.find((item) => item.id === flow.id)!;
    const completedFlow = await getFlow();
    expect(completedFlow).toMatchObject({
      stage: 'review',
      workflow: { reviewTaskId: reviewer.id, callback: { delivered: false } },
    });
    expect(completedFlow.executions?.map((execution) => execution.deliveryVersion)).toEqual([
      1,
      undefined,
    ]);
    await retry.collectResults();
    expect(workflowCallbacks).toHaveLength(0);
    expect(completedFlow.workflow!.callback!.retryBeforeSend).toBe(true);
    const afterRetry = vi
      .spyOn(Date, 'now')
      .mockReturnValue(completedFlow.workflow!.callback!.retryAt!);
    try {
      await retry.collectResults();
      await retry.collectResults();
    } finally {
      afterRetry.mockRestore();
    }
    expect(workflowCallbacks).toHaveLength(1);
    expect(workflowCallbacks[0]).toMatchObject({
      task_id: worker.id,
      event_id: `${worker.id}:workflow`,
      executor: 'internal',
      scene_id: 'scene',
      status: 'done',
      workflow: { work_id: flow.id, review_task_id: reviewer.id },
    });
    expect(workflowCallbacks[0].summary).toContain('Worker delivery');
    expect(workflowCallbacks[0].summary).toContain('first result');
    expect((await getFlow()).workflow?.callback).toEqual({ delivered: true });
    const [delivery, reviewReport] = completedFlow.executions!;
    const priorReceipt = {
      id: delivery.resultId!, taskId: worker.id, workItemId: completedFlow.id, delivered: true,
      status: 'done' as const, executor: 'internal', sceneId: 'scene', title: '', summary: '', at: Date.now(),
    };
    const pendingReview = {
      ...completedFlow, workflow: { ...completedFlow.workflow!, callback: { delivered: false, unconfirmed: true } },
    };
    expect(resultWithPortalCallback(priorReceipt, [pendingReview], [priorReceipt]).portalCallback).toBe('unconfirmed');
    expect(resultWithPortalCallback(priorReceipt, [completedFlow], [priorReceipt]).portalCallback).toBe('retrying');
    const reviewProgress = await (await retry.handle(new Request('beings://desktop/api/work/progress', {
      headers: { 'X-Being-Endpoint': endpoint, 'X-Work-Scene': 'scene' },
    }))).json();
    expect(reviewProgress.targets.find((target: { id: string }) => target.id === flow.id)?.result).toMatchObject({ id: delivery.resultId, summary: expect.stringContaining('Worker delivery') });
    const acceptance = (resultId: string) => retry.handle(new Request(`beings://desktop/api/work/items/${flow.id}/acceptance`, {
      method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
      body: JSON.stringify({ resultId, expectedVersion: completedFlow.planHistory!.at(-1)!.version }),
    }));
    expect((await acceptance(reviewReport.resultId)).status).toBe(409);
    expect(await (await acceptance(delivery.resultId)).json()).toMatchObject({ stage: 'done', acceptedDeliveryVersion: 1, resultId: delivery.resultId });

    const failed = JSON.parse(await retry.context('create ' + JSON.stringify({ ...fields, title: 'Failed worker', executor: 'codex' })));
    await retry.context('run ' + JSON.stringify({ item_id: failed.id }), undefined, 'scene');
    const failedWorker = submitted.at(-1)!;
    expect(failedWorker.executor).toBe('codex');
    const workerCount = submitted.length;
    const callbackCount = callbacks.length;
    failedWorker.status = 'failed';
    bridge.invalidate();
    await retry.collectResults();
    expect(submitted).toHaveLength(workerCount);
    expect(callbacks).toHaveLength(callbackCount + 1);
    expect(workflowCallbacks.at(-1)).toMatchObject({ task_id: failedWorker.id, status: 'failed', workflow: { work_id: failed.id } });

    const reviewCommand = async (name: string, input: object) => JSON.parse(await retry.context(name + ' ' + JSON.stringify(input), undefined, 'scene'));
    const automatic = await reviewCommand('create', { ...fields, title: 'Being 验收', executor: 'internal', isolated: true, notifyBeing: false });
    await reviewCommand('automate', { item_id: automatic.id, scene_id: 'scene', handoff: { executor: 'being', instruction: '核对交付' } });
    await retry.context('run ' + JSON.stringify({ item_id: automatic.id }), undefined, 'scene');
    const autoWorker = submitted.at(-1)!;
    const beforeCallback = callbacks.length;
    Object.assign(autoWorker, { status: 'done', endedAt: Date.now() });
    await retry.collectResults();
    await connect().collectResults();
    expect(callbacks).toHaveLength(beforeCallback + 1);
    expect(workflowCallbacks.at(-1)?.summary).toContain(autoWorker.id);
    expect(workflowCallbacks.at(-1)?.summary).toContain(autoWorker.workdir);
    expect(autoWorker.workdir).not.toBe(root);
    expect((await retry.snapshot()).items?.find(row => row.id === automatic.id)).toMatchObject({
      stage: 'review', handoff: { executor: 'being', callback: { delivered: true, resultId: autoWorker.id } },
    });

    const automaticProgress = JSON.parse(await retry.context('progress', undefined, 'scene'));
    expect(automaticProgress.targets.find((row: WorkItem) => row.id === automatic.id)?.execution).toMatchObject({reviewing:true,beingReview:'sent'});
    expect(JSON.parse(await retry.context(automatic.id)).being_review).toMatchObject({status:'sent',delivered_at:expect.any(Number)});
    const claim = {item_id:automatic.id,resultId:autoWorker.id,expectedVersion:1};
    await expect(reviewCommand('review-start',{...claim,expectedVersion:2})).rejects.toThrow();
    await expect(retry.context('review-start '+JSON.stringify(claim),undefined,'other')).rejects.toThrow();
    const parsed = workCliCommand('delivery review-start --input ' + JSON.stringify(claim));
    if ('help' in parsed) throw new Error(parsed.help);
    const claimed = JSON.parse(await retry.context(parsed.command, undefined, 'scene', parsed.workInput));
    expect(await reviewCommand('review-start',claim)).toEqual(claimed);
    expect(JSON.parse(await connect().context(automatic.id)).being_review).toMatchObject({status:'started',started_at:claimed.startedAt});
    expect(JSON.parse(await retry.context('attention')).some((row: WorkItem) => row.id === automatic.id)).toBe(false);
    await reviewCommand('accept', { item_id: automatic.id, resultId: autoWorker.id, expectedVersion: 1 });
    await reviewCommand('update', { item_id: automatic.id, stage: 'review' });
    const reopened = connect();
    await reopened.collectResults();
    await expect(reviewCommand('review-start',claim)).rejects.toThrow();
    expect(callbacks).toHaveLength(beforeCallback + 1);
    expect(JSON.parse(await reopened.context('attention')).some((row: WorkItem) => row.id === automatic.id)).toBe(true);
    expect(JSON.parse(await reopened.context(automatic.id)).attention).toMatchObject({ kind: 'review_delivery', id: autoWorker.id });
    const unsuccessful = await reviewCommand('create', { ...fields, title: 'Being 审核失败回执', executor: 'internal' });
    await reviewCommand('automate', { item_id: unsuccessful.id, scene_id: 'scene', handoff: { executor: 'being', instruction: '核对交付' } });
    await reviewCommand('run', { item_id: unsuccessful.id });
    const timedOut = submitted.at(-1)!;
    Object.assign(timedOut, { status: 'timeout', endedAt: Date.now(), error: '执行超时' });
    const beforeTimeout = callbacks.length;
    await retry.collectResults();
    await connect().collectResults();
    expect(callbacks.length).toBe(beforeTimeout + 1);
    expect(workflowCallbacks.at(-1)).toMatchObject({status:'timeout', scene_id:'scene', workflow:{work_id:unsuccessful.id}});
    expect((await retry.snapshot()).items?.find(item => item.id === unsuccessful.id)?.stage).toBe('blocked');

    for (const [verdict, stage] of [['WORK_REVIEW_PASS', 'done'], ['WORK_REVIEW_REVISE', 'blocked'], ['WORK_REVIEW_PASS', 'review']]) {
      const task = await reviewCommand('create', { ...fields, title: verdict, executor: 'internal' });
      if (stage === 'review') await reviewCommand('automate', { item_id: task.id, scene_id: 'scene',
        handoff: { executor: 'codex', instruction: '核实文件', requireHumanAcceptance: true } });
      await retry.context('run ' + JSON.stringify({ item_id: task.id }), undefined, 'scene');
      const work = submitted.at(-1)!;
      Object.assign(work, { status: 'done', endedAt: Date.now() });
      await retry.collectResults();
      const review = submitted.at(-1)!;
      expect(review.brief).toContain(stage === 'review' ? '保持待验收状态，由用户确认' : 'WORK_REVIEW_PASS ' + work.id);
      verdicts.set(review.id, verdict + ' ' + work.id);
      review.status = 'done';
      bridge.invalidate();
      await retry.collectResults();
      const result = (await retry.snapshot()).items?.find(row => row.id === task.id);
      expect(result?.stage).toBe(stage);
      expect(result?.executions?.filter(run => run.deliveryVersion)).toHaveLength(1);
      if (stage === 'done') expect(result?.acceptedDeliveryVersion).toBe(1);
      else if (stage === 'review') expect(result?.acceptedResultId).toBeUndefined();
      else {
        const request = (body?: object) => retry.handle(new Request('beings://desktop/api/work/blockers', {
          method: body ? 'POST' : 'GET', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
        }));
        const blockers = await (await request()).json();
        const blocker = blockers.find((row: { itemId: string }) => row.itemId === task.id);
        expect((await request({ id: blocker.id, action: 'retry' })).status).toBe(200);
        expect(submitted.at(-1)).toMatchObject({ parentTaskId: work.id, brief: expect.stringContaining(verdict) });
        expect((await retry.snapshot()).items?.find(row => row.id === task.id)?.stage).toBe('in_progress');
      }
    }
    const oldGoal = await reviewCommand('create-goal', { title: '旧目标', outcome: 'A', acceptanceCriteria: ['A'], status: 'active' });
    const newGoal = await reviewCommand('create-goal', { title: '新目标', outcome: 'B', acceptanceCriteria: ['B'], status: 'active' });
    await reviewCommand('link-project', { project_id: project.id, goal_id: oldGoal.id });
    const moved = await reviewCommand('create', { ...fields, title: '审核期间改挂目标', executor: 'internal' });
    await reviewCommand('run', { item_id: moved.id });
    const original = submitted.at(-1)!;
    Object.assign(original, { status: 'done', endedAt: Date.now() });
    await retry.collectResults();
    const oldReview = submitted.at(-1)!;
    expect(oldReview.id).not.toBe(original.id);
    await reviewCommand('link-project', { project_id: project.id, goal_id: newGoal.id, expectedGoalId: oldGoal.id });
    verdicts.set(oldReview.id, 'WORK_REVIEW_PASS ' + original.id);
    oldReview.status = 'done';
    bridge.invalidate();
    await retry.collectResults();
    expect((await retry.snapshot()).items?.find(item => item.id === moved.id)?.stage).toBe('review');
    await reviewCommand('note', { item_id: primary.id, value: '保留已有交付的样式' });
    await reviewCommand('note', { item_id: child.id, value: '仅限其他任务的记录' });
    await reviewCommand('update', { ...fields, item_id: primary.id, stage: 'todo', executor: 'deepseek' });
    await reviewCommand('run', { item_id: primary.id, request_id: 'new-executor' });
    const resumed = submitted.at(-1)!;
    expect(resumed).toMatchObject({ executor: 'deepseek', workdir: submitted[0].workdir });
    for (const fact of [quote, archivedZip!.source]) expect(resumed.brief).toContain(fact);
    for (const history of ['Reviewer evidence only', '保留已有交付的样式']) expect(resumed.brief).not.toContain(history);
    expect(resumed.brief).not.toContain('仅限其他任务的记录');
    verdicts.set(resumed.id, 'Second worker delivery');
    resumed.status = 'done';
    bridge.invalidate();
    await retry.collectResults();
    const secondReview = submitted.at(-1)!;
    expect(secondReview.id).not.toBe(resumed.id);
    expect(secondReview.id).not.toBe(submitted[1].id);
    expect(secondReview.brief).toContain('Second worker delivery');
    expect((await retry.snapshot()).items?.find(item => item.id === primary.id)?.handoff?.runId).toBe(secondReview.id);
    for (const via of ['Work', 'Portal']) {
      const task = await reviewCommand('create', { ...fields, title: 'Recover reviewer via ' + via });
      await reviewCommand('automate', { item_id: task.id, scene_id: 'scene', handoff: { executor: 'internal', instruction: 'Check output' } });
      await reviewCommand('run', { item_id: task.id });
      const worker = submitted.at(-1)!;
      worker.status = 'done';
      bridge.invalidate();
      await retry.collectResults();
      const review = submitted.at(-1)!;
      expect(review.id).toMatch(/^sub_/);
      Object.assign(review, { status: 'timeout', endedAt: Date.now(), error: 'Review timed out' });
      await retry.collectResults();
      if (via === 'Work') {
        const blockers = await (await retry.handle(new Request('beings://desktop/api/work/blockers', { headers: { 'X-Being-Endpoint': endpoint } }))).json();
        const issue = blockers.find((row: { itemId: string }) => row.itemId === task.id);
        const response = await retry.handle(new Request('beings://desktop/api/work/blockers', {
          method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: issue.id, action: 'retry', note: '继续审核' }),
        }));
        expect(response.status).toBe(200);
      } else {
        submitted.push({ id: 'sub_direct_review', parentTaskId: review.id, sceneId: 'scene', status: 'running', createdAt: Date.now() });
      }
      const resumed = submitted.at(-1)!;
      expect(resumed.parentTaskId).toBe(review.id);
      const count = submitted.length;
      Object.assign(resumed, { status: 'done', endedAt: Date.now() });
      await retry.collectResults();
      const restored = (await retry.snapshot()).items!.find(row => row.id === task.id)!;
      expect(restored).toMatchObject({ stage: 'review', activeRun: { taskId: resumed.id }, handoff: { runId: resumed.id } });
      expect(restored.executions?.filter(run => run.deliveryVersion).map(run => run.taskId)).toEqual([worker.id]);
      expect(submitted).toHaveLength(count);
    }
    const quiet = await reviewCommand('create', { ...fields, title: '静默交付', executor: 'codex', notifyBeing: false });
    const count = callbacks.length;
    await reviewCommand('run', { item_id: quiet.id });
    submitted.at(-1)!.status = 'done';
    bridge.invalidate();
    await retry.collectResults();
    expect(submitted.at(-1)!.executor).toBe('deepseek');
    submitted.at(-1)!.status = 'done';
    bridge.invalidate();
    await retry.collectResults();
    expect(callbacks).toHaveLength(count);
    expect((await retry.snapshot()).items?.find(item => item.id === quiet.id)).toMatchObject({
      stage: 'review', latestCallback: 'suppressed', handoff: { status: 'started' },
    });
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('queues budget and launch failures for the active Being, retries with a note, and persists decisions', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-blockers-')));
  const endpoint = 'fixture';
  const runtime = () => ({ directory, endpoint, pid: 7 });
  let available = false;
  const sent: string[] = [];
  const network = new WorkNetwork(() => 'beings://desktop/', runtime, async (_url, init) => {
    sent.push(JSON.parse(String(init?.body)).brief);
    return Response.json({ task_id: 'sub_recovered' });
  });
  const tasks: SceneTask[] = [];
  network.readTasks = async () => ({ endpoint, tasks, subagentReady: available });
  network.sceneIds = () => ['scene'];
  network.confirmCommand = async () => true;
  const signal = vi.fn();
  network.onBlockersChanged = signal;
  const request = (path: string, body?: object, target = network) => target.handle(new Request('beings://desktop/api/' + path, {
    method: body ? 'POST' : 'GET', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  }));
  try {
    await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'test' }));
    await writeFile(path.join(directory, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'test', port: 4321, token: 'fixture' }));
    const { project } = JSON.parse(await network.context('add-project ' + JSON.stringify({ directory }), undefined, 'scene'));
    const item = JSON.parse(await network.context('create ' + JSON.stringify({ title: '生成官网', projectId: project.id, executor: 'internal' }), undefined, 'scene'));
    expect((await request('work/items/' + item.id + '/runs', { scene_id: 'scene', executor: 'internal' })).status).toBe(409);
    const [environment] = await (await request('work/blockers')).json();
    expect(environment).toMatchObject({ itemId: item.id, executor: 'internal', title: '生成官网', reason: expect.stringContaining('不可用') });
    expect(await (await request('work/attention')).json()).toMatchObject([{ id: item.id, stage: 'todo', reason: environment.reason }]);
    expect((await network.snapshot()).items?.find(row => row.id === item.id)?.reason).toBe(environment.reason);
    expect(signal).toHaveBeenCalledWith(endpoint, true);
    expect(sent).toEqual([]);
    available = true;
    expect((await request('work/blockers', { id: environment.id, action: 'retry', note: '先生成首页' })).ok).toBe(true);
    expect(await (await request('work/attention')).json()).toEqual([]);
    expect(sent).toEqual([expect.stringContaining('先生成首页')]);
    expect((await request('work/blockers', { id: environment.id, action: 'retry' })).status).toBe(409);
    tasks.push({ id: 'sub_recovered', status: 'budget_exhausted', error: 'Budget exceeded', sceneId: 'scene', createdAt: Date.now(), endedAt: Date.now() });
    await network.collectResults();
    await network.collectResults();
    const issues = await (await request('work/blockers')).json();
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ itemId: item.id, reason: 'Budget exceeded' });
    const missing = path.join(directory, 'deleted-project');
    await mkdir(missing);
    const added = JSON.parse(await network.context('add-project ' + JSON.stringify({ directory: missing }), undefined, 'scene'));
    const site = JSON.parse(await network.context('create ' + JSON.stringify({ title: '检查网站目录', projectId: added.project.id, executor: 'internal' }), undefined, 'scene'));
    await rm(missing, { recursive: true });
    const failure = await request('work/items/' + site.id + '/runs', { scene_id: 'scene', executor: 'internal' });
    expect(failure.status).toBe(404);
    const { error } = await failure.json();
    expect(error).toContain('工作目录不存在');
    const directoryIssue = (await (await request('work/blockers')).json()).find((row: WorkItem) => row.title === site.title);
    expect(directoryIssue).toMatchObject({ itemId: site.id, executor: 'internal', reason: error });
    expect((await request('work/blockers', { id: directoryIssue.id, action: 'ignore' })).ok).toBe(true);
    const reopened = new WorkNetwork(() => 'beings://desktop/', runtime);
    expect((await (await request('work/blockers', undefined, reopened)).json()).some((row: WorkItem) => row.title === site.title)).toBe(false);
    const restarted = new WorkNetwork(() => 'beings://desktop/', runtime);
    restarted.readTasks = network.readTasks;
    expect(await (await request('work/blockers', undefined, restarted)).json()).toEqual(issues);
    expect((await request('work/blockers', { id: issues[0].id, action: 'abandon' }, restarted)).ok).toBe(true);
    expect((await (await request('work/items/' + item.id, undefined, restarted)).json()).stage).toBe('cancelled');
    expect(await (await request('work/blockers', undefined, restarted)).json()).toEqual([]);
    const failed = { id: 'sub_standalone', sceneId: 'scene', createdAt: Date.now(), endedAt: Date.now(), status: 'timeout' as const };
    tasks.push(failed);
    await restarted.collectResults();
    expect(await (await request('work/blockers', undefined, restarted)).json()).toMatchObject([{ taskId: failed.id }]);
    tasks.push({ id: 'sub_resume_standalone', parentTaskId: failed.id, sceneId: 'scene', createdAt: Date.now(), status: 'running' });
    await restarted.collectResults();
    expect(await (await request('work/blockers', undefined, restarted)).json()).toEqual([]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('restores independent chat split choices and task progress after restart, including repeated submissions and different conversations', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-split-'));
  const endpoint = 'fixture';
  const open = () => {
    const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint }));
    network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: true });
    return network;
  };
  try {
    const original = open();
    const body = '【范围选择】\n页面范围\n自定义：先做产品首页\n\n【未纳入的步骤】\n多页导航\n\n【纳入的步骤】\n交付首页\n\n【执行方式】\n先建成待办。';
    const incoming = `/work 我已确认以下任务方案，请按此创建：产品官网\n\n${body}`;
    const splits = submittedWorkSplits(incoming + '\n\n' + incoming.replace('先做产品首页', '已跳过') + '\n\n[客户端斜杠功能上下文]\ntransport instructions');
    expect(splits).toHaveLength(2);
    expect(splits[0].body).toBe(body);
    const dynamicBody = '交付可离线浏览的官网\n\n【纳入的任务】\n由 Being 根据目标与已有任务动态拓展。\n\n【验收标准】\n断网可浏览\n\n【执行方式】\n先建成待办。';
    const [dynamicSplit] = submittedWorkSplits('/work 我已确认以下目标方案，请按此创建：离线官网\n\n' + dynamicBody);
    expect(dynamicSplit).toEqual({ title: '离线官网', body: dynamicBody, scope: undefined });
    const dynamicRef = await original.saveSplit(endpoint, 'dynamic', dynamicSplit);
    const dynamicGoal = JSON.parse(await original.context('create-goal ' + JSON.stringify({
      title: dynamicSplit.title, outcome: '交付可离线浏览的官网', acceptanceCriteria: ['断网可浏览'], status: 'active',
      splitRef: dynamicRef, quote: '交付可离线浏览的官网',
    }), undefined, 'dynamic'));
    const dynamicProgress = JSON.parse(await open().context('progress', undefined, 'dynamic'));
    expect(dynamicProgress.records[0]).toMatchObject({ body: dynamicBody, targets: [{ id: dynamicGoal.id }] });
    const refs = await Promise.all(splits.map(split => original.saveSplit(endpoint, 'main', split)));
    expect(await original.saveSplit(endpoint, 'main', splits[0])).toBe(refs[0]);
    expect(refs[1]).not.toBe(refs[0]);
    const create = (scene: string, splitRef: string, quote = '先做产品首页') => original.context('create ' + JSON.stringify({ title: '首页', splitRef, quote }), undefined, scene);
    const item = JSON.parse(await create('main', refs[0]));
    await expect(create('another', refs[0])).rejects.toThrow('找不到本次对话');
    await expect(create('main', refs[1])).rejects.toThrow('逐字引用');
    await expect(create('main', refs[0], '提前上线')).rejects.toThrow('逐字引用');
    const restored = open();
    expect(JSON.parse(await restored.context('progress', undefined, 'another'))).toEqual({ records: [], targets: [] });
    const main = JSON.parse(await restored.context('progress', undefined, 'main'));
    expect(main.records).toHaveLength(2);
    expect(main.records.find((r: { id: string }) => r.id === refs[0])).toMatchObject({ body, targets: [{ id: item.id, stage: 'todo' }] });
    expect(main.records.find((r: { id: string }) => r.id === refs[1]).targets).toEqual([]);
    expect((await restored.snapshot()).items).toMatchObject([{ confirmedExcerpt: { splitId: refs[0], text: '先做产品首页' } }]);
    const revised = JSON.parse(await restored.context('update ' + JSON.stringify({ ...item, item_id: item.id, splitRef: refs[1], quote: '交付首页' }), undefined, 'main'));
    expect(revised.planHistory.map((plan: WorkItem) => plan.confirmedExcerpt?.text)).toEqual(['先做产品首页', '交付首页']);

    const manual = JSON.parse(await restored.context('create {"title":"主持人签到"}'));
    const goal = JSON.parse(await restored.context('create-goal {"title":"举办开放日","outcome":"记录来宾","status":"active","acceptanceCriteria":[]}'));
    const sourceRef = 'b6b093af-50a2-4fc2-a2ca-ecab65d5c12d';
    restored.resolveChatSource = async (_endpoint, sceneId) => ({ sceneId, seq: 42 });
    await restored.context('update ' + JSON.stringify({ item_id: manual.id, sourceRef }), undefined, 'planning');
    await restored.context('update-goal ' + JSON.stringify({ goal_id: goal.id, sourceRef }), undefined, 'planning');
    const question = JSON.parse(await restored.context('ask ' + JSON.stringify({ item_id: manual.id, prompt: '开场时间？' }), undefined, 'planning'));
    const reopened = open();
    reopened.resolveChatSource = async (_endpoint, sceneId) => ({ sceneId, seq: 43 });
    const change='update '+JSON.stringify({item_id:manual.id,title:'来宾签到',sourceRef});
    await reopened.context(change,undefined,'another');
    await reopened.context(change,undefined,'another');
    const related=JSON.parse(await open().context('progress',undefined,'another'));
    expect(related.targets).toMatchObject([{id:manual.id,chatSource:{sceneId:'planning',seq:42},chatUpdates:[{sceneId:'another',seq:43}]}]);
    const planning = JSON.parse(await reopened.context('progress', undefined, 'planning'));
    expect(planning.targets).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: manual.id, sourceSceneId: 'planning', questions: [question] }),
      expect.objectContaining({ id: goal.id, sourceSceneId: 'planning' }),
    ]));
    const answers = await Promise.all(['09:00', '10:00'].map(answer => reopened.handle(new Request(`beings://desktop/api/work/items/${manual.id}/questions`, {
      method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: question.id, action: 'answer', answer }),
    }))));
    expect(answers.map(response => response.status).sort()).toEqual([200, 409]);
    const savedAnswer = await answers.find(response => response.ok)!.json();
    expect(JSON.parse(await reopened.context('answer '+JSON.stringify({item_id:manual.id,id:question.id,action:'answer',answer:savedAnswer.answer}),undefined,'planning'))).toEqual(savedAnswer);
    expect(JSON.parse(await open().context('item ' + JSON.stringify({ item_id: manual.id }))).questions).toEqual([savedAnswer]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('tracks one finished conversation once, without launching or accepting a delivery', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-track-')));
  const endpoint='fixture';
  const task={id:'sub_direct',sceneId:'room',status:'done' as const,brief:'访谈结论',createdAt:1,endedAt:2};
  const fetcher=vi.fn<typeof fetch>();
  const open=()=>{
    const network=new WorkNetwork(()=> 'beings://desktop/',()=>({directory,endpoint}),fetcher);
    network.readTasks=async()=>({endpoint,tasks:[task]});
    return network;
  };
  try {
    const store = new WorkItems(path.join(directory,'work-projects','items'));
    await store.update(endpoint,data=>data.results.push({id:task.id,taskId:task.id,sceneId:'room',executor:'internal',at:2,title:task.brief,status:'done',summary:'三份访谈'}));
    const network=open();
    const track=(taskId=task.id)=>network.handle(new Request('beings://desktop/api/work/sessions/sub_direct/track',{
      method:'POST',headers:{'X-Being-Endpoint':endpoint,'Content-Type':'application/json'},body:JSON.stringify({taskId,turnId:''}),
    }));
    expect((await track('sub_stale')).status).toBe(409);
    const [first,second]=await Promise.all([track(),track()]);
    expect(first.status).toBe(200);
    const {id}=await first.json();
    expect(await second.json()).toEqual({id});
    const saved=await open().snapshot();
    expect(saved.items).toMatchObject([{id,sourceSceneId:'room',stage:'review',runIds:['sub_direct'],executions:[{resultId:task.id,deliveryVersion:1}]}]);
    expect(saved.results?.entries).toMatchObject([{workItemId:id,summary:'三份访谈'}]);
    expect(fetcher).not.toHaveBeenCalled();
  }finally{await rm(directory,{recursive:true,force:true});}
});

it('only awaits a result for a tracked conversation when its turn can still be collected', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-track-history-')));
  const endpoint = 'fixture';
  const tasks: SceneTask[] = [
    { id: 'sub_history', sceneId: 'room', status: 'done', brief: 'Imported', createdAt: 1, endedAt: 2 },
    { id: 'sub_current', sceneId: 'room', status: 'done', brief: 'Current', createdAt: 4, endedAt: 5 },
  ];
  try {
    const store = new WorkItems(path.join(directory, 'work-projects', 'items'));
    await store.update(endpoint, data => { data.since = 3; });
    const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint }), vi.fn<typeof fetch>());
    network.readTasks = async () => ({ endpoint, tasks });
    for (const task of tasks) {
      const response = await network.handle(new Request(`beings://desktop/api/work/sessions/${task.id}/track`, {
        method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId: task.id, turnId: '' }),
      }));
      expect(response.status).toBe(200);
    }
    const summaries = JSON.parse(await network.context('read-items {"scope":"scene"}', undefined, 'room')).entries;
    expect(summaries).toMatchObject([
      { stage: 'in_progress', latest_run: { id: 'sub_current' }, attention: { kind: 'check_delivery' }, delivery: { status: 'pending' } },
      { stage: 'todo', latest_run: { id: 'sub_history' }, attention: null, delivery: { status: 'none' } },
    ]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it.each(['codex', 'deepseek'])('never promotes a previous local result after a %s session continued outside Work', async executor => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-track-native-')));
  const endpoint = 'fixture';
  const id = 'agent_' + executor + '_direct';
  const task = { id, executor, nativeId: 'direct', sceneId: 'room', status: 'done' as const, createdAt: 1, brief: 'First' };
  let latest = id + ':first';
  const read = vi.fn(async () => ({ taskId: id, steps: [], turns: [{ task: { ...task, id: latest }, steps: [] }] }));
  try {
    const store = new WorkItems(path.join(directory, 'work-projects', 'items'));
    await store.update(endpoint, data => {
      data.nativeSessionIds = [id];
      data.results.push({ taskId: id, id: latest, executor, at: 2, status: 'done', title: task.brief, sceneId: 'room', summary: 'Original receipt' });
    });
    const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint }), vi.fn<typeof fetch>());
    network.readTasks = async () => ({ endpoint, tasks: [] });
    network.bridge = new AgentBridge([{
      id: executor, name: executor, status: async () => ({ id: executor, name: executor, available: true }),
      list: async () => ({ projects: [], tasks: [{ ...task, latestTurnId: executor === 'codex' ? latest : undefined }] }),
      read, start: async () => '', send: async () => {}, cancel: async () => {}, close: () => {},
    }]);
    const track = (turnId: string) => network.handle(new Request(`beings://desktop/api/work/sessions/${id}/track`, {
      method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskId: id, turnId }),
    }));
    const previous = (await network.snapshot()).tasks[0].latestTurnId;
    latest = id + ':second';
    if (previous) expect((await track(previous)).status).toBe(409);
    expect((await track(previous ? latest : '')).status).toBe(200);
    const saved = await network.snapshot();
    expect(saved.items).toMatchObject([{ stage: 'todo', runIds: [id] }]);
    expect(saved.results?.entries[0].workItemId).toBeUndefined();
    if (previous) expect(read).not.toHaveBeenCalled();
  } finally { await rm(directory, { recursive: true, force: true }); }
});
