import { expect, it } from 'vitest';
import { codexDetail } from '../../desktop/main/agent-bridge/codex';
import { applyWorkOutcome, recordWorkExecution, setContinuedRun, workTurnOutput } from '../../desktop/main/work/execution';
import type { SubagentStep } from '../../desktop/shared/subagent/tasks';
import type { WorkData } from '../../desktop/main/work/items';
import { workReadTask } from '../../desktop/main/work/reads';
import { workGoalEvidence, workLatestDelivery, workReviewExecution, type WorkItem, type WorkResult } from '../../desktop/shared/work/domain';

it.each(['pass', 'revise', 'waiting', 'manual'] as const)('keeps the original delivery through a continued review (%s)', verdict => {
  const item: WorkItem = {
    id: 'work_1', title: '交付', projectId: 'project', executor: 'codex', stage: 'in_progress',
    priority: 'none', description: '', labels: [], dueDate: '', parentId: '', createdAt: 1, updatedAt: 1,
    runIds: ['worker', 'review'], artifacts: [], notes: [], runRoots: { followup: 'review' },
    handoff: { kind: 'review', id: 'rule', sceneId: 'room', executor: 'deepseek', instruction: '核对',
      status: 'started', runId: 'review', requireHumanAcceptance: verdict === 'manual' },
  };
  const data: WorkData = { items: [item], results: [], since: 1, pending: [] };
  const delivery: WorkResult = { id: 'v1', taskId: 'worker', executor: 'codex', at: 2, planVersion: 1,
    status: 'done', sceneId: 'room', title: item.title, summary: '完成' };
  recordWorkExecution(item, delivery);
  recordWorkExecution(item, delivery);
  setContinuedRun(item, { taskId: 'followup' });
  expect(item.handoff?.runId).toBe('followup');
  if (verdict === 'waiting') item.questions = [{ id: 'q', prompt: '确认', options: [], status: 'answered',
    answer: '继续', resume: { taskId: 'followup', sceneId: 'room' } }];
  const report: WorkResult = { id: 'report', taskId: 'followup', executor: 'deepseek', at: 3,
    status: 'done', sceneId: 'room', title: item.title,
    summary: verdict === 'revise' ? 'WORK_REVIEW_REVISE v1' : 'WORK_REVIEW_PASS v1' };
  recordWorkExecution(item, report);
  expect(item.executions).toHaveLength(2);
  expect(report.deliveryVersion).toBeUndefined();
  expect(workReviewExecution(item)?.resultId).toBe('v1');
  const worker = workLatestDelivery(item)!;
  expect(worker).toMatchObject({ resultId: 'v1', deliveryVersion: 1 });
  applyWorkOutcome(data, report, item, { worker });
  expect(workReadTask(item, new Map())).toMatchObject({
    latest_run: { id: 'followup', result_id: 'report' },
    delivery: { status: verdict === 'pass' ? 'accepted' : 'available', id: 'v1', version: 1 },
  });
  expect(item.stage).toBe({ pass: 'done', revise: 'blocked', waiting: 'blocked', manual: 'review' }[verdict]);
  expect(item.acceptedResultId).toBe(verdict === 'pass' ? 'v1' : undefined);
  if (verdict === 'revise') expect(data.blockers).toMatchObject([{ taskId: 'worker', executor: 'codex' }]);
  else expect(data.blockers).toBeUndefined();
  delete item.handoff;
  recordWorkExecution(item, report);
  expect(workLatestDelivery(item)).toBe(worker);
  expect(report.deliveryVersion).toBeUndefined();
});

it('keeps the accepted delivery distinct from a newer run and falls back to version for old records', () => {
  const item: WorkItem = {
    id: 'work_2', title: '交付', projectId: 'project', executor: 'codex', stage: 'done',
    priority: 'none', description: '', labels: [], dueDate: '', parentId: '', createdAt: 1, updatedAt: 1,
    runIds: ['first', 'second'], artifacts: [], notes: [], acceptedResultId: 'v1',
    executions: [
      { resultId: 'v1', taskId: 'first', status: 'done', at: 1, executor: 'codex', deliveryVersion: 1 },
      { resultId: 'v2', taskId: 'second', status: 'done', at: 2, executor: 'codex', deliveryVersion: 2 },
    ],
  };
  expect(workLatestDelivery(item)?.resultId).toBe('v2');
  expect(workReviewExecution(item)?.resultId).toBe('v1');
  expect(workReadTask(item, new Map())).toMatchObject({
    latest_run: { id: 'second', result_id: 'v2' }, delivery: { id: 'v1', status: 'accepted' }, attention: null,
  });
  delete item.acceptedResultId;
  item.acceptedDeliveryVersion = 1;
  expect(workReadTask(item, new Map()).delivery).toMatchObject({ status: 'accepted', id: 'v1' });
});

