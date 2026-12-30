import { BeingReceipt } from '../components/being-notification';
import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { WorkInputForm } from '../../shared/components/work-input-form';
import { WorkSplit } from '../../shared/components/work-split';
import { useState, type ReactNode } from 'react';
import type { WorkProject } from '../../../shared/work/types';
import { isActiveTaskStatus } from '../../../shared/subagent/tasks';
import {
  workQueueNotice,
  workPrerequisites,
  workDispatchStatus,
  workReviewing,
  workRunCheckReason,
  workAcceptedDelivery,
  workNeedsAttention,
  workReviewExecution,
  workPendingDependency,
  workRunExecution,
  workRunQuestions,
  workStages,
  type WorkItem,
} from '../../../shared/work/domain';
import { inputQuestion } from '../components/input-question';
import { WorkIcon } from '../../shared/icons/work-icon';
import { WorkButton } from '../components/controls';
import { PlanButton } from '../plan/editor';
import { LocalFileDirectory } from '../../shared/components/local-file-link';
import type { PlaceTarget } from '../../shared/lib/navigation';
import { useDeliverySummary } from '../hooks/use-delivery-summary';
import { hasWorkRequirements } from '../models/requirements';
import { WorkTaskAssignment, WorkTaskRow, taskStageChoices } from './task-row';
import { WorkSubtasks } from './subtasks';
import { WorkTaskRequirementHistory, WorkTaskRequirements } from './task-requirements';
import { WorkTaskActivity } from './task-activity';
import { WorkTaskExecution } from './task-execution';
import { WorkTaskReview } from './task-review';
import { WorkTaskRunSettings } from './task-run-settings';
import { WorkTaskProperties } from '../components/object-properties';
import { WorkStageMark } from './stage-mark';
import { WorkQuestionCard } from '../../shared/components/work-question';
import { WorkDeliveryChecks, WorkDeliveryRow } from './task-delivery';
import { WorkFileHistory } from '../components/file-history';
import { WorkFieldPicker } from '../components/picker';
import { WorkTaskMaterials } from '../components/artifacts';
import { WorkTaskAdd, WorkTaskDocument } from './task-document';
import type { WorkTaskViewProps, WorkTaskOperation } from './types';
import styles from '../work.module.scss';
import detailStyles from '../components/item-details.module.scss';

function dispatchStatus(item: WorkItem, status: ReturnType<typeof workDispatchStatus>) {
  if (status === 'queued') return workQueueNotice();
  if (status === 'starting') return t('waitingForExecutor');
  if (status === 'unconfirmed') return t('unconfirmedLaunch');
  if (status === 'pending')
    return item.dispatch?.queued ? t('beingIsSchedulingTheTask') : t('confirmingTakeoverRequest');
  return (
    item.dispatch?.error ||
    (item.dispatch
      ? t('takeoverExpired')
      : item.stage === 'in_progress' && !item.runIds.length
        ? t('noRunsYet')
        : '')
  );
}

