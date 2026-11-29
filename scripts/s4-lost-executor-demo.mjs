// A run whose executor is lost (D8), on the real task service: a store in a temporary directory, the service's own
// routes and commands, its own 4-second patrol, and an executor that is a real process started for this one run.
//
// The executor is a node process that leads its own process group. It starts a child in that group, which writes one
// line a second, and the child starts a grandchild that leaves the group (detached). Half way through, the executor is
// killed with SIGKILL: it ends nothing and reports nothing. graceMinutes is set to 1 and the script then really waits
// for it to pass. It changes nothing by hand after that.
//
// Every line under 对照 is read from the store file on disk or from `ps`, not from an answer of the service. The script
// signals only processes it started itself, touches nothing outside its temporary directory and reaches no Heart.
//
//   node scripts/s4-lost-executor-demo.mjs        (about 70 seconds)
//
// Exit code 0 when every line under 对照 is true, 1 when one is not.
import { build } from 'esbuild';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The task service and the fixture are TypeScript: bundle them as they are, with their packages left to Node, which finds them from inside the repository.
const bundle = path.join(repo, 'node_modules', '.cache', `s4-lost-executor-demo-${process.pid}.mjs`);
/** Every process of this script's executor carries this word in its command line, so `ps` can tell them from anything else. */
const marker = `s4-demo-${process.pid}`;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
/** The processes that are running, as `ps` lists them. One that has exited and only waits to be reaped is not running. */
const ps = () => execFileSync('ps', ['-axo', 'pid=,ppid=,pgid=,stat=,command='], { encoding: 'utf8' }).trim().split('\n').map(line => {
  const [pid, ppid, pgid, stat, ...command] = line.trim().split(/\s+/);
  return { pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), stat, command: command.join(' ') };
}).filter(row => !row.stat.startsWith('Z'));
/** The processes of this script's executor that are running. */
const mine = () => ps().filter(row => row.command.includes(marker));

// What each process of the fake executor does. The parent and the child are one group; the grandchild is not in it.
const executorSource = `
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const [role, marker] = process.argv.slice(2);
if (role === 'parent') spawn(process.execPath, [__filename, 'child', marker], { stdio: 'ignore' });
if (role === 'child') {
  const away = spawn(process.execPath, [__filename, 'grandchild', marker], { detached: true, stdio: 'ignore' });
  away.unref();
  fs.writeFileSync('pids.json', JSON.stringify({ child: process.pid, grandchild: away.pid }));
  let line = 0;
  setInterval(() => fs.appendFileSync('ticks.txt', ++line + ' ' + new Date().toISOString() + '\\n'), 1000);
}
setInterval(() => {}, 1000);
`;