it.each(['internal', 'codex'] as const)('separates %s rework receipts from deliverables across replay and review', executor => {
  const worker = executor === 'internal' ? 'sub_work' : 'agent_codex_work';
  const item: WorkItem = {
    id: 'work_3', title: 'Report', projectId: '', executor, stage: 'in_progress',
    priority: 'none', description: '', labels: [], dueDate: '', parentId: '', createdAt: 1, updatedAt: 1,
    runIds: [worker, 'review'], artifacts: [], notes: [],
  };
  const data: WorkData = { items: [item], results: [], since: 1, pending: [] };
  const file = { source: '/project/report.md', path: '/archive/one/report.md', name: 'report.md', bytes: 8, sha256: 'one' };
  function finish(summary: string, files?: WorkResult['files'], request?: string) {
    const at = data.results.length + 1;
    const taskId = executor === 'internal' && at > 1 ? 'sub_turn' + at : worker;
    if (taskId !== worker) (item.runRoots ??= {})[taskId] = worker;
    setContinuedRun(item, { taskId, submittedAt: executor === 'internal' ? undefined : at });
    applyWorkOutcome(data, undefined, item);
    const result: WorkResult = { id: worker + ':' + at, taskId, executor, at, planVersion: 1,
      status: 'done', sceneId: 'room', title: item.title, summary, files };
    recordWorkExecution(item, result, request);
    data.results.push(result);
    applyWorkOutcome(data, result, item);
    return result;
  }

  const first = finish('Report', [file]);
  const original = workLatestDelivery(item)!;
  original.reviews = [{ index: 0, verdict: 'fail', evidence: 'Missing dates' }];
  const copy = structuredClone(original);
  item.handoff = { kind: 'review', id: 'rule', sceneId: 'room', executor: 'deepseek',
    instruction: 'Check the report', status: 'started', runId: 'review' };
  const ask = finish('Which month?', undefined, 'Add dates. WORK_DELIVERED / WORK_NEEDS_INPUT');
  expect(ask).toMatchObject({ status: 'done', needsInput: true });
  expect(item.stage).toBe('blocked');
  expect(item.handoff.status).toBe('started');
  expect(data.blockers).toMatchObject([{ taskId: ask.taskId, needsInput: true, reason: expect.stringContaining('Which month?') }]);
  expect(workReadTask(item, new Map(), data.blockers![0])).toMatchObject({
    latest_run: { status: 'done', result_id: ask.id },
    delivery: { id: first.id, version: 1 }, attention: { kind: 'answer_executor' },
  });

  const again = finish('日期范围也要包含周末吗？', undefined, 'January. WORK_DELIVERED / WORK_NEEDS_INPUT');
  expect(again.needsInput).toBe(true);
  expect(data.blockers).toHaveLength(1);
  expect(data.blockers![0].taskId).toBe(again.taskId);
  expect(workReviewExecution(item)).toEqual(copy);
  const revised = finish('Updated the dates. Do you want a PDF as well?', [{ ...file, path: '/archive/two/report.md', sha256: 'two' }]);
  expect(item.stage).toBe('review');
  expect(item.handoff.status).toBe('armed');
  expect(data.blockers).toEqual([]);
  expect(revised.deliveryVersion).toBe(2);
  recordWorkExecution(item, ask);
  expect(item.executions?.map(row => row.deliveryVersion)).toEqual([1, undefined, undefined, 2]);
  expect(item.executions![0]).toEqual(copy);
  expect(workReviewExecution(item)?.resultId).toBe(revised.id);

  const taskId = executor === 'internal' ? 'sub_turn5' : worker;
  item.questions = [{ id: 'details', prompt: 'Which dates?', options: [], status: 'open',
    resume: { taskId, sceneId: 'room', submittedAt: executor === 'internal' ? undefined : 5 } }];
  const waiting = finish('Waiting for a choice.');
  expect(waiting.needsInput).toBe(true);
  expect(item.stage).toBe('blocked');
  expect(workLatestDelivery(item)?.resultId).toBe(revised.id);
  expect(data.blockers).toEqual([]); // The existing question already owns the reply.
});

