import type { WorkModel } from '../models/work';
import type { useWorkActions } from '../components/actions';
import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { localized, localeTag } from '../../../shared/i18n';
import { EmptyResults } from '../../shared/components/empty-results';
import { useMemo } from 'react';
import { isActiveTaskStatus } from '../../../shared/subagent/tasks';
import { workStatus } from '../../../shared/work/view';
import { WorkIcon } from '../../shared/icons/work-icon';
import { WorkExecutorMark } from './executor-mark';
import { WorkRunStatusIcon } from '../tasks/stage-mark';
import styles from '../work.module.scss';

export const sessionFilters = localized(
  () =>
    [
      ['all', t('allSessions')],
      ['active', t('inProgress')],
      ['attention', t('attentionFilter')],
      ['done', commonText('completed')],
    ] as const,
);

export function WorkSessionList({
  work,
  threads,
  projectPage,
  unavailable,
  sessionMenuProps,
}: {
  work: WorkModel;
  threads: WorkModel['threads'];
  projectPage: boolean;
  unavailable: boolean;
  sessionMenuProps: ReturnType<typeof useWorkActions>['sessionMenuProps'];
}) {
  const project = work.project;
  const filters = sessionFilters();
  const groups = useMemo(
    () =>
      filters.slice(1).map(([key, label]) => ({
        key,
        label,
        threads: threads.filter((thread) => {
          const task = thread.tasks.at(-1)!;
          return key === 'active'
            ? isActiveTaskStatus(task.status)
            : key === 'done'
              ? task.status === 'done'
              : !isActiveTaskStatus(task.status) && task.status !== 'done';
        }),
      })),
    [filters, threads],
  );
  const sessionFiltered = work.filter !== 'all';

  const visible = groups.filter(
    (group) => group.threads.length && (!sessionFiltered || work.filter === group.key),
  );
  return (
    <div
      className={styles.overview}
      data-project-page={!!projectPage || undefined}
      data-work-scroll="page"
    >
      {project?.directory && (
        <p className={styles.overviewDirectory}>
          <WorkIcon name="folder" width="14" height="14" />
          {project.directory}
        </p>
      )}
      {!visible.length
        ? !unavailable && (
            <EmptyResults
              quiet
              compact={sessionFiltered}
              title={sessionFiltered ? t('noMatchingSessions') : t('noSessionsYet')}
              description={sessionFiltered ? t('tryAnotherSessionStatus') : t('emptySessionsHint')}
              action={
                sessionFiltered
                  ? {
                      label: commonText('clearFilters'),
                      onClick: () => {
                        work.filter = 'all';
                        work.changed();
                      },
                    }
                  : undefined
              }
            />
          )
        : visible.map((group) => {
            const rows = group.threads;
            return (
              <section
                className={styles.group}
                key={group.key}
                aria-label={t('workGroup', { label: group.label })}
              >
                <h3>
                  <WorkRunStatusIcon
                    status={
                      group.key === 'active' ? 'running' : group.key === 'done' ? 'done' : 'failed'
                    }
                  />
                  {group.label}
                  <span>{rows.length}</span>
                </h3>
                {rows.map((thread) => {
                  const first = thread.tasks[0],
                    task = thread.tasks.at(-1)!;
                  const title = first.brief?.split('\n', 1)[0] || t('subagentWork');
                  const owner = work.snapshot?.items?.find((item) =>
                    item.runIds.includes(thread.id),
                  );
                  const project = work.projects.find(
                    (project) => project.id === (first.projectId || owner?.projectId),
                  );
                  const sessionNumber =
                    owner && work.sessionItemScope && owner.runIds.length > 1
                      ? owner.runIds.indexOf(thread.id) + 1
                      : 0;
                  const context = [
                    sessionNumber && t('sessionSessionnumber', { sessionNumber }),
                    owner?.title !== title && owner?.title,
                    project?.name,
                  ]
                    .filter(Boolean)
                    .join(' · ');
                  const at = new Date(task.createdAt);
                  return (
                    <button
                      key={thread.id}
                      className={styles.overviewRow}
                      data-work-session={thread.id}
                      {...sessionMenuProps(thread.id, title)}
                      onClick={() => work.select(thread.id)}
                    >
                      <WorkExecutorMark executor={first.executor || 'internal'} />
                      <span className={styles.overviewIdentity}>
                        <strong title={title}>{title}</strong>
                        {context && <small title={context}>{context}</small>}
                      </span>
                      <span className={styles.overviewState}>
                        <WorkRunStatusIcon status={task.status} />
                        {workStatus[task.status]}
                      </span>
                      <time dateTime={at.toISOString()}>
                        {at.toLocaleDateString(localeTag, {
                          month: 'numeric',
                          day: 'numeric',
                        })}
                      </time>
                    </button>
                  );
                })}
              </section>
            );
          })}
    </div>
  );
}
