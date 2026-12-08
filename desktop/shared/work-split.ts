import type { WorkDeliveryFile, WorkGoal, WorkItem, WorkResult, WorkStage } from './work';

// The confirmation is editable in the composer. Archive the submitted text so
// Work reflects the user's final wording, including custom answers and omissions.
export interface WorkSplitRecord {
  id: string;
  sceneId: string;
  scope?: string;
  title: string;
  body: string;
  at: number;
  targetIds: string[];
}

export interface WorkSplitTarget {
  id: string;
  title: string;
  stage: WorkStage;
  createdAt: number;
  executor?: string;
  history?: WorkItem['stageHistory'];
}
export interface WorkSplitView extends Pick<WorkSplitRecord, 'id' | 'title' | 'body' | 'at' | 'scope'> {
  targets: WorkSplitTarget[];
}

export interface WorkTaskOverview extends WorkSplitTarget {
  goalId?: string;
  sourceSceneId?: string;
  chatSource?: WorkItem['chatSource'];
  project?: string;
  parent?: string;
  execution?: { branch?: string; runId?: string; reviewer?: string; reviewing: boolean };
  description?: string;
  criteria?: string[];
  unresolvedChecks?: number;
  decision?: string;
  questions?: WorkItem['questions'];
  waitingFor?: string;
  deliveries?: { id: string; at: number }[];
  result?: Pick<WorkResult, 'id' | 'at' | 'status' | 'summary'> & { files: Pick<WorkDeliveryFile, 'name' | 'path'>[] };
}

export interface WorkSceneProgress {
  records: WorkSplitView[];
  targets: WorkTaskOverview[];
}

export function workSplitTarget(row: WorkItem | WorkGoal): WorkSplitTarget {
  return 'stage' in row
    ? { id: row.id, title: row.title, createdAt: row.createdAt, stage: row.stage, executor: row.executor || row.wakeup?.executor, history: row.stageHistory }
    : { id: row.id, title: row.title, createdAt: row.createdAt, stage: row.status === 'done' ? 'done' : 'in_progress' };
}

export function workSplitViews(records: WorkSplitRecord[] | undefined, items: WorkItem[], goals: WorkGoal[] = []): WorkSplitView[] {
  if (!records?.length) return [];
  const targets = new Map([...items, ...goals].map(row => [row.id, workSplitTarget(row)]));
  return records.map(({ id, title, body, at, scope, targetIds }) => ({
    id, title, body, at, scope, targets: targetIds.flatMap(key => targets.get(key) || []),
  }));
}

export interface SubmittedWorkSplit { title: string; body: string; scope?: string }

