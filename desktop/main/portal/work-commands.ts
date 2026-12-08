import { workSessionId } from '../../shared/work-location';
import { workSceneInstructions } from '../../shared/work-split';

// Being and the renderer share resource handlers. Only these named operations are callable.
type WorkCommand = { method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; path: string; args?: string; confirm?: string; requiresScene?: true;
  view?: 'summary' | 'detail' | 'log'; query?: string[] };
const sceneField = 'scene_id（Portal 未传时必填）';
export const workCommands: Record<string, WorkCommand> = {
  attention: { method: 'GET', path: '/api/work/attention' },
  progress: { method: 'GET', path: '/api/work/progress' },
  items: { method: 'GET', path: '/api/work/items' },
  item: { method: 'GET', path: '/api/work/items/:item_id' },
  'read-item': { method: 'GET', path: '/api/work/items/:item_id', view: 'summary', query: ['section', 'cursor'], args: 'item_id, section? (requirements), cursor?' },
  'read-items': { method: 'GET', path: '/api/work/items', view: 'summary', query: ['scope', 'cursor'], args: 'scope? (all), cursor?' },
  'read-attention': { method: 'GET', path: '/api/work/attention', view: 'summary', query: ['scope', 'cursor'], args: 'scope? (all scenes), cursor?' },
  'read-runs': { method: 'GET', path: '/api/work/items/:item_id/runs', view: 'summary', query: ['cursor'], args: 'item_id, cursor?' },
  'read-run-log': { method: 'GET', path: '/api/subagent/tasks/:task_id', view: 'log', query: ['turn_id', 'cursor'], args: 'task_id (run_id), turn_id?, cursor?' },
  'read-deliveries': { method: 'GET', path: '/api/work/results', view: 'summary', query: ['item_id', 'cursor'], args: 'item_id?, cursor?' },
  'read-item-deliveries': { method: 'GET', path: '/api/work/items/:item_id/results', view: 'summary', query: ['cursor'], args: 'item_id, cursor?' },
  'read-delivery': { method: 'GET', path: '/api/work/results/:result_id', view: 'detail', query: ['cursor'], args: 'result_id, cursor?' },
  create: { method: 'POST', path: '/api/work/items', args: 'title, description?, projectId?, executor?, modelSelection?, stage?, priority?, labels?, dueDate?, parentId?, goal?, specification?, acceptanceCriteria?, isolated?, splitRef?, quote?, sourceRef?' },
  update: { method: 'PATCH', path: '/api/work/items/:item_id', args: 'changed WorkItemFields, expectedVersion?' },
  delete: { method: 'DELETE', path: '/api/work/items/:item_id', confirm: '删除任务' },
  move: { method: 'POST', path: '/api/work/items/batch', args: 'ids, stage' },
  order: { method: 'POST', path: '/api/work/items/order', args: 'id, before (empty for last), stage' },
  assign: { method: 'PATCH', path: '/api/work/items/:item_id/assignee', args: 'assignee: {townId,display?} | null' },
  note: { method: 'POST', path: '/api/work/items/:item_id/notes', args: 'value' },
  artifact: { method: 'POST', path: '/api/work/items/:item_id/artifacts', args: 'value, result_id?' },
  automate: { method: 'POST', path: '/api/work/items/:item_id/automation', requiresScene: true, args: `${sceneField}, wakeup? or handoff? (null to clear)` },
  run: { method: 'POST', path: '/api/work/items/:item_id/runs', requiresScene: true, args: `${sceneField}, executor?, fallback_executor?, instruction?, request_id?, dispatch_id?` },
  dispatch: { method: 'POST', path: '/api/work/items/:item_id/dispatch', requiresScene: true, args: `${sceneField}, before (empty for last)` },
  decline: { method: 'PATCH', path: '/api/work/items/:item_id/dispatch', requiresScene: true, args: `${sceneField}, dispatch_id, error` },
  ask: { method: 'POST', path: '/api/work/items/:item_id/questions', args: 'prompt, options?' },
  answer: { method: 'POST', path: '/api/work/items/:item_id/questions', args: 'id, action: answer | defer | reopen, answer?' },
  accept: { method: 'POST', path: '/api/work/items/:item_id/acceptance', args: 'resultId, expectedVersion' },
  'file-diff': { method: 'POST', path: '/api/work/items/:item_id/file-diff', args: 'source, resultId, from (result ID or null)' },
  'file-copy': { method: 'POST', path: '/api/work/items/:item_id/file-copy', args: 'source, resultId' },
  'result-page': { method: 'GET', path: '/api/work/results', args: 'before? (next cursor)' },
  'mark-read': { method: 'POST', path: '/api/work/results/read', args: 'id (result ID)' },
  blockers: { method: 'GET', path: '/api/work/blockers' },
  'resolve-blocker': { method: 'POST', path: '/api/work/blockers', args: 'id, action: retry | abandon | ignore, note?', confirm: '处理阻塞决定' },
  'create-goal': { method: 'POST', path: '/api/work/goals', args: 'title, outcome, acceptanceCriteria, status, splitRef?, sourceRef?' },
  'update-goal': { method: 'PATCH', path: '/api/work/goals/:goal_id', args: 'changed goal fields (title, outcome, acceptanceCriteria or status), expectedVersion?' },
  'link-project': { method: 'PATCH', path: '/api/subagent/projects/:project_id', args: 'goal_id (empty to unlink), expectedGoalId?' },
  'project-rules': { method: 'PATCH', path: '/api/subagent/projects/:project_id', args: 'executor, instruction?, handoff?, portalCallback?' },
  imports: { method: 'GET', path: '/api/work/imports', confirm: '查看本机可导入的项目和会话' },
  'change-imports': { method: 'PATCH', path: '/api/work/imports', args: 'add? and/or remove?: {projectIds,taskIds}', confirm: '更改同步到事项的项目和会话' },
  'set-imports': { method: 'POST', path: '/api/work/imports', args: 'projectIds, taskIds (complete selection)', confirm: '更改同步到事项的项目和会话' },
  'session-visibility': { method: 'PATCH', path: '/api/work/sessions/:task_id', args: 'projectVisible' },
  connections: { method: 'GET', path: '/api/work/agents' },
  'connect-agent': { method: 'POST', path: '/api/work/agents/:agent_id/connect', confirm: '配置本机执行器连接' },
  'set-agent': { method: 'PATCH', path: '/api/work/agents/:agent_id', args: 'enabled', confirm: '更改本机执行器开关' },
  start: { method: 'POST', path: '/api/subagent/tasks', requiresScene: true, args: `${sceneField}, workdir, brief, executor?, modelSelection?, attachments? (internal)` },
  send: { method: 'POST', path: '/api/subagent/tasks/:task_id/messages', args: 'message, attachments? (internal)' },
  steer: { method: 'POST', path: '/api/subagent/tasks/:task_id/steer', args: 'message' },
  retry: { method: 'POST', path: '/api/subagent/tasks/:task_id/retry' },
  cancel: { method: 'POST', path: '/api/subagent/tasks/:task_id/cancel' },
};

