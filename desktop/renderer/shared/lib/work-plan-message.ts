// i18n-data: Persisted /work grammar consumed by submittedWorkSplits, the Work host, and Heart.
import { agvExecutor } from '../../../shared/work/executor';

type Question = { question: string; detail?: string; options: string[] };
export type Step = {
  modelSelection?: import('../../../shared/work/domain').WorkModelSelection;
  title: string;
  instruction: string;
  executor: string;
  after: number[];
};
export type Criterion = {
  title: string;
  detail?: string;
  method?: 'agent' | 'human';
  evidence?: string;
  required?: boolean;
};
export type Plan = {
  title: string;
  summary: string;
  kind: 'task' | 'goal';
  reviewer?: string;
  constraints?: string;
  criteria?: (string | Criterion)[];
  questions: Question[];
  steps: Step[];
};

export const deliverySection = '任务交付';
export const executionSection = '执行方式';

const names: Record<string, string> = {
  '': '由 Being 选择',
  internal: '内置 Subagent',
  codex: 'Codex',
  deepseek: 'DeepSeek Harness',
  [agvExecutor.id]: agvExecutor.name,
};

export function workPlanMessage({
  plan,
  answers,
  steps,
  criteria,
  title,
  summary,
  reviewer,
  note,
  reference,
  manual,
  standalone,
  startNow,
  incompleteGoal,
}: {
  plan: Plan;
  answers: { value: string; custom: boolean }[];
  steps: (Step & { included: boolean })[];
  criteria: Criterion[];
  title: string;
  summary: string;
  reviewer: string;
  note: string;
  reference?: string;
  manual: boolean;
  standalone: boolean;
  startNow: boolean;
  incompleteGoal: boolean;
}) {
  const kind = plan.kind === 'goal' ? '目标' : '任务';
  const selectedCount = steps.filter((s) => s.included).length;
  const decisions = plan.questions.map((q, i) =>
    [
      q.question,
      q.detail,
      '可选：' + q.options.join(' ／ '),
      !answers[i].value.trim()
        ? '已跳过'
        : (answers[i].custom ? '自定义：' : '已选：') + answers[i].value.trim(),
    ]
      .filter(Boolean)
      .join('\n'),
  );
  const stepText = (s: Step & { included: boolean }, i: number) => {
    const dependency = s.after.length ? '等待任务 ' + s.after.join('、') : '未指定依赖';
    const lines = [
      `${i + 1}. ${s.title}｜${names[s.executor] || s.executor}｜${dependency}`,
      s.instruction,
    ];
    if (s.included && s.executor === 'internal' && s.modelSelection) {
      const { provider, model } = s.modelSelection;
      lines.push(
        '该任务使用内置 Subagent，创建或更新任务时传入 modelSelection=' +
          JSON.stringify({ provider, model }),
      );
    }
    return lines.join('\n');
  };
  return [
    incompleteGoal
      ? `/work 请为目标「${title.trim()}」补全预期成果与验收标准，返回完整计划供我确认。${reference || ''}`
      : reference
        ? `/work 我已确认 ${reference} 的执行编排：${title.trim()}`
        : '/work 我已确认以下' + kind + '方案，请按此创建：' + title.trim(),
    reference && '【编排对象】\n' + kind,
    standalone ? `【${deliverySection}】\n` + (summary.trim() || title.trim()) : summary.trim(),
    decisions.length && '【范围选择】\n' + decisions.join('\n\n'),
    !standalone &&
      '【纳入的任务】\n' +
        (selectedCount
          ? steps.flatMap((s, i) => (s.included ? [stepText(s, i)] : [])).join('\n\n')
          : '由 Being 根据目标与已有任务动态拓展。'),
    !manual &&
      selectedCount > 0 &&
      '【复用已有事项】\n先核对原引用与现有对象。相同范围的任务沿用原 ID，只创建明确缺少的已选任务。',
    plan.kind === 'goal' &&
      '【编排方式】\n由 Being 按目标、当前任务和执行结果动态拓展任务，初始任务不代表固定流程；在已确认范围内自行调整，保留明确排除项和执行约束。',
    selectedCount < steps.length &&
      '【未纳入的任务】\n' +
        steps.flatMap((s, i) => (s.included ? [] : [stepText(s, i)])).join('\n\n'),
    criteria.length &&
      '【验收标准】\n' +
        criteria
          .map((c, i) =>
            [
              `C${i + 1} ${c.title}（${c.required === false ? '可选' : '必选'}，${c.method === 'human' ? '人工确认' : '按证据核验'}）`,
              c.detail,
              c.evidence && '通过条件：' + c.evidence,
            ]
              .filter(Boolean)
              .join('\n'),
          )
          .join('\n\n'),
    note.trim() && '【执行约束与补充说明】\n' + note.trim(),
    reviewer &&
      '【审核方式】\n' +
        (reviewer === 'human'
          ? '人工审核'
          : reviewer === 'being'
            ? 'Being 自动验收'
            : names[reviewer] || reviewer),
    !manual &&
      !incompleteGoal &&
      title.trim() !== plan.title.trim() &&
      '【原草案名称】\n' + plan.title.trim(),
    !incompleteGoal &&
      `【${executionSection}】\n` +
        (startNow ? '按这个方案开工。' : '先建成待办，等我确认后再开工。'),
  ]
    .filter(Boolean)
    .join('\n\n');
}
