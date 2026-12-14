import { workSessionId } from '../../shared/work/location';
import { workSceneInstructions } from '../../shared/work/split';

// Being and the renderer share resource handlers. Only these named operations are callable.
type WorkCommand = { method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; path: string; args?: string; confirm?: string; requiresScene?: true;
  view?: 'summary' | 'detail' | 'log'; query?: string[] };
const sceneField = 'scene_id（Portal 未传时必填）';
export const workCommands: Record<string, WorkCommand> = {
  attention: { method: 'GET', path: '/api/work/attention' },
  progress: { method: 'GET', path: '/api/work/progress' },
  items: { method: 'GET', path: '/api/work/items' },
  item: { method: 'GET', path: '/api/work/items/:item_id' },
  'read-item': { method: 'GET', path: '/api/work/items/:item_id', view: 'summary', query: ['section', 'cursor'], args: 'item_id, section? (requirements | children | subtasks), cursor?' },
  'read-items': { method: 'GET', path: '/api/work/items', view: 'summary', query: ['scope', 'cursor'], args: 'scope? (all), cursor?' },
  'read-attention': { method: 'GET', path: '/api/work/attention', view: 'summary', query: ['scope', 'cursor'], args: 'scope? (all scenes), cursor?' },
  'read-runs': { method: 'GET', path: '/api/work/items/:item_id/runs', view: 'summary', query: ['cursor'], args: 'item_id, cursor?' },
  'read-run-log': { method: 'GET', path: '/api/subagent/tasks/:task_id', view: 'log', query: ['turn_id', 'cursor'], args: 'task_id (run_id), turn_id?, cursor?' },
  'read-deliveries': { method: 'GET', path: '/api/work/results', view: 'summary', query: ['item_id', 'cursor'], args: 'item_id?, cursor?' },
  'read-item-deliveries': { method: 'GET', path: '/api/work/items/:item_id/results', view: 'summary', query: ['cursor'], args: 'item_id, cursor?' },
  'read-delivery': { method: 'GET', path: '/api/work/results/:result_id', view: 'detail', query: ['cursor'], args: 'result_id, cursor?' },
  create: { method: 'POST', path: '/api/work/items', args: 'title, request_id?, description?, projectId?, goalIds?, executor?, modelSelection?, stage?, priority?, labels?, dueDate?, parentId?, goal? (string, <=2000 bytes), specification? (string, <=5000 bytes), acceptanceCriteria? (string[], <=20 items, <=400 bytes each), isolated? (Git worktree only, requires project directory), splitRef?, quote?, sourceRef?' },
  update: { method: 'PATCH', path: '/api/work/items/:item_id', args: 'changed WorkItemFields; projectId?, expectedProjectId? (empty for unassigned); goal? (string, <=2000 bytes), specification? (string, <=5000 bytes), acceptanceCriteria? (string[], <=20 items, <=400 bytes each), expectedVersion?' },
  'link-goal': { method: 'PATCH', path: '/api/work/items/:item_id/goals', args: 'goalId, add (true 关联 / false 解除)' },
  delete: { method: 'DELETE', path: '/api/work/items/:item_id', confirm: '删除任务' },
  move: { method: 'POST', path: '/api/work/items/batch', args: 'ids, stage' },
  order: { method: 'POST', path: '/api/work/items/order', args: 'id, before (empty for last), stage' },
  assign: { method: 'PATCH', path: '/api/work/items/:item_id/assignee', args: 'assignee: {townId,display?} | null' },
  note: { method: 'POST', path: '/api/work/items/:item_id/notes', args: 'value' },
  artifact: { method: 'POST', path: '/api/work/items/:item_id/artifacts', args: 'value, result_id?' },
  automate: { method: 'POST', path: '/api/work/items/:item_id/automation', requiresScene: true, args: `${sceneField}, dependsOn? (task IDs), wakeup? or handoff? (null to clear)` },
  run: { method: 'POST', path: '/api/work/items/:item_id/runs', requiresScene: true, args: `${sceneField}, executor?, fallback_executor?, instruction?, request_id?, dispatch_id?` },
  'run-parallel': { method: 'POST', path: '/api/work/items/:item_id/run-groups', requiresScene: true,
    args: `${sceneField}, request_id, runs: [{item_id, executor?, fallback_executor?, instruction?}] (2–12 direct children)` },
  'resume-run-group': { method: 'POST', path: '/api/work/items/:item_id/run-groups/:request_id', requiresScene: true, args: `item_id, request_id, ${sceneField}` },
  'read-run-group': { method: 'GET', path: '/api/work/items/:item_id/run-groups/:request_id', view: 'summary', query: ['wait_ms'],
    args: 'item_id (parent), request_id, wait_ms? (string, 0–5000)' },
  dispatch: { method: 'POST', path: '/api/work/items/:item_id/dispatch', requiresScene: true, args: `${sceneField}, before (empty for last)` },
  decline: { method: 'PATCH', path: '/api/work/items/:item_id/dispatch', requiresScene: true, args: `${sceneField}, dispatch_id, error` },
  ask: { method: 'POST', path: '/api/work/items/:item_id/questions', args: 'prompt, options?, blocking? (true when an existing run needs the answer to continue)' },
  answer: { method: 'POST', path: '/api/work/items/:item_id/questions', args: 'id (问题 ID，填在 input 内), action: answer | defer | reopen, answer (action 为 answer 时必填)' },
  'review-criterion': { method: 'POST', path: '/api/work/items/:item_id/criteria', args: 'item_id, resultId, planVersion, index (从 0 开始), verdict (pass | fail | unverified), evidence (1–2000 字)' },
  accept: { method: 'POST', path: '/api/work/items/:item_id/acceptance', args: 'resultId, expectedVersion, deliveryPlanVersion?' },
  'file-diff': { method: 'POST', path: '/api/work/items/:item_id/file-diff', args: 'source, resultId, from (result ID or null)' },
  'file-copy': { method: 'POST', path: '/api/work/items/:item_id/file-copy', args: 'source, resultId' },
  'result-page': { method: 'GET', path: '/api/work/results', args: 'before? (next cursor)' },
  'mark-read': { method: 'POST', path: '/api/work/results/read', args: 'id (result ID)' },
  blockers: { method: 'GET', path: '/api/work/blockers' },
  'resolve-blocker': { method: 'POST', path: '/api/work/blockers', args: 'id, action: retry | abandon | ignore, note?', confirm: '处理阻塞决定' },
  'create-goal': { method: 'POST', path: '/api/work/goals', args: 'title, outcome?, acceptanceCriteria?, status?, request_id?, splitRef?, sourceRef?' },
  'update-goal': { method: 'PATCH', path: '/api/work/goals/:goal_id', args: 'changed goal fields (title, outcome, acceptanceCriteria or status), expectedVersion?' },
  'delete-goal': { method: 'DELETE', path: '/api/work/goals/:goal_id', confirm: '删除目标', query: ['deleteProjects'], args: 'deleteProjects? (boolean, default false)' },
  'link-project': { method: 'PATCH', path: '/api/subagent/projects/:project_id', args: 'goal_id (empty to unlink), expectedGoalId?' },
  'rename-project': { method: 'PATCH', path: '/api/subagent/projects/:project_id', args: 'name' },
  'project-rules': { method: 'PATCH', path: '/api/subagent/projects/:project_id', args: 'executor?, instruction?, handoff? (null to clear), portalCallback?' },
  'delete-project': { method: 'DELETE', path: '/api/subagent/projects/:project_id', confirm: '删除项目', query: ['deleteTasks'], args: 'deleteTasks? (boolean, default false)' },
  imports: { method: 'GET', path: '/api/work/imports', confirm: '查看本机可导入的项目和会话' },
  'change-imports': { method: 'PATCH', path: '/api/work/imports', args: 'add? and/or remove?: {projectIds,taskIds}', confirm: '更改同步到事项的项目和会话' },
  'set-imports': { method: 'POST', path: '/api/work/imports', args: 'projectIds, taskIds (complete selection)', confirm: '更改同步到事项的项目和会话' },
  'session-visibility': { method: 'PATCH', path: '/api/work/sessions/:task_id', args: 'projectVisible' },
  connections: { method: 'GET', path: '/api/work/agents' },
  'connect-agent': { method: 'POST', path: '/api/work/agents/:agent_id/connect', confirm: '配置本机执行器连接' },
  'set-agent': { method: 'PATCH', path: '/api/work/agents/:agent_id', args: 'enabled', confirm: '更改本机执行器开关' },
  start: { method: 'POST', path: '/api/subagent/tasks', requiresScene: true, args: `${sceneField}, workdir?, brief, executor?, modelSelection?, attachments? (internal)` },
  send: { method: 'POST', path: '/api/subagent/tasks/:task_id/messages', args: 'message, attachments? (internal), question_id? (resume the original run using the saved answer)' },
  steer: { method: 'POST', path: '/api/subagent/tasks/:task_id/steer', args: 'message' },
  retry: { method: 'POST', path: '/api/subagent/tasks/:task_id/retry' },
  cancel: { method: 'POST', path: '/api/subagent/tasks/:task_id/cancel' },
};

