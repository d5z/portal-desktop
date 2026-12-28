import { taskDirectory, TaskDirectoryRow } from './task-directory';
import { BeingNotification } from '../components/being-notification';
import { t } from '../../locales/work';
import * as Collapsible from '@radix-ui/react-collapsible';
import { useState } from 'react';
import { isActiveTaskStatus } from '../../../shared/subagent/tasks';
import { workDirectoryKey, workStages, type WorkItem } from '../../../shared/work/domain';
import type { WorkProject } from '../../../shared/work/types';
import type { WorkModel } from '../models/work';
import { WorkIcon } from '../../shared/icons/work-icon';
import { WorkButton } from '../components/controls';
import { TaskAutomation } from './task-automation';
import { WorkExecutorMark } from '../sessions/executor-mark';
import { WorkTaskCheckpoints } from './task-checkpoints';
import {
  WorkGroupRuns,
  WorkTaskExecutionDetails,
  taskDateTime,
  type TaskExecutionSession,
} from './task-execution';
import type { WorkTaskOperation } from './types';
import styles from '../work.module.scss';
import detailStyles from '../components/item-details.module.scss';

export function WorkTaskRunSettings({
  work,
  item,
  itemProject,
  sceneId,
  runs,
  activeSession,
  progressWait,
  prerequisites,
  awaitingDispatch,
  pendingReview,
  hasRunQuestions,
  quickStart,
  busy,
  perform,
  plan,
  copyDirectory,
  attachProjectDirectory,
  openItem,
}: WorkTaskOperation & {
  work: WorkModel;
  item: WorkItem;
  itemProject?: WorkProject;
  sceneId: string;
  runs: TaskExecutionSession[];
  activeSession?: TaskExecutionSession;
  progressWait?: string;
  prerequisites: WorkItem[];
  awaitingDispatch: boolean;
  pendingReview: boolean;
  hasRunQuestions: boolean;
  quickStart: boolean;
  copyDirectory: (directory: string) => void;
  plan: (item: WorkItem) => void;
  attachProjectDirectory: (id: string) => void;
  openItem: (item: WorkItem) => void;
}) {
  const [launchChoice, setLaunchChoice] = useState('');
  const workflowDisclosure = work.disclosure('task-workflow');
  const wakeup = item.wakeup;
  const projectExecutor = itemProject?.rules?.executor;
  const folder = taskDirectory(work.snapshot?.workspace, itemProject?.directory, item, item);
  const deliveryDirectory =
    item.activeRun?.deliveryDirectory ||
    (item.activeRun && item.runDeliveryDirectories?.[item.activeRun.taskId]) ||
    item.deliveryDirectory;
  const sharedFolder =
    folder &&
    itemProject?.directory &&
    workDirectoryKey(folder.directory) === workDirectoryKey(itemProject.directory);
  const availableExecutors = work.executorChoices;
  const selectedExecutor = work.canExecute(launchChoice) ? launchChoice : undefined;
  const launchExecutor =
    item.executor ||
    selectedExecutor ||
    item.wakeup?.executor ||
    projectExecutor ||
    availableExecutors[0]?.id;
  const ready = work.canExecute(launchExecutor);
  const showDirectStart =
    item.stage === 'todo' ||
    item.stage === 'delivery_failed' ||
    (item.stage === 'blocked' && !item.inputRequest) ||
    (item.stage === 'in_progress' && !item.runIds.length);
  const waitingForDependency = showDirectStart && progressWait;
  const canStart =
    showDirectStart &&
    !waitingForDependency &&
    !hasRunQuestions &&
    !busy &&
    !awaitingDispatch &&
    sceneId &&
    (!item.isolated || itemProject?.directory) &&
    !runs.some((row) => row.task && isActiveTaskStatus(row.task.status));
  const setupNotice =
    showDirectStart &&
    (item.isolated && !itemProject?.directory
      ? t('worktreeFolderRequired')
      : !ready
        ? item.executor
          ? t('assignedExecutorUnavailable')
          : availableExecutors.length
            ? t('chooseAnotherExecutor')
            : t('noExecutorsAvailable')
        : '');

  return (
    <Collapsible.Root
      asChild
      open={workflowDisclosure.open ?? false}
      onOpenChange={(open) => work.setTaskDetailSection('task-workflow', open)}
    >
      <section
        className={styles.itemPlan}
        aria-labelledby="task-workflow-heading"
        data-task-section="task-workflow"
      >
        <h3 id="task-workflow-heading" className={detailStyles.sectionToggle}>
          <Collapsible.Trigger type="button">
            {t('runSettings')}
            <WorkIcon name="chevron-right" width="14" height="14" />
          </Collapsible.Trigger>
        </h3>
        <Collapsible.Content>
          <dl className={styles.routeFacts}>
            {item.executor && (
              <div>
                <dt>{t('taskExecutor')}</dt>
                <dd>
                  <WorkExecutorMark executor={item.executor} showName />
                </dd>
              </div>
            )}
            {!item.executor && projectExecutor && (
              <div>
                <dt>{t('defaultProjectExecutor')}</dt>
                <dd>
                  <WorkExecutorMark executor={projectExecutor} showName />
                </dd>
              </div>
            )}
            {item.modelSelection && (
              <div>
                <dt>{t('taskModel')}</dt>
                <dd>{item.modelSelection.model}</dd>
              </div>
            )}
            {folder && (
              <TaskDirectoryRow
                {...folder}
                copyDirectory={copyDirectory}
                copyLabel={
                  sharedFolder
                    ? t('copyProjectPath')
                    : item.isolated
                      ? t('copyWorktreePath')
                      : t('copyFolder')
                }
              />
            )}
            {item.stage === 'in_progress' && deliveryDirectory && (
              <TaskDirectoryRow
                delivery
                label={t('deliveryDirectory')}
                directory={deliveryDirectory}
                copyLabel={t('copyDeliveryDirectory')}
                copyDirectory={copyDirectory}
              />
            )}
            {itemProject &&
              !sharedFolder &&
              (itemProject.directory ? (
                <TaskDirectoryRow
                  label={t('projectFolder')}
                  directory={itemProject.directory}
                  copyLabel={t('copyProjectPath')}
                  copyDirectory={copyDirectory}
                />
              ) : (
                <div>
                  <dt>{t('projectFolder')}</dt>
                  <dd>
                    <WorkButton
                      compact
                      icon="folder"
                      onClick={() => attachProjectDirectory(itemProject.id)}
                    >
                      {t('linkFolder')}
                    </WorkButton>
                  </dd>
                </div>
              ))}
            {prerequisites.length > 0 && (
              <div>
                <dt>{t('prerequisites')}</dt>
                {prerequisites.map((row) => (
                  <dd key={row.id}>
                    <button
                      className={styles.dependencyLink}
                      type="button"
                      onClick={() => openItem(row)}
                    >
                      {row.title} · {workStages[row.stage]}
                    </button>
                  </dd>
                ))}
              </div>
            )}
            {wakeup && (
              <div>
                <dt>{t('automaticStartConditions')}</dt>
                <dd>
                  {wakeup.kind === 'at'
                    ? taskDateTime(wakeup.at)
                    : wakeup.kind === 'children_done'
                      ? t('allSubtasksComplete')
                      : t('allPrerequisitesAccepted')}
                </dd>
              </div>
            )}
          </dl>
          <BeingNotification
            enabled={item.notifyBeing}
            disabled={busy}
            onChange={(notifyBeing) =>
              void perform(() => work.items.updateTaskFields(item, { notifyBeing }))
            }
          />
          <div className={styles.planActions} role="group" aria-label={t('taskExecutionActions')}>
            <WorkButton
              compact
              variant="secondary"
              icon="settings"
              disabled={busy}
              onClick={() => work.items.editItemExecution(item)}
            >
              {t('configureExecutorAndEnvironment')}
            </WorkButton>
            <WorkButton
              compact
              variant="secondary"
              icon="delegate"
              title={t('draftPlanHint')}
              onClick={() => plan(item)}
            >
              {t('draftAPlan')}
            </WorkButton>
          </div>
          {showDirectStart && !quickStart && (
            <div className={detailStyles.executionActions}>
              {!item.executor && availableExecutors.length > 0 && (
                <label>
                  {t('executorForThisRun')}
                  <select
                    aria-label={t('executorForThisRun')}
                    value={launchExecutor}
                    disabled={busy || awaitingDispatch || !!activeSession}
                    onChange={(event) => setLaunchChoice(event.target.value)}
                  >
                    {launchExecutor && !ready && (
                      <option value={launchExecutor} disabled>
                        {work.agents.find((agent) => agent.id === launchExecutor)?.name ||
                          launchExecutor}
                        {t('unavailableOption')}
                      </option>
                    )}
                    {availableExecutors.map((agent) => (
                      <option key={agent.id} value={agent.id}>
                        {agent.name}
                        {agent.id === projectExecutor ? t('defaultOption') : ''}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <WorkButton
                variant="secondary"
                icon={item.runIds.length ? 'refresh' : 'play'}
                disabled={!canStart || !ready}
                onClick={() =>
                  void perform(() => work.items.startItem(item, sceneId, launchExecutor))
                }
              >
                {item.runIds.length ? t('runAgainNow') : t('startNow')}
              </WorkButton>
            </div>
          )}
          {!quickStart && setupNotice && (
            <p className={detailStyles.executionPreview} role="status">
              {setupNotice}
            </p>
          )}
          <TaskAutomation
            key={item.id + ':handoff'}
            item={item}
            work={work}
            sceneId={sceneId}
            kind="handoff"
          />
          <TaskAutomation
            key={item.id + ':wakeup'}
            item={item}
            work={work}
            sceneId={sceneId}
            kind="wakeup"
          />
          {!!item.runGroups?.length && <WorkGroupRuns key={item.id} work={work} item={item} />}
          <WorkTaskExecutionDetails
            sessions={runs}
            taskFolder={folder?.directory}
            activeId={activeSession?.id}
            work={work}
            copyDirectory={copyDirectory}
          />
          <WorkTaskCheckpoints work={work} item={item} runs={runs} pendingReview={pendingReview} />
        </Collapsible.Content>
      </section>
    </Collapsible.Root>
  );
}