it.each([
  ['没有修改任何文件。请补充具体意见。', undefined, true],
  ['标题已更新，没有修改文件名。', 'different', false],
  ['已更新 [报告](article.md)，没有修改代码。', 'different', false],
  ['还缺少日期。\nWORK_NEEDS_INPUT', 'different', true],
  ["I haven't changed any files.", undefined, true],
  ['具体要改哪里？', undefined, true],
  ['是要改这份 [参考稿](reference.txt) 吗？', 'other', true],
  ['Which file should I edit?', undefined, true],
  ['Please provide the missing path.', undefined, true],
  ['Which input?\n`WORK_NEEDS_INPUT`', 'other', true],
  ['请确认是 [参考稿](reference.txt) 吗？我没有修改任何文件。', 'other', true],
  ['[原文](article.md)', 'same', true],
  ['WORK_DELIVERED', undefined, false],
  ['Updated draft\n\nCan cities grow without consuming more land?', undefined, false],
  ['新版文案：请提供订单编号。\nWORK_DELIVERED', undefined, false],
  ['Updated the guide. Did this help?', 'different', false],
] as const)('classifies rework output %s independently of the exit status', (summary, attachment, needsInput) => {
  const file = { source: '/article.md', path: '/archive/article.md', name: 'article.md', sha256: 'same', bytes: 8 };
  const item: WorkItem = {
    id: 'work_4', title: 'Guide', projectId: '', executor: 'codex', stage: 'in_progress',
    priority: 'none', description: '', labels: [], dueDate: '', parentId: '', createdAt: 1, updatedAt: 1,
    runIds: ['worker'], artifacts: [], notes: [],
    executions: [{ taskId: 'worker', executor: 'codex', at: 1, status: 'done', resultId: 'first', files: [file], deliveryVersion: 1 }],
  };
  const result: WorkResult = {
    id: 'next', taskId: 'worker', executor: 'codex', at: 2, status: 'done', title: item.title, sceneId: 'room', summary,
    files: attachment && [{ ...file, source: attachment === 'other' ? '/reference.txt' : file.source, sha256: attachment }],
  };
  recordWorkExecution(item, result);
  expect(!!result.needsInput).toBe(needsInput);
  const empty = summary === 'WORK_DELIVERED';
  expect(!!result.noOutput).toBe(empty);
  expect(result.deliveryVersion).toBe(needsInput || empty ? undefined : 2);
  expect(result.summary).not.toMatch(/WORK_NEEDS_INPUT|WORK_DELIVERED/);
  if (needsInput) expect(result.files).toBeUndefined();
});

it('does not create an initial delivery when a worker asks for input', () => {
  const item:WorkItem={id:'work_ask',title:'Report',stage:'in_progress',projectId:'',executor:'internal',
    description:'',priority:'none',dueDate:'',labels:[],parentId:'',createdAt:1,updatedAt:1,notes:[],artifacts:[],runIds:['sub_first']};
  const ask:WorkResult={id:'sub_first',taskId:'sub_first',executor:'internal',at:2,status:'done',title:item.title,sceneId:'room',summary:'哪一个月？\nWORK_NEEDS_INPUT'};
  const data:WorkData={items:[item],results:[ask],pending:[],since:1};
  recordWorkExecution(item,ask);
  recordWorkExecution(item,ask);
  applyWorkOutcome(data,ask,item);
  expect(ask).toMatchObject({needsInput:true,summary:'哪一个月？'});
  expect(item.executions).toHaveLength(1);
  expect(workReviewExecution(item)).toBeUndefined();
  expect(workReadTask(item,new Map(),data.blockers?.[0])).toMatchObject({stage:'blocked',delivery:{status:'none'}});
  const clarification: WorkResult = { id: 'sub_clarify', taskId: 'sub_clarify', executor: 'internal',
    at: 3, status: 'done', title: item.title, sceneId: 'room', summary: 'Which timezone?' };
  recordWorkExecution(item, clarification, 'March. WORK_DELIVERED / WORK_NEEDS_INPUT');
  applyWorkOutcome(data, clarification, item);
  expect(clarification.needsInput).toBe(true);
  expect(item.stage).toBe('blocked');
  expect(workLatestDelivery(item)).toBeUndefined();
  const delivered:WorkResult={id:'sub_next',taskId:'sub_next',executor:'internal',at:3,status:'done',title:item.title,sceneId:'room',summary:'三月报告\nWORK_DELIVERED'};
  recordWorkExecution(item,delivered);
  applyWorkOutcome(data,delivered,item);
  expect(delivered).toMatchObject({summary:'三月报告',deliveryVersion:1});
  expect(data.blockers).toEqual([]);
  const report:WorkResult={id:'sub_progress',taskId:'sub_progress',executor:'internal',at:4,status:'done',title:item.title,sceneId:'room',summary:'汇总了一半。\nWORK_PROGRESS'};
  item.activeRun={taskId:report.taskId};
  recordWorkExecution(item,report);
  recordWorkExecution(item,report);
  applyWorkOutcome(data,report,item);
  expect(report).toMatchObject({progressOnly:true,summary:'汇总了一半。'});
  expect(report.deliveryVersion).toBeUndefined();
  expect(workReviewExecution(item)?.resultId).toBe(delivered.id);
  expect(workReadTask(item,new Map(),data.blockers?.[0])).toMatchObject({
    stage:'blocked', latest_run:{progress_only:true}, delivery:{version:1},
    attention:{kind:'continue_run',id:report.taskId}, signal:{kind:'waiting'},
  });
  expect(data.blockers?.[0].reason).toContain('汇总了一半。');
});

