import { t } from '../../locales/work';
import { WorkSplit } from '../../shared/components/work-split';
import { useState, type ReactNode } from 'react';
import type { WorkGoal } from '../../../shared/work/domain';
import { WorkCriteriaList } from '../components/description';
import { GoalSection } from './goal-section';
import type { WorkModel } from '../models/work';
import styles from '../work.module.scss';
import detail from './goal-details.module.scss';

export function GoalHistory({
  work,
  goal,
  children,
}: {
  work: WorkModel;
  goal: WorkGoal;
  children: ReactNode;
}) {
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
