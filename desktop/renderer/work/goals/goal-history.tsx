import { t } from '../../locales/work';
import { WorkSplit } from '../../shared/components/work-split';
import { useState, type ReactNode } from 'react';
import { workStages, type WorkGoal, type WorkItem } from '../../../shared/work/domain';
import { WorkCriteriaList } from '../components/description';
import { WorkButton } from '../components/controls';
import { GoalSection } from './goal-section';
import type { WorkModel } from '../models/work';
import { WorkAutomation } from '../projects/automation';
import styles from '../work.module.scss';
import detail from './goal-details.module.scss';

export function GoalHistory({
  work,
  goal,
  goalTasks,
  sceneId,
  children,
}: {
  work: WorkModel;
  goal: WorkGoal;
  goalTasks: WorkItem[];
  sceneId: string;
  children: ReactNode;
}) {
  const [taskId, setTaskId] = useState('');
  const selectedTask = goalTasks.find((item) => item.id === taskId) ?? goalTasks[0];
  const splits = work.snapshot?.splits?.filter((record) =>
    record.targets.some((target) => target.id === goal.id),
  );
  const previousVersions = goal.history
    .filter((version) => version.version < goal.version)
    .reverse();
  const [selectedVersion, setSelectedVersion] = useState<number>();
  const previousVersion =
    previousVersions.find((version) => version.version === selectedVersion) ?? previousVersions[0];
  return (
    <GoalSection work={work} title={t('historyAndAdvancedActions')} icon="time">
      {children}
      {selectedTask && (
        <section className={detail.historyRecord} aria-label={t('goalOrchestration')}>
          <h4>{t('goalOrchestration')}</h4>
          <div className={detail.historyControls}>
            <select
              aria-label={t('planTasks')}
              value={selectedTask.id}
              onChange={(event) => setTaskId(event.target.value)}
            >
              {goalTasks.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title} · {workStages[item.stage]}
                </option>
              ))}
            </select>
            <WorkButton compact variant="secondary" onClick={() => work.select(selectedTask.id)}>
              {t('viewTask')}
            </WorkButton>
          </div>
          <WorkAutomation
            key={selectedTask.id + ':wakeup'}
            item={selectedTask}
            work={work}
            sceneId={sceneId}
            kind="wakeup"
          />
          <WorkAutomation
            key={selectedTask.id + ':handoff'}
            item={selectedTask}
            work={work}
            sceneId={sceneId}
            kind="handoff"
          />
        </section>
      )}
      {previousVersion && (
        <section className={detail.historyRecord} aria-label={t('goalVersionHistory')}>
          <header>
            <h4>{t('goalVersionHistory')}</h4>
            {previousVersions.length > 1 ? (
              <select
                aria-label={t('viewPreviousGoalVersions')}
                value={previousVersion.version}
                onChange={(event) => setSelectedVersion(Number(event.target.value))}
              >
                {previousVersions.map((version) => (
                  <option key={version.version} value={version.version}>
                    v{version.version}
                  </option>
                ))}
              </select>
            ) : (
              <small>v{previousVersion.version}</small>
            )}
          </header>
          <h5>{previousVersion.title}</h5>
          {previousVersion.outcome && (
            <p className={styles.itemDescription}>{previousVersion.outcome}</p>
          )}
          {!!previousVersion.acceptanceCriteria.length && (
            <section aria-label={t('previousAcceptanceCriteria')}>
              <h6>{t('acceptanceCriteria')}</h6>
              <WorkCriteriaList
                label={t('previousAcceptanceCriteria')}
                values={previousVersion.acceptanceCriteria}
              />
            </section>
          )}
        </section>
      )}
      {!!splits?.length && (
        <section className={detail.historyRecord} aria-label={t('taskBreakdownHistory')}>
          <h4>{t('taskBreakdownHistory')}</h4>
          {splits.map((record) => (
            <WorkSplit
              key={record.id}
              record={record}
              open={(id) => (id.startsWith('goal_') ? work.openGoals(id) : work.select(id))}
            />
          ))}
        </section>
      )}
    </GoalSection>
  );
}