it.each([
  ['empty output', [], 'noOutput'],
  ['whitespace', [{kind:'message', output:'   '}], 'noOutput'],
  ['empty delivery marker', [{kind:'message', output:'WORK_DELIVERED'}], 'noOutput'],
  ['commentary', [{kind:'message', phase:'commentary', output:'I will check.'}], 'noOutput'],
  ['denied tool after a promise', [{kind:'message', output:'I will save the file.'}, {kind:'tool', name:'fileChange'}, {kind:'tool-result', failed:true}], 'noOutput'],
  ['denied operation', [{kind:'tool-result', failed:true}, {kind:'message', output:'拒绝访问，无法完成。'}], 'noOutput'],
  ['successful recovery report', [{kind:'tool-result', failed:true}, {kind:'message', output:'拒绝访问，无法完成。已改用备份拿到结果 42。'}], 'deliveryVersion'],
  ['denial used as example text', [{kind:'message', output:'拒绝访问，无法完成。'}], 'deliveryVersion'],
  ['terminal question', [{kind:'tool', name:'ask_question', callId:'ask', input:'{"question":"Select a month."}'}, {kind:'tool-result', callId:'ask', failed:true}], 'needsInput'],
  ['unanswered question before closing text', [{kind:'tool', name:'request_user_input', input:'{"questions":[{"question":"Select a month."}]}'}, {kind:'message', output:'Awaiting answer.'}], 'needsInput'],
  ['plain clarification', [{kind:'message',output:'Which month?'}], 'needsInput'],
  ['recovered tool error', [{kind:'tool-result', failed:true}, {kind:'message', output:'The result is 42.'}], 'deliveryVersion'],
  ['answered question', [{kind:'tool', name:'ask_question', callId:'ask'}, {kind:'tool-result', callId:'ask',output:'March'}, {kind:'message', output:'March report'}], 'deliveryVersion'],
  ['answered question without a final report', [{kind:'tool', name:'ask_question', callId:'ask'}, {kind:'tool-result', callId:'ask',output:'March'}], 'noOutput'],
  ['read-only report', [{kind:'message',output:'No files were changed. The result is 42.'}], 'deliveryVersion'],
  ['report beginning with a request', [{kind:'message',output:'请提供订单号。\n这是模板的第二行。'}], 'deliveryVersion'],
  ['delivered question', [{kind:'message',output:'Which month?\nWORK_DELIVERED'}], 'deliveryVersion'],
] satisfies [string, Omit<SubagentStep, 'at'>[], string][])('classifies %s on the first completed turn', (_label, steps, expected) => {
  const item:WorkItem={id:'work_first',title:'Report',stage:'in_progress',projectId:'',executor:'agv',
    description:'',priority:'none',dueDate:'',labels:[],parentId:'',createdAt:1,updatedAt:1,notes:[],artifacts:[],runIds:['worker']};
  const result:WorkResult={id:'worker:1',taskId:'worker',executor:'agv',at:2,status:'done',title:item.title,sceneId:'room',
    ...workTurnOutput({status:'done'}, steps.map((step, at) => ({ ...step, at })))};
  const data:WorkData={items:[item],results:[result],pending:[],since:1};
  recordWorkExecution(item, result);
  recordWorkExecution(item, result);
  applyWorkOutcome(data, result, item);
  expect(item.executions).toHaveLength(1);
  expect(result).toMatchObject({[expected]: expected === 'deliveryVersion' ? 1 : true});
  if (expected === 'deliveryVersion') {
    expect(item.stage).toBe('review');
    expect(data.blockers).toBeUndefined();
  } else {
    expect(result.deliveryVersion).toBeUndefined();
    expect(workReviewExecution(item)).toBeUndefined();
    expect(workReadTask(item,new Map(),data.blockers?.[0])).toMatchObject({
      stage:'blocked', delivery:{status:'none'},
      latest_run:{[expected==='noOutput'?'no_output':'needs_input']:true},
    });
    expect(data.blockers?.[0].reason).toBeTruthy();
  }
});