export function WorkTaskDetail({
  work,
  item,
  itemProject,
  sceneId,
  busy,
  perform,
  titleAction,
  editProperty,
  taskMenuProps,
  rowRuns,
  attentionById,
  openItem,
  openSubtask,
  canOpenSource,
  openSource,
  openArtifact,
  copyDirectory,
  attachProjectDirectory,
  plan,
  beingAction,
  draftRework,
  onPlace,
  reportError,
}: WorkTaskViewProps &
  WorkTaskOperation & {
    item: WorkItem;
    itemProject?: WorkProject;
    titleAction?: ReactNode;
    openItem: (row: WorkItem) => void;
    openSubtask: (child: WorkItem) => void;
    openSource: (scene: string, seq?: number) => void;
    plan: (item: WorkItem) => void;
    beingAction?: { label: string; open: () => Promise<void> };
    draftRework: (threadId: string, message: string) => void;
    onPlace: (target: PlaceTarget) => void;
    editProperty?: { itemId: string; field: 'goals' | 'projectId' };
  }) {
  const items = work.snapshot?.items || [];
  const [lastCheck, setLastCheck] = useState('');
  const threads = work.threads;
  const runs = item.runIds
    .slice()
    .reverse()
    .map((id) => {
      const thread = threads.find((row) => row.id === id);
      const task = thread?.tasks.at(-1);
      return {
        id,
        task,
        initial: thread?.tasks[0],
        directory: task?.workdir || thread?.tasks[0]?.workdir,
        result: workRunExecution(item, id, task?.id),
      };
    });
  const liveSession = runs.find(
    (row) => row.task && (isActiveTaskStatus(row.task.status) || row.task.status === 'unknown'),
  );
  const activeSession = liveSession || (item.stage === 'in_progress' ? runs[0] : undefined);
  const activeInputId =
    (item.stage === 'in_progress' ? item.activeRun?.taskId : undefined) || liveSession?.id;
  const activeInput = activeInputId ? { version: item.runPlans?.[activeInputId] } : undefined;
  const workflow = item.workflow;
  const executions = item.executions || [];
  const liveDelivery = workReviewExecution(item);
  const requestedDelivery = executions.find((run) => run.resultId === work.deliveryResultId);
  const latestDelivery = requestedDelivery || liveDelivery;
  const sentForReview = item.handoff?.callback;
  const reviewReceipt =
    latestDelivery && sentForReview?.resultId === latestDelivery.resultId
      ? sentForReview
      : undefined;
  const runQuestions = workRunQuestions(item);
  const dispatch = workDispatchStatus(item);
  const awaitingDispatch = !!dispatch && dispatch !== 'failed';
  const checkReceipt = dispatch === 'unconfirmed' || item.launches?.at(-1)?.status === 'starting';
  const pendingReview =
    item.stage === 'review' &&
    !awaitingDispatch &&
    !runQuestions.length &&
    latestDelivery === liveDelivery &&
    latestDelivery?.status === 'done' &&
    executions.at(-1)?.status === 'done';
  const acceptedDelivery = workAcceptedDelivery(item);
  const currentDelivery = liveDelivery?.status === 'done' ? liveDelivery : undefined;
  const shownDelivery = requestedDelivery || currentDelivery;
  const currentPlan = item.planHistory?.at(-1);
  const previousExecutions = executions.filter((run) => run !== shownDelivery).reverse();
  const splits = work.snapshot?.splits?.filter((record) =>
    record.targets.some((target) => target.id === item.id),
  );
  const {
    result: latestResult,
    summary: latestSummary,
    notice: summaryNotice,
  } = useDeliverySummary(work, shownDelivery?.resultId);
  const directory =
    latestResult?.workdir ||
    item.executionDirectory?.directory ||
    item.workspace?.directory ||
    (!item.useWorkDirectory && itemProject?.directory) ||
    runs.find((run) => run.directory)?.directory;
  const prerequisites = workPrerequisites(item, items);
  const launchNotice = dispatchStatus(item, dispatch);
  const progressWait = workPendingDependency(item, items);
  const subtasks = items.filter((row) => row.parentId === item.id);

  function checkDispatch() {
    void perform(async () => {
      const reply = await work.workRequest<{ status: string }>('items/' + item.id + '/dispatch');
      setLastCheck(
        reply.status === 'queued'
          ? workQueueNotice()
          : reply.status === 'started'
            ? t('originalSessionFound')
            : reply.status === 'starting'
              ? t('originalDispatchIsStarting')
              : reply.status === 'failed'
                ? t('dispatchDidNotStart')
                : t('originalSessionNotFoundYet'),
      );
      await work.refresh({ changed: true });
    });
  }

  const sourceSceneId = item.chatSource?.sceneId || item.sourceSceneId;
  const latestUpdate = item.chatUpdates?.at(-1);
  const dispatchSceneId = item.dispatch?.sceneId;
  const input = item.inputRequest;
  const awaitingReply =
    input ||
    runQuestions.some((q) => q.status === 'open' && (item.stage === 'blocked' || q.resume?.native));
  const taskProperties = (
    <WorkTaskProperties
      item={item}
      work={work}
      className={detailStyles.documentProperties}
      contextFields={false}
      editRequest={editProperty}
      leading={
        <WorkFieldPicker
          label={t('taskStatus')}
          className={
            awaitingReply
              ? detailStyles.documentStage + ' ' + detailStyles.awaitingReply
              : detailStyles.documentStage
          }
          value={item.stage}
          options={taskStageChoices(item, !!awaitingReply)}
          disabled={busy || item.stageLocked}
          onChange={(stage) => work.moveItems([item.id], stage)}
        >
          {awaitingReply ? (
            <WorkIcon name="question" width="14" height="14" />
          ) : (
            <WorkStageMark stage={item.stage} />
          )}
        </WorkFieldPicker>
      }
      trailing={
        <>
          {item.latestCallback && <BeingReceipt latest state={item.latestCallback} />}
          {latestUpdate && canOpenSource(latestUpdate.sceneId) && (
            <button
              type="button"
              className={detailStyles.textAction}
              onClick={() => openSource(latestUpdate.sceneId, latestUpdate.seq)}
            >
              {t('viewLatestUpdate')}
            </button>
          )}
          {sourceSceneId &&
            (canOpenSource(sourceSceneId) ? (
              <button
                type="button"
                className={detailStyles.textAction}
                onClick={() => openSource(sourceSceneId, item.chatSource?.seq)}
              >
                <WorkIcon name="open" width="14" height="14" />
                {item.chatSource ? t('viewOriginalMessage') : t('openSourceConversation')}
              </button>
            ) : (
              <span>{commonText('sourceUnavailableOnDevice')}</span>
            ))}
        </>
      }
    />
  );
  const taskAttention = workNeedsAttention(item, false, items);
  const attentionQuestions =
    item.questions?.filter(
      (question) =>
        (question.status === 'open' && taskAttention) ||
        (item.stage === 'blocked' && runQuestions.includes(question)),
    ) ?? [];
  const otherQuestions =
    item.questions?.filter((question) => !attentionQuestions.includes(question)) ?? [];
  const blocked =
    !input &&
    taskAttention &&
    (item.reason !== undefined || (item.stage === 'blocked' && !runQuestions.length));
  const progressOnly =
    item.stage === 'blocked' &&
    !attentionQuestions.length &&
    !dispatch &&
    executions.at(-1)?.progressOnly;
  const reason = item.reason || attentionById.get(item.id)?.reason;
  const attentionReason =
    reason && executions.at(-1)?.needsInput ? (inputQuestion(reason) ?? reason) : reason;
  const automaticReview = workReviewing(item, items);
  const renderQuestion = (question: NonNullable<WorkItem['questions']>[number]) => (
    <WorkQuestionCard
      key={question.id}
      question={question}
      {...work.choiceProps(item.id, question.id)}
      drafts={work.items.answerDrafts}
      closed={item.stage === 'done' || item.stage === 'cancelled'}
      submit={async (action, answer) => {
        await work.answerQuestion(item.id, question.id, action, answer);
        await work.refresh({ changed: true });
      }}
    />
  );
  const decisionTitle = awaitingReply
    ? t('awaitingReply')
    : progressOnly
      ? t('progressOnly')
      : t('needsYourAttention');
  const taskDecision = (input || attentionQuestions.length > 0 || blocked) && (
    <section className={detailStyles.taskDecision} aria-label={decisionTitle}>
      {!awaitingReply && <h3>{decisionTitle}</h3>}
      {input && (
        <WorkInputForm
          key={input.id}
          request={input}
          {...work.choiceProps(item.id, input.id)}
          drafts={work.items.answerDrafts}
          readOnly={busy}
          submit={(answers) =>
            work.answerInput(input, answers, () => work.refresh({ changed: true }))
          }
        />
      )}
      {attentionQuestions.map(renderQuestion)}
      {blocked && (
        <div className={detailStyles.blocked}>
          <p>
            <WorkIcon name={progressOnly ? 'time' : 'error'} width="14" height="14" />
            {attentionReason || workStages.blocked}
          </p>
          {item.reason !== undefined && !checkReceipt && (
            <WorkButton
              variant="secondary"
              onClick={() => {
                work.blockerItemId = item.id;
                work.changed();
              }}
            >
              {progressOnly ? t('continueOriginalRun') : t('resolveBlocker')}
            </WorkButton>
          )}
        </div>
      )}
    </section>
  );
  const discuss = beingAction && (
    <WorkButton
      icon="conversation"
      disabled={busy}
      className={detailStyles.discuss}
      title={t('addToChatDraftWithBeing')}
      onClick={() => void perform(beingAction.open)}
    >
      {beingAction.label}
    </WorkButton>
  );
  const quickStart =
    item.stage === 'todo' &&
    !item.runIds.length &&
    !awaitingDispatch &&
    !progressWait &&
    !attentionQuestions.length &&
    !blocked &&
    item.wakeup?.status !== 'armed';
  const primaryAction = checkReceipt ? (
    <WorkButton icon="refresh" variant="primary" disabled={busy} onClick={checkDispatch}>
      {t('checkOriginalDispatch')}
    </WorkButton>
  ) : quickStart ? (
    <WorkTaskAssignment
      key={item.id}
      work={work}
      item={item}
      sceneId={sceneId}
      reportError={reportError}
      fallback={discuss}
    />
  ) : progressWait ? (
    prerequisites
      .filter((row) => row.stage !== 'done')
      .map((row) => (
        <WorkButton key={row.id} icon="open" variant="secondary" onClick={() => openItem(row)}>
          <span className={detailStyles.prerequisite} title={row.title}>
            {t('viewPrerequisiteTitle', { title: row.title })}
          </span>
        </WorkButton>
      ))
  ) : (
    !awaitingDispatch &&
    !automaticReview &&
    !input &&
    !attentionQuestions.length &&
    (!blocked || item.stage === 'blocked') &&
    discuss
  );

  return (
    <LocalFileDirectory.Provider value={directory}>
      <WorkTaskDocument
        item={item}
        work={work}
        busy={busy}
        onPlace={onPlace}
        complete={() => void perform(() => work.moveItems([item.id], 'done'))}
        titleAction={
          <div className={detailStyles.titleTools}>
            <PlanButton work={work} target={item} sceneId={sceneId} disabled={busy} />
            <WorkTaskAdd
              item={item}
              work={work}
              canAddRequirements={
                !hasWorkRequirements(item) && !work.items.taskRequirementsDrafts.has(item.id)
              }
              addRequirements={() => work.items.editTaskRequirements(item)}
            />
            {titleAction}
          </div>
        }
        properties={taskProperties}
        decision={taskDecision}
        delivery={
          shownDelivery && (
            <WorkTaskReview
              work={work}
              item={item}
              run={shownDelivery}
              currentDelivery={currentDelivery}
              accepted={shownDelivery === acceptedDelivery}
              pending={pendingReview}
              canRetryArchive={
                item.stage === 'delivery_failed' &&
                shownDelivery === currentDelivery &&
                !dispatch &&
                !runQuestions.length
              }
              copyDirectory={copyDirectory}
              automaticReview={automaticReview}
              latestSummary={latestSummary}
              summaryNotice={summaryNotice}
              onPlace={onPlace}
              draftRework={draftRework}
              discuss={discuss}
              busy={busy}
              perform={perform}
            />
          )
        }
        actions={
          !pendingReview &&
          primaryAction && (
            <div
              className={detailStyles.documentActions}
              role="group"
              aria-label={t('taskActions')}
            >
              {primaryAction}
            </div>
          )
        }
      />
      <div className={styles.itemDetailLayout}>
        <WorkTaskExecution
          visibleResultId={shownDelivery?.resultId}
          sessions={runs}
          activeId={activeSession?.id}
          stage={item.stage}
          work={work}
          showPreview={!latestSummary || !!liveSession}
          notice={
            (item.activeRun?.check && workRunCheckReason(item.activeRun.check)) ||
            progressWait ||
            lastCheck ||
            launchNotice ||
            undefined
          }
          openDispatch={
            dispatchSceneId && canOpenSource(dispatchSceneId)
              ? () => openSource(dispatchSceneId)
              : undefined
          }
          reviewNotice={
            reviewReceipt
              ? reviewReceipt.delivered
                ? t('sentToBeingForVerification')
                : reviewReceipt.error
                  ? t('verificationRequestFailed')
                  : t('verificationRequestPending')
              : item.stage === 'review' && automaticReview
                ? t('waitingForAutomaticReview')
                : undefined
          }
          syncError={[
            workflow?.reviewError,
            workflow?.callback?.error,
            item.handoff?.callback?.error,
          ]
            .filter(Boolean)
            .join(' · ')}
          attentionReason={blocked ? attentionReason : undefined}
        >
          {!!subtasks.length && (
            <WorkSubtasks
              item={item}
              tasks={subtasks}
              work={work}
              renderRow={(child) => (
                <WorkTaskRow
                  sceneId={sceneId}
                  key={child.id}
                  item={child}
                  work={work}
                  subtask
                  open={() => openSubtask(child)}
                  menu={taskMenuProps(child)}
                  attention={attentionById.get(child.id)}
                  run={rowRuns.get(child.activeRun?.taskId || child.runIds.at(-1) || '')}
                  reportError={reportError}
                />
              )}
            />
          )}
        </WorkTaskExecution>
        <WorkTaskRequirements
          item={item}
          work={work}
          input={activeInput}
          onPlace={onPlace}
          criteriaShown={
            !!shownDelivery?.deliveryVersion &&
            (pendingReview || !!shownDelivery.reviews?.length) &&
            shownDelivery.planVersion === currentPlan?.version
          }
        />
        <WorkTaskMaterials item={item} openLink={openArtifact} />
        <div className={styles.detailTools}>
          <WorkTaskRunSettings
            work={work}
            item={item}
            itemProject={itemProject}
            sceneId={sceneId}
            runs={runs}
            activeSession={activeSession}
            progressWait={progressWait}
            prerequisites={prerequisites}
            awaitingDispatch={awaitingDispatch}
            pendingReview={pendingReview}
            hasRunQuestions={!!runQuestions.length}
            quickStart={quickStart}
            busy={busy}
            perform={perform}
            plan={plan}
            copyDirectory={copyDirectory}
            attachProjectDirectory={attachProjectDirectory}
            openItem={openItem}
          />
          <details
            className={detailStyles.sectionToggle}
            data-task-history
            {...work.disclosure('task-history')}
          >
            <summary>
              {t('activityAndHistory')}
              <WorkIcon name="chevron-right" width="14" height="14" />
            </summary>
            <WorkTaskActivity
              item={item}
              work={work}
              sessions={runs.flatMap((run) => (run.initial ? [run.initial] : []))}
            />
            <WorkTaskRequirementHistory item={item} onPlace={onPlace} />
            <WorkFileHistory key={item.id} work={work} item={item} directory={directory} />
            {!!previousExecutions.length && (
              <details
                className={styles.executionHistory}
                {...work.disclosure('previous-executions')}
              >
                <summary className={styles.detailDisclosure}>
                  <WorkIcon name="time" width="14" height="14" />
                  <span>
                    {t('previousRunResults')} <small>{previousExecutions.length}</small>
                  </span>
                  <WorkIcon name="chevron-right" width="14" height="14" />
                </summary>
                <ol className={styles.deliveryHistory}>
                  {previousExecutions.map((run) => (
                    <li key={run.resultId}>
                      <WorkDeliveryRow
                        run={run}
                        accepted={run === acceptedDelivery}
                        review={run.taskId === workflow?.reviewTaskId}
                        open={
                          threads.some(
                            (thread) =>
                              thread.id === run.taskId ||
                              thread.tasks.some((task) => task.id === run.taskId),
                          )
                            ? () => work.select(run.taskId, run.resultId)
                            : undefined
                        }
                      />
                      <WorkDeliveryChecks item={item} run={run} work={work} editable={false} />
                    </li>
                  ))}
                </ol>
              </details>
            )}
            {otherQuestions.map(renderQuestion)}
            {splits?.map((record) => (
              <WorkSplit
                key={record.id}
                record={record}
                open={(id) => (id.startsWith('goal_') ? work.openGoals(id) : work.select(id))}
              />
            ))}
          </details>
        </div>
      </div>
    </LocalFileDirectory.Provider>
  );
}