const workCliGroups = {
  goal: { list: 'goals', get: 'goal <goal_id>', create: 'create-goal --input', update: 'update-goal --input' },
  project: { list: 'projects', get: 'project <project_id>', add: 'add-project --input?', 'attach-directory': 'attach-directory --input', link: 'link-project --input' },
  task: { list: 'read-items --input?', get: 'read-item <item_id>', attention: 'read-attention --input?', create: 'create --input', update: 'update --input',
    automate: 'automate --input', delete: 'delete --input' },
  run: { executors: 'agents', start: 'run --input', 'start-session': 'start --input', status: 'status <item_id>', list: 'read-runs <item_id>', history: 'read-run-log <task_id>', page: 'context --input',
    send: 'send --input', steer: 'steer --input', retry: 'retry --input', cancel: 'cancel --input' },
  delivery: { list: 'read-deliveries --input?', 'for-task': 'read-item-deliveries <item_id>', get: 'read-delivery <result_id>', accept: 'accept --input' },
} as const satisfies Record<string, Record<string, string>>;

/** Normalize one Portal CLI invocation before approval and dispatch. */
export function workCliCommand(input: string): { command: string } | { help: string } {
  const args = input.trim();
  const usage = 'heart-portal work <group> <action> [<id> | --input {JSON}]';
  if (!args || args === '--help') return { help: JSON.stringify({ usage, groups: Object.keys(workCliGroups),
    example: 'heart-portal work task create --input {"title":"写交付说明","projectId":"…"}',
    next: 'heart-portal work <group> --help' }) };
  const [, group = '', action = '', argument = ''] = /^([a-z]+)(?:\s+([a-z]+(?:-[a-z]+)*|--help))?(?:\s+([\s\S]*))?$/.exec(args) || [];
  if (!Object.hasOwn(workCliGroups, group)) throw new Error(`未知事项命令组。使用 ${usage}。`);
  const actions: Record<string, string> = workCliGroups[group as keyof typeof workCliGroups];
  const groupHelp = (!action || action === '--help') && !argument;
  if (!groupHelp && !Object.hasOwn(actions, action)) throw new Error(`未知事项操作。使用 heart-portal work ${group} --help。`);
  if (groupHelp || argument === '--help') return { help: JSON.stringify({ usage, group,
    actions: (groupHelp ? Object.entries(actions) : [[action, actions[action]]]).map(([name, spec]) => {
      const [command, option] = spec.split(' ');
      const work = workCommands[command];
      const suffix = option === '--input' ? ' --input {JSON}' : option === '--input?' ? ' [--input {JSON}]'
        : option ? ` ${option}${work?.view ? ' | --input {JSON}' : ''}` : '';
      return { operation: `${group}.${name}`, command: `heart-portal work ${group} ${name}${suffix}`,
        fields: work?.args || (command === 'add-project' ? 'name?, directory? (绝对路径), create_directory?, goal_id?'
          : command === 'attach-directory' ? 'project_id, directory (绝对路径), create_directory?' : undefined), requiredId: work?.path.match(/:[a-z_]+/)?.[0].slice(1),
        scene: work?.requiresScene ? workSceneInstructions : undefined,
        example: command === 'run' ? 'heart-portal work run start --input {"item_id":"<事项 ID>","scene_id":"<当前场景 ID>","executor":"codex"}' : undefined,
        fallback: command === 'run' ? 'fallback_executor 可指定一个备用执行器。主执行器不可用或明确因额度、连接失败时，Work 为原任务切换一次。执行是否已启动不明确时等待原回执。' : undefined,
        approval: work?.confirm };
    }) }) };
  const [command, option] = actions[action].split(' ');
  if (option === '--input' || option === '--input?') {
    if (!argument && option === '--input?') return { command };
    const body = /^--input(?:\s+|=)([\s\S]+)$/.exec(argument)?.[1];
    if (!body) throw new Error(`请通过 --input 提供 JSON 对象。使用 heart-portal work ${group} ${action} --help 查看参数。`);
    return { command: command + ' ' + body };
  }
  if (option) {
    if (workCommands[command]?.view) {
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