it.each(['Draft\nWORK_DELIVERED', ''])('keeps an unresolved Work question in control of a first turn with reply %j', summary => {
  const item: WorkItem = {
    id: 'work_open', title: 'Guide', projectId: '', executor: 'codex', stage: 'in_progress',
    priority: 'none', description: '', labels: [], dueDate: '', parentId: '', createdAt: 1, updatedAt: 1,
    runIds: ['worker'], artifacts: [], notes: [],
    questions: [{ id: 'details', prompt: 'Which month?', options: [], status: 'open',
      resume: { taskId: 'worker', sceneId: 'room' } }],
  };
  const result: WorkResult = { id: 'v1', taskId: 'worker', executor: 'codex', at: 2,
    status: 'done', sceneId: 'room', title: item.title, summary };
  const data: WorkData = { items: [item], results: [result], since: 1, pending: [] };
  recordWorkExecution(item, result);
  applyWorkOutcome(data, result, item);
  expect(result.needsInput).toBe(true);
  expect(result.noOutput).toBeUndefined();
  expect(workReviewExecution(item)).toBeUndefined();
  expect(workReadTask(item, new Map())).toMatchObject({
    stage: 'blocked', attention: { kind: 'answer_question', id: 'details' },
  });
  expect(data.blockers).toBeUndefined();
});

it('treats a declined Codex edit followed by a bare denial as no output even with a delivery marker', () => {
  const [turn] = codexDetail({
    id: 'native', name: null, preview: '', cwd: '/a', createdAt: 1, updatedAt: 2, status: { type: 'idle' },
    turns: [{ id: 'first', status: 'completed', startedAt: 1, completedAt: 2, items: [
      { id: 'edit', type: 'fileChange', status: 'declined' },
      { id: 'result', type: 'agentMessage', phase: 'final_answer', text: '拒绝访问，无法完成。\nWORK_DELIVERED' },
    ] }],
  }).turns!;
  expect(turn.task.status).toBe('done');
  expect(workTurnOutput(turn.task, turn.steps)).toEqual({ noOutput: true, summary: '拒绝访问，无法完成。' });
});

it('links criterion evidence to the reviewed plan and goal without applying acceptance to another goal', () => {
  const goal = { id: 'goal_a', title: '审查', version: 1, status: 'active' as const, outcome: '', history: [],
    createdAt: 1, updatedAt: 1, acceptanceCriteria: ['三份原文', '原文可访问'] };
  const item: WorkItem = {
    id: 'work_1', title: '清单', projectId: 'project', executor: 'internal', stage: 'done', priority: 'none',
    description: '', labels: [], dueDate: '', parentId: '', createdAt: 1, updatedAt: 1, runIds: ['sub_input'], artifacts: [], notes: [],
    planHistory: [{ version: 1, at: 1, title: '清单', description: '', source: 'user', acceptanceCriteria: ['三份原文'] }],
    acceptedResultId: 'v1', acceptedPlanVersion: 1,
    executions: [{ resultId: 'v1', taskId: 'sub_input', at: 2, status: 'done', executor: 'internal', deliveryVersion: 1,
      goalRevision: { goalId: goal.id, version: 1 }, reviews: [{index: 0, verdict: 'pass', evidence: '三条引用'}] }],
  };
  expect(workGoalEvidence(goal,[item],[item])).toMatchObject([[{resultId:'v1',status:'confirmed'}],[]]);
  expect(workGoalEvidence({...goal, version:2},[item],[item])[0][0].status).toBe('stale');
  expect(workGoalEvidence({...goal, id:'goal_b'},[item],[item])[0][0].status).toBe('pending');
  item.stage='review';
  expect(workGoalEvidence(goal,[item],[item])[0][0].status).toBe('pending');
});
