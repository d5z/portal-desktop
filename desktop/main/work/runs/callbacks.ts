import { beingReviewPrompt } from '../prompts';
import { t } from '../../locales/work';
import { createHash } from 'node:crypto';
import {
  workAwaitingContinuation,
  workQuestionMatchesRun,
  workReviewing,
  workRunQuestions,
  type WorkResult,
} from '../../../shared/work/domain';
import { AgentError } from '../../agent-bridge/protocol';
import { queueBlocker } from '../execution';
import { startItem } from './dispatch';
import { awaitingResult } from './lifecycle';
import { dispatchRules } from './automation';
import { portalRequest } from '../portal';
import type { WorkEndpoint, WorkState } from '../runtime';

export async function publishResults(ctx: WorkState, runtime: WorkEndpoint) {
  const { endpoint } = runtime;
  if (ctx.current().endpoint !== endpoint) return;
  const state = await ctx.items.read(endpoint);
  for (const item of state.items) {
    if (
      item.stage === 'cancelled' ||
      item.stage === 'done' ||
      ctx.startingItems.has(endpoint + ':' + item.id)
    )
      continue;
    const launch = item.launches?.at(-1);
    if (!launch?.fallback?.reason) continue;
    if (workRunQuestions(item).length) continue;
    const requestId =
      'fallback-' + createHash('sha256').update(launch.id).digest('hex').slice(0, 32);
    // A changed item may have started or been cancelled since this snapshot.
    await startItem(
      ctx,
      endpoint,
      item.id,
      launch.sceneId,
      AbortSignal.timeout(30_000),
      {},
      undefined,
      {
        requestId,
        executor: launch.fallback.executor,
        instruction: launch.fallback.instruction,
        replaces: launch.id,
      },
    ).catch((error) => {
      if (!(error instanceof AgentError)) throw error;
    });
  }
  await dispatchRules(ctx, endpoint);
  if (!runtime.pid) return;
  const currentState = await ctx.items.read(endpoint);
  const { items, results } = currentState;
  // Heart accepts the webhook while a human turn is still streaming, but
  // may not wake Being for that event until the active turn has finished.
  const questionAnswers = ctx.host.chatSending()
    ? []
    : items
        .flatMap((item) =>
          (item.questions || []).flatMap((question) => {
            const resume = question.resume;
            if (
              !resume ||
              question.status !== 'answered' ||
              resume.resumedTaskId ||
              resume.callback?.delivered ||
              (resume.callback?.error &&
                (!resume.callback.retryAt || resume.callback.retryAt > Date.now()))
            )
              return [];
            if (workQuestionMatchesRun(item, resume) && awaitingResult(item, currentState))
              return [];
            return [{ item, question, resume }];
          }),
        )
        .slice(0, 10);
  const answerDeliveries = Promise.all(
    questionAnswers.map(async ({ item, question, resume }) => {
      const receipt =
        item.stage === 'done' || item.stage === 'cancelled' || !workQuestionMatchesRun(item, resume)
          ? { delivered: false, error: t('theTaskOrOriginalRunChanged') }
          : !ctx.host.sceneIds().includes(resume.sceneId)
            ? { delivered: false, error: t('missingSourceChat') }
            : await sendPortalCallback(
                ctx,
                runtime,
                '/api/work/questions/answered',
                {
                  item_id: item.id,
                  question_id: question.id,
                  scene_id: resume.sceneId,
                  task_id: resume.taskId,
                },
                ctx.host.callbacks.register(runtime, {
                  itemId: item.id,
                  questionId: question.id,
                  taskId: resume.taskId,
                  scene: resume.sceneId,
                }),
              );
      return {
        itemId: item.id,
        questionId: question.id,
        taskId: resume.taskId,
        sceneId: resume.sceneId,
        receipt,
      };
    }),
  );
  const scheduled = results
    .filter(
      (row) =>
        row.executor !== 'internal' &&
        row.status !== 'cancelled' &&
        !row.deferCallback &&
        !row.delivered &&
        (!row.delivery ||
          (row.delivery.retryAt !== undefined && row.delivery.retryAt <= Date.now())),
    )
    .slice(0, 10);
  const callbacks = items
    .flatMap((item) => {
      const flow = item.workflow;
      if (
        !flow ||
        flow.callback?.delivered ||
        (flow.callback &&
          (flow.callback.retryAt === undefined || flow.callback.retryAt > Date.now()))
      )
        return [];
      const worker = results.find((result) => result.taskId === flow.workerTaskId);
      if (!worker) return [];
      const review = results.find((result) => result.taskId === flow.reviewTaskId);
      const reviewError = flow.reviewError;
      if (worker.status === 'done' && !workAwaitingContinuation(worker) && !review && !reviewError)
        return [];
      const title = item.title.slice(0, 200);
      const summary = [
        t('taskLink', { id: item.id }),
        t('runSummary', {
          executor: worker.executor,
          value: worker.summary.slice(-600) || worker.status,
        }),
        review
          ? t('reviewSummary', {
              executor: review.executor,
              value: review.summary.slice(-600) || review.status,
            })
          : reviewError && t('reviewDispatchFailedValue', { value: reviewError.slice(0, 240) }),
      ]
        .filter(Boolean)
        .join('\n\n');
      return [
        {
          itemId: item.id,
          result: {
            ...worker,
            id: `${worker.taskId}:workflow`,
            sceneId: flow.sceneId,
            title,
            summary,
            status: review?.status || (reviewError ? ('failed' as const) : worker.status),
          },
          reviewTaskId: review?.taskId,
          resultIds: review ? [worker.id, review.id] : [worker.id],
        },
      ];
    })
    .slice(0, 10);
  // The receipt acknowledges delivery to Being. Only the version-checked Work update accepts the task.
  const beingReviews = items
    .flatMap((item) => {
      const rule = item.handoff;
      if (rule?.executor !== 'being' || !['armed', 'started'].includes(rule.status)) return [];
      if (workRunQuestions(item).length) return [];
      const run = item.executions?.at(-1);
      if (!run || run.status === 'cancelled') return [];
      // Portal accepts only one workflow event per built-in run. A supplement can
      // join an unsent request, but it cannot inherit or resend an earlier review.
      if (run.supplementOf && !workReviewing(item)) return [];
      if (
        run.status === 'done'
          ? item.stage !== 'review' || !run.deliveryVersion
          : item.stage !== 'blocked'
      )
        return [];
      const previous = rule.callback;
      if (
        previous?.resultId === run.resultId &&
        (previous.delivered || !previous.retryAt || previous.retryAt > Date.now())
      )
        return [];
      const worker = results.find((result) => result.id === run.resultId);
      if (!worker) return [];
      const summary =
        run.status !== 'done'
          ? t('runFinished', {
              id: item.id,
              status: run.status,
              value: worker.summary.slice(-1500) || run.status,
            })
          : beingReviewPrompt(item, run, worker.id, rule.instruction);
      return [
        {
          reviewRuleId: rule.id,
          itemId: item.id,
          result: {
            ...worker,
            sceneId: rule.sceneId,
            title: item.title,
            summary,
            id:
              worker.executor === 'internal'
                ? worker.taskId + ':workflow'
                : worker.id + ':being-review',
          },
          reviewTaskId: undefined,
          workerResultId: worker.id,
        },
      ];
    })
    .slice(0, 10);
  const events: {
    result: WorkResult;
    itemId?: string;
    reviewTaskId?: string;
    reviewRuleId?: string;
    workerResultId?: string;
    resultIds?: string[];
    group?: { parentId: string; requestId: string; childId: string };
  }[] = [
    ...scheduled.map((result) => {
      const child = items.find((item) => item.id === result.workItemId);
      const parent = items.find((item) => item.id === child?.parentId);
      const launch = child?.launches?.find((row) => row.taskId === result.taskId);
      const group =
        launch && parent?.runGroups?.find((row) => row.launchId === (launch.replaces || launch.id));
      if (
        !child ||
        !parent ||
        !group ||
        child?.executions?.find((row) => row.taskId === result.taskId)?.resultId !== result.id
      )
        return { result };
      // i18n-ignore: Workflow callback instructions for Being.
      const hint = `并行协作子任务交付。用 portal_work run.group 读取整组：${JSON.stringify({ item_id: parent.id, request_id: group.id })}。按整组运行状态核对交付，关闭完成通知的子任务不会单独发送回执。`;
      return {
        group: { parentId: parent.id, requestId: group.id, childId: child.id },
        result: {
          ...result,
          summary: [result.summary.slice(-1600), hint].filter(Boolean).join('\n\n'),
        },
      };
    }),
    ...callbacks,
    ...beingReviews,
  ];
  // Save only the display fields. Rebuild and verify routing, task identities
  // and version bindings against the live ledger on each retry.
  const outgoing = events.map(
    ({ result, itemId, reviewTaskId, reviewRuleId, workerResultId, resultIds, group }) => {
      const route = {
        task_id: result.taskId,
        event_id: result.id,
        scene_id: result.sceneId,
        executor: result.executor,
        status: result.status,
        ...(itemId && (!reviewRuleId || result.executor === 'internal')
          ? { workflow: { work_id: itemId, review_task_id: reviewTaskId } }
          : {}),
      };
      const scope = JSON.stringify([route, itemId, reviewRuleId, workerResultId, resultIds, group]);
      return {
        route,
        scope,
        title: result.title.slice(0, 200),
        summary: itemId ? result.summary : result.summary.slice(-2000),
      };
    },
  );
  if (outgoing.length)
    await ctx.items.update(
      endpoint,
      (current) => {
        const messages = (current.callbackMessages ??= {});
        for (const event of outgoing) {
          const { route, scope, title, summary } = event;
          const previous = messages[route.event_id];
          if (!previous) messages[route.event_id] = { scope, title, summary };
          else if (previous.scope === scope) {
            event.title = previous.title;
            event.summary = previous.summary;
          } else event.scope = '';
        }
      },
      false,
    );
  await Promise.all(
    events.map(
      async (
        { result, itemId, reviewTaskId, reviewRuleId, workerResultId, resultIds, group },
        index,
      ) => {
        const { route, scope, title, summary } = outgoing[index];
        const id = result.id;
        const ids = resultIds || [workerResultId || id];
        const source = { scene: result.sceneId, taskId: result.taskId };
        let release!: () => void;
        const receipt = new Promise<void>((resolve) => {
          release = resolve;
        });
        try {
          const { delivered, error, retryAt, retryBeforeSend } = scope
            ? await sendPortalCallback(
                ctx,
                runtime,
                '/api/subagent/results',
                { ...route, title, summary },
                ctx.host.callbacks.register(
                  runtime,
                  itemId
                    ? {
                        ...source,
                        itemId,
                        ruleId: reviewRuleId,
                        resultId: ids[0],
                        review:
                          reviewTaskId && ids[1]
                            ? { taskId: reviewTaskId, resultId: ids[1] }
                            : undefined,
                        receipt: reviewRuleId ? receipt : undefined,
                      }
                    : { ...source, notification: true, resultId: id, group },
                ),
              )
            : {
                delivered: false,
                error: t('theTaskOrOriginalRunChanged'),
                retryAt: undefined,
                retryBeforeSend: undefined,
              };
          const delivery = {
            delivered,
            delivery: error ? { error, retryAt, retryBeforeSend } : undefined,
          };
          await ctx.items.update(endpoint, (current) => {
            if (!retryAt && current.callbackMessages) delete current.callbackMessages[id];
            for (const resultId of ids) {
              const result = current.results.find((row) => row.id === resultId);
              if (result && !result.delivered) Object.assign(result, delivery);
            }
            if (reviewRuleId && workerResultId) {
              const owner = current.items.find((row) => row.id === itemId);
              const rule = owner?.handoff;
              const latest = owner?.executions?.at(-1);
              if (
                !rule ||
                rule.id !== reviewRuleId ||
                !latest ||
                (rule.callback?.resultId === workerResultId && rule.callback.delivered)
              )
                return;
              if (latest.resultId !== workerResultId) {
                // An addition can commit while Portal is acknowledging the original
                // review. Record that acknowledgement against the original ID only.
                const sent = owner.executions?.find((row) => row.resultId === workerResultId);
                if (!delivery.delivered || !latest.supplementOf || sent?.taskId !== latest.taskId)
                  return;
              }
              rule.callback = {
                resultId: workerResultId,
                delivered: delivery.delivered,
                deliveredAt: delivery.delivered ? Date.now() : undefined,
                ...delivery.delivery,
              };
              if (delivery.delivered) rule.status = 'started';
              else if (!delivery.delivery?.retryAt) {
                rule.status = 'failed';
                rule.error = delivery.delivery?.error;
                queueBlocker(current, {
                  itemId,
                  title: owner.title,
                  executor: 'being',
                  rule: 'handoff',
                  sceneId: rule.sceneId,
                  reason: rule.error || t('couldNotSendReviewRequest'),
                });
              }
            } else if (itemId) {
              const flow = current.items.find((item) => item.id === itemId)?.workflow;
              if (flow && !flow.callback?.delivered && `${flow.workerTaskId}:workflow` === id)
                flow.callback = { delivered: delivery.delivered, ...delivery.delivery };
            }
          });
        } finally {
          release();
        }
      },
    ),
  );
  const answers = await answerDeliveries;
  if (answers.length)
    await ctx.items.update(endpoint, (current) => {
      for (const { itemId, questionId, taskId, sceneId, receipt } of answers) {
        const question = current.items
          .find((item) => item.id === itemId)
          ?.questions?.find((row) => row.id === questionId);
        if (
          question?.resume?.taskId === taskId &&
          question.resume.sceneId === sceneId &&
          !question.resume.callback?.delivered
        )
          question.resume.callback = receipt;
      }
    });
}

