import { randomUUID } from 'node:crypto';
import {
  canDelegateWorkChoice,
  workQuestionMatchesRun,
  type WorkInputQuestion,
  type WorkItem,
} from '../../shared/work/domain';
import { AgentError } from '../agent-bridge/protocol';
import { t } from '../locales/work';
import type { WorkData } from './items';
import { openBlockers } from './queries/tasks';
import type { WorkState } from './runtime';

export type ChoiceGrant = {
  endpoint: string;
  itemId: string;
  questionId: string;
  sceneId: string;
};

export function isChoiceGrant(id: unknown): id is string {
  return typeof id === 'string' && id.startsWith('delegate_');
}

// A live request answers one field. A finished turn must resume with the complete form.
export function choiceTarget(
  ctx: WorkState,
  data: WorkData,
  item: WorkItem,
  id: string,
): { native: boolean; sceneId: string; questions: WorkInputQuestion[] } | undefined {
  const question = item.questions?.find((row) => row.id === id);
  const resume = question?.resume;
  if (question && resume?.native) {
    if (
      item.stage !== 'in_progress' ||
      !canDelegateWorkChoice(question) ||
      !workQuestionMatchesRun(item, resume)
    )
      return;
    const { turnId, requestId, questionId, descriptions } = resume.native;
    const wait = ctx.host.bridge?.nativeRequests.waiting(resume.taskId, turnId);
    const live = wait?.questions?.find((row) => row.id === questionId);
    if (
      wait?.kind !== 'input' ||
      wait.requestId !== requestId ||
      !live ||
      live.prompt !== question.prompt ||
      live.options.length !== question.options.length ||
      live.options.some((option, index) => option !== question.options[index])
    )
      return;
    return {
      native: true,
      sceneId: resume.sceneId,
      questions: [{ prompt: question.prompt, options: question.options, descriptions }],
    };
  }
  if (item.stage !== 'blocked') return;
  const row = openBlockers(data).find((row) => row.itemId === item.id && row.id === id);
  const run = item.executions?.at(-1);
  const input = row?.inputRequest;
  if (
    !row?.needsInput ||
    !run?.needsInput ||
    row.taskId !== run.taskId ||
    !input ||
    input.id !== id ||
    !canDelegateWorkChoice(input)
  )
    return;
  return { native: false, sceneId: row.sceneId, questions: input.questions };
}

export function delegateChoice(
  ctx: WorkState,
  endpoint: string,
  data: WorkData,
  item: WorkItem,
  questionId: string,
) {
  const target = choiceTarget(ctx, data, item, questionId);
  if (!target) throw new AgentError(t('answerChanged'), 409);
  const { sceneId, questions } = target;
  if (!sceneId || !ctx.host.sceneIds().includes(sceneId))
    throw new AgentError(t('missingSourceChat'), 409);
  const previous = [...ctx.choiceGrants].find(
    ([, grant]) =>
      grant.endpoint === endpoint &&
      grant.itemId === item.id &&
      grant.questionId === questionId &&
      grant.sceneId === sceneId,
  );
  const id = previous?.[0] ?? 'delegate_' + randomUUID();
  ctx.choiceGrants.set(id, { endpoint, itemId: item.id, questionId, sceneId });

  // Quote executor text as data. Keep mentions and code fences inert in the outgoing chat.
  const payload = JSON.stringify({
    title: item.title,
    questions: questions.map(({ prompt, options, descriptions, multiSelect }) => ({
      prompt,
      multiSelect,
      options: options.map((label, index) => ({
        number: index + 1,
        label,
        description: descriptions?.[index] || undefined,
      })),
    })),
  }).replace(
    /[@`<>\u2028\u2029]/g,
    (char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'),
  );
  const guide = [
    t('delegateChoice'),
    '```json',
    payload,
    '```',
    t('delegateChoiceReply', { itemId: item.id, id }),
  ].join('\n');
  const title = item.title
    .replace(/\s+/g, ' ')
    .replace(/@/g, '＠')
    .replaceAll('://', '：//')
    .replace(/[`<>\[\]]/g, '');
  const text = t(questions.length === 1 ? 'delegateChoiceMessage' : 'delegateChoicesMessage', {
    title,
    count: questions.length,
  });
  return { sceneId, text, guide };
}

export function choiceAnswers(questions: WorkInputQuestion[], answer: unknown) {
  const lines =
    typeof answer === 'string' && answer.length <= 2000 ? answer.trim().split(/\r?\n/) : [];
  if (lines.length !== questions.length) throw new AgentError(t('invalidChoiceNumbers'), 400);
  return questions.map(({ options, multiSelect }, index) => {
    const picks = lines[index].split(/[,，]/).map((value) => value.trim());
    if (
      (!multiSelect && picks.length !== 1) ||
      new Set(picks).size !== picks.length ||
      picks.some((value) => !/^[1-9]\d*$/.test(value) || Number(value) > options.length)
    )
      throw new AgentError(t('invalidChoiceNumbers'), 400);
    return picks.map((value) => options[Number(value) - 1]).join('\n');
  });
}