let fixture, patrolTimer, matches = false;
try {
  await build({ stdin: { contents: [
    `export { scheduleFixture, scene } from './tests/work-schedule-fixture';`,
    `export { AgentBridge } from './desktop/main/agent-bridge/registry';`,
    `export { workItemState } from './desktop/shared/work';`,
  ].join('\n'), resolveDir: repo, loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: bundle, logLevel: 'silent' });
  const { scheduleFixture, scene, AgentBridge, workItemState } = await import(pathToFileURL(bundle).href);

  fixture = await scheduleFixture();
  const { root, network, person, command } = fixture;
  const work = path.join(root, 'executor');
  await mkdir(work);
  await writeFile(path.join(work, 'fake-executor.cjs'), executorSource);
  const ticks = async () => (await readFile(path.join(work, 'ticks.txt'), 'utf8').catch(() => '')).split('\n').filter(Boolean).length;

  // The executor as the task service sees it. A run is one process group, started for that run and for nothing else;
  // nothing ends a run here, so the executor goes on listing it as running, the way a list outlives a dead worker.
  const tasks = [];
  let parent;
  network.bridge = new AgentBridge([{
    id: 'fake', name: '假专属执行器', status: async () => ({ id: 'fake', name: '假专属执行器', available: true }),
    list: async () => ({ projects: [], tasks }),
    start: async (directory, message) => {
      parent = spawn(process.execPath, [path.join(work, 'fake-executor.cjs'), 'parent', marker], { cwd: work, detached: true, stdio: 'ignore' });
      tasks.push({ id: 'agent_fake_run1', nativeId: 'run1', executor: 'fake', workdir: directory, status: 'running', createdAt: Date.now(), sceneId: '', brief: message });
      return 'run1';
    },
    read: async () => ({ taskId: 'agent_fake_run1', steps: [], turns: [{ task: { ...tasks[0], id: 'agent_fake_run1:turn' }, steps: [{ at: tasks[0].createdAt, kind: 'started', input: tasks[0].brief }] }] }),
    send: async () => {},
    // The executor's own stop is asked of the executor process. When that process is gone there is nobody to ask.
    cancel: async () => {
      if (!mine().some(row => row.pid === parent.pid)) throw new Error('执行器进程已经不在了');
      process.kill(parent.pid, 'SIGINT');
    },
    runGroup: () => parent.pid,
    close() {},
  }]);

  /** The store, read from the file the task service wrote. */
  const store = async () => {
    const directory = path.join(root, 'work-projects', 'items');
    const [file] = (await readdir(directory)).filter(name => name.endsWith('.json'));
    return JSON.parse(await readFile(path.join(directory, file), 'utf8'));
  };
  /** The state word is not stored. It is derived here from what the file holds, the way the service derives it: the runs that ended, and the one still awaited. */
  const stateOf = (data, item) => workItemState(item, { verdicts: data.verdicts, runs: [
    ...(item.executions || []).filter(run => !run.late).sort((a, b) => a.at - b.at)
      .map(run => ({ status: run.status, at: run.at, lost: run.lost, error: data.results.find(row => row.id === run.resultId)?.summary })),
    ...(item.activeRun && data.pending.some(row => row.taskId === item.activeRun.taskId) ? [{ status: 'running' }] : [])] });
  const look = async id => { const data = await store(); const item = data.items.find(row => row.id === id); return { data, item, state: stateOf(data, item) }; };
  const ok = async (what, answer) => { if (answer.status >= 300) throw new Error(`${what}: HTTP ${answer.status} ${JSON.stringify(answer.body)}`); return answer.body; };
  const lines = [];
  const check = (text, value) => { lines.push([text, !!value]); };
  const seconds = ms => (ms / 1000).toFixed(1);

  console.log('══ 1. 建任务、写检查项、being 认领、run ══');
  const { id } = await ok('create', await person('items', 'POST', { title: '做报名页', description: '', projectId: '', executor: 'fake', priority: 'none', labels: [], dueDate: '', parentId: '',
    workdirPolicy: 'isolated', acceptanceCriteria: '' }));
  await command('criteria', { item_id: id, text: '手机上能填完表单' });
  await command('claim', { item_id: id, reason: '这件归我跟' });
  const run = await command('run', { item_id: id });
  const started = await look(id);
  const submittedAt = started.data.pending[0]?.submittedAt;
  const ownerBefore = JSON.stringify(started.item.owner), historyBefore = JSON.stringify(started.item.ownerHistory);
  console.log(`   任务 ${id}`);
  console.log(`   @work run 回的执行编号：${run.task_id}；假执行器父进程 pid=${parent.pid}（自己一个进程组）`);
  console.log(`   存储文件：activeRun=${JSON.stringify(started.item.activeRun)}  pending ${started.data.pending.length} 行  执行记录 ${started.item.executions?.length || 0} 条  负责人=${ownerBefore}`);
  console.log(`   状态词（用文件里的数据现推）：${started.state.label} / nextActor=${started.state.nextActor} / ${started.state.stateReason}`);
  check(`开跑后存储文件里：activeRun 是这次执行 ${run.task_id}、pending 有它一行、还没有执行记录，推出的状态词是「在做」（执行器在动）`,
    started.item.activeRun?.taskId === run.task_id && started.data.pending.length === 1 && started.data.pending[0].taskId === run.task_id && !started.item.executions
      && started.state.label === '在做' && started.state.nextActor === 'executor');

  // The patrol of the desktop: the same call, every 4 seconds (bootstrap.ts).
  const patrolErrors = [];
  patrolTimer = setInterval(() => { void network.collectResults().catch(error => { patrolErrors.push(error); }); }, 4000);

  for (let waited = 0; await ticks() < 3; waited += 100) { if (waited > 15_000) throw new Error('假执行器的子进程没有写出行'); await sleep(100); }
  const { child, grandchild } = JSON.parse(await readFile(path.join(work, 'pids.json'), 'utf8'));
  const up = mine();
  console.log(`   ps：父 ${parent.pid}（pgid ${up.find(row => row.pid === parent.pid)?.pgid}）、同组子 ${child}（pgid ${up.find(row => row.pid === child)?.pgid}）、detached 孙 ${grandchild}（pgid ${up.find(row => row.pid === grandchild)?.pgid}）；子进程已写 ${await ticks()} 行`);
  check(`ps：父进程 ${parent.pid} 和子进程 ${child} 在同一个进程组 ${parent.pid}，孙进程 ${grandchild} 不在这个组`,
    up.find(row => row.pid === parent.pid)?.pgid === parent.pid && up.find(row => row.pid === child)?.pgid === parent.pid
      && up.some(row => row.pid === grandchild) && up.find(row => row.pid === grandchild).pgid !== parent.pid);

  console.log('\n══ 2. 跑到一半，kill -9 假执行器的父进程 ══');
  process.kill(parent.pid, 'SIGKILL');
  const killedAt = Date.now();
  await sleep(1500);
  const afterKill = mine();
  const ticksAfterKill = await ticks();
  console.log(`   ps：父进程在不在=${afterKill.some(row => row.pid === parent.pid)}  同组子在不在=${afterKill.some(row => row.pid === child)}  孙在不在=${afterKill.some(row => row.pid === grandchild)}；子进程已写 ${ticksAfterKill} 行`);
  check(`kill -9 之后 ps：父进程 ${parent.pid} 没了，同组子进程 ${child} 和孙进程 ${grandchild} 都还在跑（执行器是失联，不是正常结束）`,
    !afterKill.some(row => row.pid === parent.pid) && afterKill.some(row => row.pid === child) && afterKill.some(row => row.pid === grandchild));

  console.log('\n══ 3. graceMinutes 设成 1，真等宽限期过 ══');
  await ok('settings', await person('settings', 'PUT', { key: 'graceMinutes', value: 1 }));
  const settings = (await store()).events.filter(event => event.type === 'settings_changed').map(event => event.title);
  console.log(`   配置改动事件（存储文件）：${settings.join('；')}`);
  let inside, failed;
  for (let shown = 0; !failed; await sleep(500)) {
    const now = await look(id);
    const since = Date.now() - submittedAt;
    if (now.item.executions?.length) { failed = now; break; }
    if (since > 100_000) throw new Error('过了 100 秒，存储文件里还没有执行记录');
    if (since >= 30_000 && !inside) inside = { ...now, since, group: ps().filter(row => row.pgid === parent.pid).length, ticks: await ticks() };
    if (since - shown >= 10_000) {
      shown = since;
      console.log(`   提交后 ${seconds(since)} 秒：存储文件 activeRun=${now.item.activeRun?.taskId || '无'}、执行记录 ${now.item.executions?.length || 0} 条，状态词 ${now.state.label}/${now.state.nextActor}；`
        + `ps 组 ${parent.pid} 里 ${ps().filter(row => row.pgid === parent.pid).length} 个进程；子进程已写 ${await ticks()} 行`);
    }
  }
  check(`宽限期内（提交后 ${seconds(inside.since)} 秒）没有判：存储文件里 activeRun 还在、没有执行记录，状态词还是「在做」；ps 组里还有 ${inside.group} 个进程，子进程还在写（${inside.ticks} 行）`,
    inside.item.activeRun?.taskId === run.task_id && !inside.item.executions && inside.state.label === '在做' && inside.state.nextActor === 'executor' && inside.group >= 1 && inside.ticks > ticksAfterKill);

  console.log('\n══ 4. 不手动改任何东西，读 ══');
  const groupAtFailure = ps().filter(row => row.pgid === parent.pid);
  const ticksAtFailure = await ticks();
  // Two more patrols, so that a second failure would have been written if one could be.
  await sleep(9000);
  const { data, item, state } = await look(id);
  const [execution] = item.executions;
  const result = data.results.find(row => row.id === execution.resultId);
  const finished = data.events.filter(event => event.type === 'run_finished' && event.workId === id);
  const groupNow = ps().filter(row => row.pgid === parent.pid);
  const ticksNow = await ticks();
  const grandchildRow = mine().find(row => row.pid === grandchild);
  console.log(`   执行记录（存储文件）：${JSON.stringify(item.executions)}`);
  console.log(`   对应的结果（存储文件）：${JSON.stringify(result)}`);
  console.log(`   run_finished 事件（存储文件）${finished.length} 条：${finished.map(event => `#${event.seq} ${event.title} —— ${event.detail}`).join('；')}`);
  console.log(`   负责人（存储文件）：${JSON.stringify(item.owner)}`);
  console.log(`   activeRun=${JSON.stringify(item.activeRun)}  pending ${data.pending.length} 行  lost ${data.lost?.length || 0} 行`);
  console.log(`   状态词（用文件里的数据现推）：${state.label} / nextActor=${state.nextActor} / ${state.stateReason}`);
  console.log(`   判失败落盘时间：提交后 ${seconds(execution.at - submittedAt)} 秒，kill -9 后 ${seconds(execution.at - killedAt)} 秒`);
  console.log(`   ps：进程组 ${parent.pid} 里 ${groupNow.length} 个进程；子进程 ${child} 在不在=${mine().some(row => row.pid === child)}；ticks.txt 落盘时 ${ticksAtFailure} 行、9 秒后 ${ticksNow} 行`);
  console.log(`   ps：孙进程 ${grandchild} ${grandchildRow ? `还在（pgid ${grandchildRow.pgid}，ppid ${grandchildRow.ppid}）` : '不在了'}`);

  check('执行记录 failed：存储文件里这件任务只有一条执行记录，是这次执行，status=failed、lost=true，activeRun 已清掉',
    item.executions.length === 1 && execution.taskId === run.task_id && execution.status === 'failed' && execution.lost === true && !item.activeRun);
  check(`原因句：结果的 summary 是「执行器失联超过 1 分钟」，run_finished 事件的说明以它开头（实际：${result?.summary} / ${finished[0]?.detail}）`,
    result?.summary === '执行器失联超过 1 分钟' && result.status === 'failed' && finished[0]?.detail?.startsWith('执行器失联超过 1 分钟'));
  check('负责人没变：owner 和 ownerHistory 跟开跑时逐字相同（being，「这件归我跟」）', JSON.stringify(item.owner) === ownerBefore && JSON.stringify(item.ownerHistory) === historyBefore && item.owner.kind === 'being');
  check(`状态词：「在做」、轮到 being，理由句说上一次执行失联（实际：${state.label} / ${state.nextActor} / ${state.stateReason}）`,
    state.label === '在做' && state.nextActor === 'being' && state.stateReason === '上一次执行失联（执行器失联超过 1 分钟），等 Being 决定重跑还是要问');
  check(`sideEffectsMayRemain：执行记录上是 true（出组的孙进程收不到），结果上也是 true（实际：${execution.sideEffectsMayRemain} / ${result?.sideEffectsMayRemain}）`,
    execution.sideEffectsMayRemain === true && result?.sideEffectsMayRemain === true);
  check(`同组子进程已死：ps 里进程组 ${parent.pid} 落盘那一刻 ${groupAtFailure.length} 个进程、现在 ${groupNow.length} 个，子进程 ${child} 不在，ticks.txt 9 秒里没有再长（${ticksAtFailure} → ${ticksNow}）`,
    groupAtFailure.length === 0 && groupNow.length === 0 && !mine().some(row => row.pid === child) && ticksNow === ticksAtFailure);
  check(`detached 孙进程还活着：ps 里 ${grandchild} 还在跑，没有被碰`, !!grandchildRow);
  check(`run_finished 只落了一条（落盘后又过了两轮巡检）：${finished.length} 条，status 在标题里是失败`, finished.length === 1 && finished[0].title === '执行结束：失败' && finished[0].runId === run.task_id);
  check(`是真等出来的：失败落盘在提交后 ${seconds(execution.at - submittedAt)} 秒（宽限期 60 秒 + 至多一轮巡检和收进程的时间）`, execution.at - submittedAt > 60_000 && execution.at - submittedAt < 75_000);
  check(`巡检没有抛过错误（${patrolErrors.length} 个）`, patrolErrors.length === 0);

  console.log('\n══ 收尾：脚本清掉自己起的孙进程 ══');
  clearInterval(patrolTimer);
  for (const row of mine()) process.kill(row.pid, 'SIGKILL');
  await sleep(500);
  const left = mine();
  console.log(`   ps：带 ${marker} 标记的进程还剩 ${left.length} 个`);
  check(`脚本结束时自己起的进程一个不剩（ps 里带 ${marker} 的进程 ${left.length} 个）`, left.length === 0);

  console.log('\n══ 对照 ══');
  for (const [text, value] of lines) console.log(`${value ? '✓' : '✗'} ${text}`);
  matches = lines.every(([, value]) => value);
} catch (error) {
  console.error(error);
} finally {
  clearInterval(patrolTimer);
  // Whatever of the executor is still there is this script's own: every one of them carries its marker.
  for (const row of mine()) process.kill(row.pid, 'SIGKILL');
  await fixture?.close();
  await rm(bundle, { force: true });
}
process.exit(matches ? 0 : 1);