const callbackRetryMs = 30_000;

async function sendPortalCallback(
  ctx: WorkState,
  runtime: WorkEndpoint,
  pathname: string,
  payload: object,
  submissionId?: string,
) {
  let submitted = false;
  const response = await portalRequest(
    ctx,
    runtime,
    pathname,
    payload,
    AbortSignal.timeout(30_000),
    {},
    {
      submissionId,
      onSubmit: () => {
        submitted = true;
      },
    },
  ).catch(() => undefined);
  const status = response?.status;
  if (response?.ok) {
    const receipt = await response.json().catch(() => undefined);
    if (receipt?.delivered === true) return { delivered: true };
  }
  // Preflight failures have not submitted the event. A retry after a lost
  // response keeps its event ID and rechecks the owner before delivery.
  if (!submitted)
    return {
      delivered: false,
      error: status === 503 ? t('receiptEndpointUnavailable') : t('portalChangedTryAgain'),
      retryBeforeSend: true,
      retryAt: status === 503 ? Date.now() + callbackRetryMs : Date.now(),
    };
  if (
    !status ||
    response?.ok ||
    status === 408 ||
    status === 409 ||
    status === 429 ||
    status >= 500
  )
    return {
      delivered: false,
      retryAt: Date.now() + callbackRetryMs,
      error: t('receiptUnconfirmed'),
    };
  return {
    delivered: false,
    error: t('receiptDeliveryFailed', { status }),
  };
}