type WorkAction = readonly [command: string, description: string, example?: { id: string } | { input: Record<string, unknown> }];

const workCliGroups = {
  goal: { description: '管理预期成果、整体进度和验收条件。', actions: {
    plan: ['plan', '读取自定义目标的编排说明、可编辑方案格式、任务拆分和依赖示例。'],
    list: ['goals', '列出当前 Being 的目标和进度，适合按标题定位。'],
    get: ['goal <goal_id>', '读取指定目标的预期成果、验收条件、项目和去重后的关联任务。'],
    create: ['create-goal --input', '创建目标。只需标题，默认进行中。', { input: { title: '整理交付资料' } }],
    update: ['update-goal --input', '按 Goal ID 修改指定字段。结项用 status:"done"，重开用 status:"active"。可传 expectedVersion 避免覆盖其他更新。'],
    delete: ['delete-goal --input', '经客户端确认后删除目标，默认保留项目和任务。用户明确要求一并删除时才传 deleteProjects:true。', { input: { goal_id: 'goal_…' } }],
  } },
  project: { description: '查询可用项目，登记工作目录或关联目标。', actions: {
    list: ['projects', '列出当前 Being 的项目和已登记目录。需要访问特定目录时可在这里查询。'],
    get: ['project <project_id>', '读取指定项目、目录、关联目标、任务及项目执行规则。项目 progress 按一级任务自身状态统计，items 含所有层级。'],
    add: ['add-project --input?', '登记已有目录、创建并登记目录，或建立无目录项目。不传目录也不传名称时会弹出目录选择窗口。自动化时传绝对路径；创建目录时传 create_directory:true，父目录须已存在。仅传名称可建立无目录项目。',
      { input: { name: '项目名称', directory: '<绝对路径>', create_directory: true } }],
    'attach-directory': ['attach-directory --input', '为已有的无目录项目绑定绝对路径。create_directory:true 可新建目录，客户端按当前电脑操作权限决定是否需要确认。'],
    link: ['link-project --input', '把已有项目关联到目标。goal_id 为空字符串时解除关联，可用 expectedGoalId 核对原关系。'],
    rename: ['rename-project --input', '按 Project ID 修改显示名称，保留目录与关联。', { input: { project_id: 'proj_…', name: '新名称' } }],
    rules: ['project-rules --input', '按 Project ID 修改指定执行或审核规则。清空指令用空字符串，清除审核规则用 handoff:null。已启用回执时同时传 portalCallback:false。'],
    delete: ['delete-project --input', '经客户端确认后删除项目，默认保留任务、会话和文件。用户明确要求一并删除任务时才传 deleteTasks:true。', { input: { project_id: 'proj_…' } }],
  } },
  task: { description: '从任务摘要或待处理列表开始，管理待办、要求和决策。', actions: {
    list: ['read-items --input?', '分页列出当前对话需处理的任务摘要。显式传 scope:"all" 可查看当前 Being 的全部任务。'],
    get: ['read-item <item_id>', '已知任务 ID 时先读摘要，包括状态、直接关联目标、项目、执行器、最近执行及交付。用 section:"requirements" 读验收要求，用 section:"children" 分页读取直属子任务简介，用 section:"subtasks" 获取完整摘要。', { id: 'work_…' }],
    detail: ['item <item_id>', '读取原任务记录的可编辑属性、父级、自动化和运行 ID。大记录可沿用 run.page 续读。', { id: 'work_…' }],
    attention: ['read-attention --input?', '分页列出需要回答、解阻或审核的任务。默认当前对话，scope:"all" 可跨对话查看。'],
    create: ['create --input', '登记一项任务，默认待办。title 写要做的事，goal 写交付物，acceptanceCriteria 写可核对的标准。description 和 specification 只补充独有要求。独立任务省略 projectId 和 isolated，客户端会分配目录。仅在已绑定 Git 目录的项目中需要独立工作树时传 isolated:true。可用 goalIds 直接关联目标。创建子任务时传 parentId，父任务属于项目时填相同的 projectId。实际开工用 run.start。', { input: { title: '写交付说明', goal: '一份 README.md', acceptanceCriteria: ['README.md 包含交付内容和验证方法。'] } }],
    update: ['update --input', '按 Task ID 修改指定字段。parentId 为空字符串时解除父级。普通任务可用 stage:"done" 完成，stage:"todo" 重开。交付验收用 delivery.accept。可带 expectedVersion。将未分配任务归入项目时，先用 project.list 取得项目 ID，传 projectId 和 expectedProjectId:""。子任务随父任务一起归入。', { input: { item_id: 'work_…', projectId: 'proj_…', expectedProjectId: '' } }],
    'link-goal': ['link-goal --input', '修改一条任务与目标的直接关联。goalId 是目标 ID，add 为 true 时关联，为 false 时解除。用于组织支持目标的工作。', { input: { item_id: 'work_…', goalId: 'goal_…', add: true } }],
    note: ['note --input', '给已有任务添加备注。逐项验收结论和证据用 delivery.review-criterion 写入对应交付。'],
    artifact: ['artifact --input', '给任务登记已实际生成的产物路径，可传 result_id 关联交付回执。'],
    ask: ['ask --input', '记录需要用户决定的问题，可提供选项。已有执行必须等答复时传 blocking:true，答复后会在原对话收到回执。'],
    answer: ['answer --input', '按用户已给的决定记录答复，或暂缓、重开该问题。'],
    automate: ['automate --input', '传 dependsOn 保存全部同项目前置任务 ID，[] 清空。需自动启动时同时传 wakeup:{kind:"dependencies",executor,instruction}，传 wakeup:null 关闭自动启动。执行器复核后留给人验收时，handoff 传 executor、instruction 和 requireHumanAcceptance:true。'],
    delete: ['delete --input', '删除指定任务，按当前客户端权限处理。'],
  } },
  run: { description: '查看可用执行器，在任务上派发、续跑及读取运行日志。', actions: {
    executors: ['agents', '读取可用执行器、连接状态、执行权限和能力。派发前用它选择可用主执行器和备用执行器。'],
    start: ['run --input', '派发已有任务。任务已有要求会自动传入；补充 instruction 只写要做什么、交付什么、怎么验收。独立任务和无目录项目使用系统分配的工作目录。返回启动回执；超时或仅返回 starting 时用 run.status 核对。用相同 request_id 重试同一次派发。',
      { input: { item_id: 'work_…', scene_id: '<当前场景 ID>', executor: 'codex', fallback_executor: 'internal', request_id: 'first-run' } }],
    parallel: ['run-parallel --input', '在父事项下并行派发已有的独立子任务，每项 instruction 只补充该项的工作、交付和验收要求。用 run.group 核对各项状态和交付；同一 request_id 和原参数可安全重试。',
      { input: { item_id: 'work_parent', scene_id: '<当前场景 ID>', request_id: 'parallel-review', runs: [{ item_id: 'work_child_a', executor: 'codex' }, { item_id: 'work_child_b', executor: 'agv' }] } }],
    group: ['read-run-group --input', '读取一组并行派发的会话、交付和待处理问题。可用 wait_ms 短暂等待；只有各子任务完成才能汇总交付。',
      { input: { item_id: 'work_parent', request_id: 'parallel-review', wait_ms: '3000' } }],
    'resume-group': ['resume-run-group --input', '用原父事项和 request_id 继续尚未派发的子任务。'],
    'start-session': ['start --input', '直接开一个独立执行会话。省略 workdir 使用默认工作空间，传 workdir 可使用已授权的绝对路径。已有任务时用 run.start。'],
    status: ['status <item_id>', '核对同一任务的启动回执，区分启动中、已启动、失败和未确认。执行历史用 run.list。', { id: 'work_…' }],
    list: ['read-runs <item_id>', '分页查看该任务的运行和结果，包括执行器、状态、失败原因和对应的交付版本。'],
    history: ['read-run-log <task_id>', '按 run_id 分页读取指定运行的日志。外部会话有多轮时可传 run.list 返回的 turn_id。', { id: 'sub_…' }],
    page: ['context --input', '续读旧版上下文快照，把 next 指针里的 snapshot 和 offset 一起传入。结构化分页用原操作的 cursor。',
      { input: { snapshot: '<快照 ID>', offset: 24000 } }],
    send: ['send --input', '在已有执行会话中发起下一轮。收到阻塞问题答复后，使用回执中的 task_id 和 question_id，客户端会把已保存的答复带入原会话。'],
    steer: ['steer --input', '向仍在运行的执行会话补充指令。'],
    retry: ['retry --input', '沿用原任务要求和执行会话，重试已经失败的一轮。'],
    cancel: ['cancel --input', '停止仍在运行的执行会话。'],
  } },
  delivery: { description: '查询、核验及验收实际交付。', actions: {
    list: ['read-deliveries --input?', '分页读取交付摘要，默认当前对话。知道任务 ID 时优先用 delivery.for-task。'],
    'for-task': ['read-item-deliveries <item_id>', '列出指定任务的交付和版本，用于定位需要检查的交付 ID。'],
    get: ['read-delivery <result_id>', '分页读取单次交付的正文、版本和归档文件。', { id: '<交付 ID>' }],
    'review-criterion': ['review-criterion --input', '在待审核交付上保存或更新一条验收结论。用 delivery.for-task 返回的交付 id 和 plan_version 填 resultId、planVersion。用 task.detail 的 planHistory 找到该版本的 acceptanceCriteria，按从 0 开始的下标填写 index。verdict 取 pass（通过）、fail（退回）或 unverified（未核实），evidence 填具体核对依据。可在 task.detail 的 executions[].reviews 中读回。', { input: { item_id: 'work_…', resultId: '<交付 ID>', planVersion: 1, index: 0, verdict: 'pass', evidence: '已打开本版 README.md，核对了交付清单和验证步骤。' } }],
    accept: ['accept --input', '用户确认后验收指定交付。用 task.get 返回的当前 plan_version 填 expectedVersion，提交核对过的 resultId。若交付的 plan_version 与当前不同，复核新要求后另传 deliveryPlanVersion（交付的原要求版本，旧记录默认 1）。'],
  } },
} as const satisfies Record<string, { description: string; actions: Record<string, WorkAction> }>;