export function submittedWorkSplits(message: string): SubmittedWorkSplit[] {
  if (!message.includes('/work 我已确认')) return [];
  const userText = message.split(/\n\n\[客户端/)[0];
  const headers = [...userText.matchAll(/^\/work 我已确认([^\n]*)\n/gm)];
  return headers.flatMap((header, i) => {
    const body = userText.slice(header.index + header[0].length, headers[i + 1]?.index).trim();
    if ((!body.includes('【纳入的步骤】') && !body.includes('【任务交付】')) || !body.includes('【执行方式】')) return [];
    const title = header[1].match(/(?:的执行编排：|请按此创建：)(.+)$/)?.[1].trim();
    const scope = /beings:\/\/work\/((?:work|goal)_[0-9a-f-]{36})#plan\)/.exec(header[1])?.[1];
    return title ? [{ title, body, scope }] : [];
  });
}

export const workReviewerInstructions = '用户指定审核方式时，先在已创建的任务上用 @work automate 保存审核人，成功后再 @work run。Being 自动验收用 {"item_id":"任务 ID","scene_id":"<当前场景 ID>","handoff":{"executor":"being","instruction":"按本任务标准验收并登记结果"}}，由 Portal 回调触发；其他审核执行器填其 ID。指定人工审核时填 handoff:null。未指定时沿用项目设置，必选人工确认项交还用户。';

export const workSceneInstructions = '启动执行、派发和保存自动规则需要来源对话的 scene_id，以便将结果送回该对话。Portal 随工具调用提供场景时会优先使用；未提供时，在命令的 JSON 参数中填写当前客户端对话上下文里的 scene_id。';
export const workFallbackInstructions = '用户把执行器交给你选择或允许换用时，用 @work agents 查看执行器状态，为 @work run 选择一个可执行的 fallback_executor。主执行器不可用或明确因服务额度、连接、模型不可用失败时，客户端继续派发同一任务一次。原派发未确认时用 @work status 核对。用户要求只能用某个执行器时省略备用执行器。';

export const workPlanningInstructions = [
  '优先用 portal_work。传 {} 查看命令组，用 operation="task" 查看该组，用 operation="task.get.help" 查看指定操作的用途、参数和示例。已有 @work 示例可交给 portal_exec，每次传一条独立命令。',
  workSceneInstructions,
  workFallbackInstructions,
  '用户只需描述想得到的结果。由你担任编排者：识别单项任务或目标；有多项交付时拆成步骤，选择可用执行器并安排依赖，最后按交付物和验收标准核验。',
  '尊重用户明确指定的任务或目标。单次交付用 kind=task：summary 写清交付物，只问会改变交付的范围、格式或素材问题，信息已足够时 questions=[]。默认 steps=[]，确认后用 @work create 创建一项任务。用户明确要求自定义拆分时才为任务提供步骤。',
  '多个可独立跟进的交付共同达成一个结果时用 kind=goal：summary 写可验证的预期成果，criteria 给出整体验收标准，steps 拆成可派发的任务。每项写具体交付、执行器和真实前置依赖，独立任务 after=0 可并行。由 Being 根据上下文完成编排并向用户展示。确认后创建或复用目标，关联项目，按选中的节点创建或复用事项任务，使用返回的任务 ID 保存依赖，读回目标及各任务核对节点与关系。',
  '用户描述新目标或任务时，先根据已有对话拟定可编辑的计划，按需查询 @work agents，返回一个 work-plan 围栏 JSON 代码块供用户确认。',
  '目标结构示例 {"kind":"goal","title":"标题","summary":"预期交付","constraints":"用户已给出的执行约束，没有则留空","criteria":[{"title":"检查项","detail":"检查范围","method":"agent","evidence":"通过条件及证据","required":true}],"questions":[{"question":"影响交付的具体问题","detail":"说明该选择如何影响交付","options":["方案一","方案二"]}],"steps":[{"title":"任务名","instruction":"具体交付及验收要求","executor":"","after":0}]}。',
  'kind 取 task 或 goal；验收 method 取 agent 或 human。执行约束沿用用户给出的时间、费用或资源要求，硬性费用上限须核实执行器支持后再开工。最多三题，每题给具体可选答案；executor 为空表示由 Being 选择，也可填写 @work agents 返回的可用 ID，例如内置 Subagent（internal）、Codex（codex）、DeepSeek（deepseek）。after 为前置步骤序号（从 1 开始），0 表示独立开始。',
  '用户已确认方案、明确要求直接创建或开工时，用 @work 写入并返回实际对象的链接，不再重复出计划。',
  '目标通过项目归集任务。无需文件的目标可以用 @work add-project {"name":"项目名称","goal_id":"目标 ID"} 创建无目录项目。复用已有项目时用 @work link-project {"project_id":"项目 ID","goal_id":"目标 ID"}，再用 @work create 的 projectId 将任务放入该项目。@work goal <目标 ID> 可读回项目和全部任务。parentId 只用于任务之间的父子关系。',
  '目录明确时，把绝对路径传给 @work add-project；已有无目录项目用 @work attach-directory。需要创建目录时加 create_directory:true，父目录须已存在。优先使用当前已授权的工作区或项目目录。客户端需要授权时会展示具体路径。',
  '提交时以用户最终编辑的名称、预期结果、已选步骤和验收项为准。先核对已有目标和任务，再用 @work 创建或更新，将执行指令、依赖和验收条件写入事项。保留必选/可选、通过条件及验证方式；指定人工确认的项目交给用户验收。',
  '计划可含 reviewer 字段，human 为人工验收，being 为 Being 自动验收，其余为审核执行器 ID。中间步骤也可以分别委派。',
  '涉及文件交付时，在项目或任务工作树内保存并登记实际文件，让用户能从事项的版本记录中取回。健身等由用户跟进的任务可直接记录计划与完成条件，保持待办，无需文件、执行器或后台派发。若用户还需要项目外的文件副本，先保留项目内可归档的原件。',
  '任务执行中遇到需要用户决定的具体问题时，用 @work ask 提交 item_id、prompt 和可选 options。通过 @work item 读回同一问题的答复，用户明确答复后可用 @work answer 登记。',
  workReviewerInstructions,
  '依赖步骤用 @work automate 的 wakeup={kind:"task_done",itemId:"前置任务实际 ID",executor:"执行器 ID",instruction:"该步执行指令",enabled:false} 持久保存。',
  '多条独立分支汇合时，先创建汇合任务，把各前置任务的 parentId 指向它，为汇合任务设置 wakeup={kind:"children_done",executor:"执行器 ID",instruction:"汇总每个子任务的已验收交付",enabled:false}。要求开工时启用规则，等待全部子任务完成后再执行。',
  '同一 Git 仓库中并行修改文件的独立任务可在 @work create 指定 isolated:true，从当前提交创建各自分支。需要直接读取前一步尚未合并文件的步骤使用共享目录。只创建时保持 enabled:false。用户要求开工时，把相同规则改为 enabled:true，再通过 @work run 派发独立步骤。',
].join(' ');
