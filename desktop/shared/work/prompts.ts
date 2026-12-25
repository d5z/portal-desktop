// i18n-data: Work instructions and history delimiters must remain stable across UI language changes.
import type { WorkGoal, WorkItem, WorkPlanFields, WorkStage } from './domain';
import { workToolExamples } from './tool-examples';
import type { WorkProject } from './types';

const examples = workToolExamples('交付文档', '写说明', '交付手册', '补充摘要');
const example = (operation: keyof typeof examples) =>
  JSON.stringify({ operation, ...examples[operation] });
export const workCommandHint = [
  '用 portal_work 处理事项。替换示例值。scope 仅查列表。',
  example('task.list'),
  example('task.get'),
  '创建必填 input.title，勿带 scope。参数错查 goal.create.help、task.create.help 再改。',
  example('goal.create'),
  example('task.create'),
  'task.update 改要求填 goal。task_id 取 latest_run.id。',
  example('run.start'),
  example('run.send'),
  '授权才开工或续发。request_id 唯一，重试不变。超时查 task.create-status、run.status、run.request-status。',
].join('\n');
export const workPageHint = '用户和你正并排查看事项。';
export const workDispatchReply =
  '收到各项启动回执后立即结束本轮，回复派发状态和可点击的任务标题。派发轮只确认启动。queued 表示等待空位，会自动启动，无需重新派发。任务在后台执行。默认由 Portal 完成回调唤醒 SBS，由 Being 查回结果并在原对话汇总交付。notifyBeing 为 false 的任务不发送完成通知，勿承诺主动汇报。';

export const workPromptStages: Record<WorkStage, string> = {
  backlog: '待规划',
  todo: '待办',
  in_progress: '进行中',
  review: '待验收',
  blocked: '已阻塞',
  done: '已完成',
  cancelled: '已取消',
};

export function workPageScope(
  goalContext?: WorkGoal,
  contextProject?: WorkProject,
  itemId?: string,
  selectedItem?: WorkItem,
) {
  return [
    '事项；通过 portal_work 读取目标、项目、任务和执行记录',
    goalContext && `当前目标 ${goalContext.title}，用 goal.get id=${goalContext.id} 读取`,
    contextProject &&
      `当前项目 ${contextProject.name}，项目 ID ${contextProject.id}${contextProject.directory ? `，工作目录 ${contextProject.directory}` : ''}`,
    itemId && `当前任务 ID ${itemId}`,
    selectedItem && `${selectedItem.title}，状态 ${workPromptStages[selectedItem.stage]}`,
  ]
    .filter(Boolean)
    .join('；');
}

export const legacyWorkInputReceipt =
  '需要用户补充才能继续时，说明缺少的信息并在末行写 WORK_NEEDS_INPUT。本轮仅汇报进度、尚未交付时末行写 WORK_PROGRESS。交付文件请提供 Markdown 链接。';
export const previousWorkInputReceipt =
  '需要用户补充才能继续时，只写需要用户回答的简短问题，末行写 WORK_NEEDS_INPUT。本轮仅汇报进度、尚未交付时末行写 WORK_PROGRESS。交付文件请提供 Markdown 链接。';
export const workInputReceipt =
  '需要用户补充才能继续时，写出简短问题。有选项时在问题下方逐行用 A.、B. 列出，允许多选时在问题后注明（可多选）。末行写 WORK_NEEDS_INPUT。本轮仅汇报进度、尚未交付时末行写 WORK_PROGRESS。交付文件请提供 Markdown 链接。';
export const workDeliveryInstruction =
  '在最终回复中，用 Markdown 文件链接列出本轮实际交付的文件。路径含空格或括号时用尖括号包裹；引用其他任务的文件时只写文件名。';
export const workContinuationContext = '\n\n当前任务要求（仅作本轮工作背景）\n';

export function workTaskRequirements(item: WorkPlanFields) {
  return [
    item.confirmedExcerpt && `用户确认的方案原文：\n${item.confirmedExcerpt.text}`,
    item.goal && `任务目标：${item.goal}`,
    item.specification && `规格：${item.specification}`,
    item.acceptanceCriteria?.length &&
      `验收标准：\n${item.acceptanceCriteria.map((value) => `- ${value}`).join('\n')}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

// The full text for runs originally sent before Work stopped appending project context.
export function legacyWorkPlanPrompt(
  item: WorkPlanFields,
  goal?: Pick<WorkGoal, 'version' | 'title' | 'outcome' | 'acceptanceCriteria'>,
) {
  const context = [
    goal &&
      [
        `所属长期目标（v${goal.version}）：${goal.title}`,
        goal.outcome,
        goal.acceptanceCriteria.length &&
          `长期目标的验收条件：\n${goal.acceptanceCriteria.map((value) => `- ${value}`).join('\n')}`,
      ]
        .filter(Boolean)
        .join('\n'),
    workTaskRequirements(item),
  ].filter(Boolean);
  return context.length ? [...context, workDeliveryInstruction].join('\n\n') : '';
}