/** Normalize one Portal CLI invocation before approval and dispatch. */
export function workCliCommand(input: string): { command: string } | { help: string } {
  const args = input.trim();
  const usage = 'heart-portal work <group> <action> [<id> | --input {JSON}]';
  if (!args || args === '--help') return { help: JSON.stringify({ usage, groups: Object.keys(workCliGroups),
    descriptions: Object.fromEntries(Object.entries(workCliGroups).map(([group, { description }]) => [group, description])),
    tool: 'portal_work', toolHelp: { operation: 'task.get.help' },
    example: 'heart-portal work task create --input {"title":"写交付说明","projectId":"…"}',
    next: 'heart-portal work <group> --help' }) };
  const [, group = '', action = '', argument = ''] = /^([a-z]+)(?:\s+([a-z]+(?:-[a-z]+)*|--help))?(?:\s+([\s\S]*))?$/.exec(args) || [];
  if (!Object.hasOwn(workCliGroups, group)) throw new Error(`未知事项命令组。使用 ${usage}。`);
  const { description, actions }: { description: string; actions: Record<string, WorkAction> } = workCliGroups[group as keyof typeof workCliGroups];
  const groupHelp = (!action || action === '--help') && !argument;
  if (!groupHelp && !Object.hasOwn(actions, action)) throw new Error(`未知事项操作。使用 heart-portal work ${group} --help。`);
  if (groupHelp || argument === '--help') {
    const selected: [string, WorkAction][] = groupHelp ? Object.entries(actions) : [[action, actions[action]]];
    return { help: JSON.stringify({ usage, group, description,
      actions: selected.map(([name, [syntax, description, example]]) => {
        const [command, option] = syntax.split(' ');
        const work = workCommands[command];
        const operation = `${group}.${name}`;
        const suffix = option === '--input' ? ' --input {JSON}' : option === '--input?' ? ' [--input {JSON}]'
          : option ? ` ${option}${work?.path.includes(':') ? ' | --input {JSON}' : ''}` : '';
        return { operation, description, command: `heart-portal work ${group} ${name}${suffix}`,
          fields: work?.args || (command === 'add-project' ? 'name?, directory? (绝对路径), create_directory?, goal_id?'
            : command === 'attach-directory' ? 'project_id, directory (绝对路径), create_directory?'
              : command === 'context' ? 'snapshot, offset (从 next 原样复制)' : undefined),
          requiredId: work?.path.match(/:([a-z_]+)/)?.[1] || option?.match(/^<([a-z_]+)>$/)?.[1] || (command === 'attach-directory' ? 'project_id' : undefined),
          toolExample: example && { operation, ...example },
          pagination: work?.query?.includes('cursor') ? '续读时把 next_cursor 作为 cursor 放入 input 或 input_json，保留同一操作和其他参数。' : undefined,
          scene: work?.requiresScene ? workSceneInstructions : undefined,
          example: command === 'run' ? 'heart-portal work run start --input {"item_id":"<事项 ID>","scene_id":"<当前场景 ID>","executor":"codex"}' : undefined,
          fallback: command === 'run' ? 'fallback_executor 可指定一个备用执行器。主执行器不可用或明确因额度、连接失败时，Work 为原任务切换一次。执行是否已启动不明确时等待原回执。' : undefined,
          approval: work?.confirm };
      }) }) };
  }
  const [command, option] = actions[action][0].split(' ');
  if (option === '--input' || option === '--input?') {
    if (!argument && option === '--input?') return { command };
    const body = /^--input(?:\s+|=)([\s\S]+)$/.exec(argument)?.[1];
    if (!body) throw new Error(`请通过 --input 提供 JSON 对象。使用 heart-portal work ${group} ${action} --help 查看参数。`);
    return { command: command + ' ' + body };
  }
  if (option) {
    if (workCommands[command]?.path.includes(':')) {
      const body = /^--input(?:\s+|=)([\s\S]+)$/.exec(argument)?.[1];
      if (body) return { command: command + ' ' + body };
      if (!/^\S+$/.test(argument) || (option === '<task_id>' && !workSessionId.test(argument))) throw new Error(`请提供 ${option}。`);
      return { command: command + ' ' + JSON.stringify({ [option.slice(1, -1)]: argument }) };
    }
    if (!/^\S+$/.test(argument)) throw new Error(`请提供 ${option}。`);
    return { command: command + ' ' + argument };
  }
  if (argument) throw new Error(`事项操作 ${group} ${action} 无需额外参数。`);
  return { command };
}
