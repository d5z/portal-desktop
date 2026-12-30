import { listSeparator, localeTag } from '../../shared/i18n';
import {
  workPriorities,
  workStages,
  workRunOwner,
  workVerdicts,
  type WorkModelSelection,
  type WorkRuleInput,
  type WorkWakeupTrigger,
} from '../../shared/work/domain';
import { externalExecutorNames } from '../../shared/work/executor';
import type { WorkProject } from '../../shared/work/types';
import { t } from '../locales/work';
import type { WorkData } from './items';

type ApprovalData = Pick<WorkData, 'items' | 'goals' | 'results'> & { projects?: WorkProject[] };
export type LoadApprovalData = (endpoint: string, projects: boolean) => Promise<ApprovalData>;

function executorName(id: string) {
  if (!id) return t('changeDefault');
  if (id === 'internal') return t('builtInSubagent');
  if (id === 'being') return t('changeBeingReviewer');
  return Object.hasOwn(externalExecutorNames, id)
    ? externalExecutorNames[id as keyof typeof externalExecutorNames]
    : id;
}

// Use the same normalized command and fields that will be executed. Never infer intent from prose.
export async function describeWorkChange(
  command: string,
  input: Record<string, unknown>,
  endpoint: string,
  load?: LoadApprovalData,
) {
  const projects = !!(input.project_id || input.projectId);
  const data =
    projects || input.item_id || input.task_id || input.goal_id || input.parentId || input.goalIds
      ? await load?.(endpoint, projects).catch(() => undefined)
      : undefined;
  const unknown = t('changeUnknown');
  const task = (id: unknown) => data?.items.find((row) => row.id === id);
  const goal = (id: unknown) => data?.goals?.find((row) => row.id === id)?.title ?? unknown;
  const project = (id: unknown) => data?.projects?.find((row) => row.id === id)?.name ?? unknown;
  const item = task(input.item_id);
  const lines: string[] = [];
  function add(name: string, value: unknown) {
    if (value === undefined) return;
    if (Array.isArray(value)) value = value.join(listSeparator);
    if (typeof value === 'boolean') value = t(value ? 'changeOn' : 'changeOff');
    lines.push(t('changeField', { name, value: String(value || t('changeClear')) }));
  }
  if (input.item_id) add(t('changeTask'), item?.title ?? unknown);
  if (input.project_id) add(t('projectName'), project(input.project_id));
  if (input.goal_id !== undefined) add(t('changeGoal'), input.goal_id ? goal(input.goal_id) : '');
  let message: string;
  switch (command) {
    case 'create':
    case 'update':
      message = t(command === 'create' ? 'allowCreateTask' : 'allowUpdateTask');
      add(t('changeTitle'), input.title);
      add(t('changeOutcome'), input.goal);
      add(t('changeDescription'), input.description);
      add(t('changeSpec'), input.specification);
      if (input.stage) add(t('changeStage'), workStages[input.stage as keyof typeof workStages]);
      if (input.priority)
        add(t('changePriority'), workPriorities[input.priority as keyof typeof workPriorities]);
      add(t('changeDeadline'), input.dueDate);
      add(t('changeLabels'), input.labels);
      add(t('changeAddLabel'), input.addLabel);
      if (input.projectId !== undefined)
        add(t('projectName'), input.projectId ? project(input.projectId) : '');
      if (input.parentId !== undefined)
        add(t('changeParent'), input.parentId ? (task(input.parentId)?.title ?? unknown) : '');
      if (Array.isArray(input.goalIds)) add(t('changeGoal'), input.goalIds.map(goal));
      add(t('changeNotify'), input.notifyBeing);
      add(t('changeIsolation'), input.isolated);
      add(t('changeFolder'), input.useWorkDirectory);
      if (input.modelSelection !== undefined) {
        const model = input.modelSelection as WorkModelSelection | null;
        add(
          t('changeModel'),
          model ? [model.provider, model.model].filter(Boolean).join(' / ') : t('changeDefault'),
        );
      }
      break;
    case 'link-goal':
      message = t(input.add ? 'allowLinkGoal' : 'allowUnlinkGoal');
      add(t('changeGoal'), goal(input.goalId));
      break;
    case 'note':
      message = t('allowNote');
      add(t('changeText'), input.value);
      break;
    case 'artifact':
      message = t('allowArtifact');
      add(t('changeArtifact'), input.value);
      break;
    case 'ask':
      message = t('allowQuestion');
      add(t('changeQuestion'), input.prompt);
      add(t('changeOptions'), input.options);
      add(t('changeBlocking'), input.blocking);
      break;
    case 'answer':
      message = t(
        input.action === 'defer'
          ? 'allowDefer'
          : input.action === 'reopen'
            ? 'allowReopen'
            : 'allowAnswer',
      );
      add(t('changeQuestion'), item?.questions?.find((q) => q.id === input.id)?.prompt);
      add(t('changeAnswer'), input.answer);
      break;
    case 'create-goal':
    case 'update-goal':
      message = t(command === 'create-goal' ? 'allowGoalCreate' : 'allowGoalUpdate');
      add(t('changeTitle'), input.title);
      add(t('changeOutcome'), input.outcome);
      if (input.status)
        add(t('changeStage'), input.status === 'done' ? workStages.done : t('changeActive'));
      break;
    case 'add-project':
      message = t('allowProjectCreate');
      add(t('projectName'), input.name);
      break;
    case 'link-project':
      message = t('allowProjectLink');
      break;
    case 'rename-project':
      message = t('allowProjectRename');
      add(t('newName'), input.name);
      break;
    case 'project-rules':
    case 'automate':
      message = t(command === 'automate' ? 'allowAutomation' : 'allowProjectRules');
      add(t('changeInstruction'), input.instruction);
      add(t('changeCallback'), input.portalCallback);
      if (Array.isArray(input.dependsOn))
        add(
          t('changeDependencies'),
          input.dependsOn.map((id) => task(id)?.title ?? unknown),
        );
      for (const field of ['wakeup', 'handoff'] as const) {
        const rule = input[field] as
          | (WorkRuleInput &
              (WorkWakeupTrigger | { kind?: 'ready' }) & {
                enabled?: boolean;
                requireHumanAcceptance?: boolean;
              })
          | null
          | undefined;
        if (rule === undefined) continue;
        const name = t(field === 'wakeup' ? 'changeWakeup' : 'changeHandoff');
        if (!rule) {
          add(name, null);
          continue;
        }
        let when;
        switch (rule.kind) {
          case 'ready':
            when = t('changeReady');
            break;
          case 'children_done':
            when = t('changeChildren');
            break;
          case 'dependencies':
            when = t('changePrerequisites');
            break;
          case 'task_done':
            when = t('changeAfterTask', { title: task(rule.itemId)?.title ?? unknown });
            break;
          case 'at':
            when = new Date(rule.at).toLocaleString(localeTag);
            break;
        }
        add(
          name,
          [when, executorName(rule.executor), rule.instruction].filter(Boolean).join(' · '),
        );
        add(t('changeEnabled'), rule.enabled);
        add(t('changeHuman'), rule.requireHumanAcceptance);
      }
      break;
    case 'cancel': {
      message = t('allowStopRun');
      const owner = data && workRunOwner(data.items, String(input.task_id));
      const session = data?.results.findLast((row) => row.taskId === input.task_id);
      add(t('changeSession'), owner?.title || session?.title || unknown);
      lines.push(t('changeStop'));
      break;
    }
    case 'review-start':
    case 'review-criterion':
    case 'retry-archive':
    case 'accept': {
      const delivery = data?.results.find(
        (row) => row.workItemId === input.item_id && row.id === input.resultId,
      );
      const version =
        delivery?.deliveryVersion ??
        item?.executions?.find((row) => row.resultId === input.resultId)?.deliveryVersion;
      if (version) lines.push(t('changeDeliveryVersion', { version }));
      if (command === 'accept') {
        message = t('allowAcceptDelivery');
        if (
          input.deliveryPlanVersion !== undefined &&
          input.deliveryPlanVersion !== input.expectedVersion
        )
          lines.push(
            t('changeDifferentPlan', {
              previous: String(input.deliveryPlanVersion),
              current: String(input.expectedVersion),
            }),
          );
        lines.push(t('changeComplete'));
      } else if (command === 'review-criterion') {
        message = t('allowRecordReview');
        const index = Number(input.index);
        const plan = item?.planHistory?.find((entry) => entry.version === input.planVersion);
        const criterion = t('changeCriterion', { number: index + 1 });
        const text = plan?.acceptanceCriteria?.[index];
        if (text) add(criterion, text);
        else lines.push(criterion);
        add(t('changeVerdict'), workVerdicts[input.verdict as keyof typeof workVerdicts]);
        add(t('changeEvidence'), input.evidence);
      } else if (command === 'retry-archive') {
        message = t('allowArchiveAgain');
        lines.push(t('changeArchive'));
      } else message = t('allowStartReview');
      break;
    }
    default:
      message = t('allowWorkChange');
      lines.push(t('changeDetails'));
  }
  if (typeof input.executor === 'string') add(t('changeExecutor'), executorName(input.executor));
  add(t('changeCriteria'), input.acceptanceCriteria);
  return { message, preview: lines.join('\n') || t('changeDetails') };
}
