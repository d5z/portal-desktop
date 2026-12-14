import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { useState } from 'react';
import { WorkIcon } from '../../shared/icons/work-icon';
import { WorkChoiceList, WorkPopover } from '../components/picker';
import { WorkButton } from '../components/controls';
import type { WorkItem } from '../../../shared/work/domain';
import type { WorkModel } from '../models/work';
import { relationChoices } from '../components/object-properties';
import styles from '../work.module.scss';
import detail from './goal-details.module.scss';

export function GoalLinkPicker({
  work,
  addId,
  goalId,
  allItems,
  projectNames,
  addProject,
  busy,
  save,
}: {
  work: WorkModel;
  addId: string;
  goalId: string;
  allItems: WorkItem[];
  projectNames: ReadonlyMap<string, string>;
  addProject: (id: string) => void;
  busy: boolean;
  save: (operation: () => Promise<void>) => Promise<void>;
}) {
  const [projectId, setProjectId] = useState('');
  const [linking, setLinking] = useState<'project' | 'task'>();
  const available = work.projects.filter((project) => !project.goalId);
  const linkedTasks = allItems
    .filter((item) => item.goalIds?.includes(goalId))
    .map((item) => item.id);
  const closeAdd = () => document.getElementById(addId)?.hidePopover();
  return (
    <WorkPopover
      id={addId}
      label={linking === 'task' ? t('directlySupportingTasks') : t('addRelatedWork')}
      align="end"
      initialFocus="[role='listbox']"
      onOpenChange={(open) => {
        if (!open) {
          setLinking(undefined);
          setProjectId('');
        }
      }}
    >
      {linking === 'task' ? (
        <>
          <WorkChoiceList
            key="link-tasks"
            label={t('directlySupportingTasks')}
            searchLabel={t('searchTasks')}
            multiple
            autoFocus
            selected={linkedTasks}
            busy={busy}
            options={relationChoices(
              allItems.map((item) => ({
                value: item.id,
                label: item.title,
                detail: projectNames.get(item.projectId) || t('noProject'),
                action: linkedTasks.includes(item.id) ? t('unlink') : t('link'),
              })),
              'task',
            )}
            onSelect={(itemId) =>
              save(() => work.items.linkTaskGoal(itemId, goalId, !linkedTasks.includes(itemId)))
            }
          />
          <div className={detail.linkActions}>
            <WorkButton disabled={busy} onClick={closeAdd}>
              {commonText('done')}
            </WorkButton>
          </div>
        </>
      ) : linking === 'project' ? (
        <form
          className={styles.goalAttach}
          onSubmit={async (event) => {
            event.preventDefault();
            if (!projectId || busy) return;
            await save(async () => {
              await work.linkProject(projectId, goalId);
              closeAdd();
            });
          }}
        >
          <select
            aria-label={t('existingProject')}
            autoFocus
            value={projectId}
            onChange={(event) => setProjectId(event.target.value)}
          >
            <option value="">{t('chooseAnExistingProject')}</option>
            {available.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
          <WorkButton type="submit" variant="secondary" disabled={busy || !projectId}>
            {t('linkProject')}
          </WorkButton>
        </form>
      ) : (
        <WorkChoiceList
          label={t('addRelatedWork')}
          options={[
            {
              value: 'project',
              label: t('newProject'),
              icon: <WorkIcon name="project" width="14" height="14" />,
            },
            ...(available.length
              ? [
                  {
                    value: 'link',
                    label: t('linkAnExistingProject'),
                    icon: <WorkIcon name="link" width="14" height="14" />,
                  },
                ]
              : []),
            ...(allItems.length
              ? [
                  {
                    value: 'task',
                    label: t('linkTask'),
                    icon: <WorkIcon name="task" width="14" height="14" />,
                  },
                ]
              : []),
          ]}
          onSelect={(value) => {
            if (value === 'project') {
              closeAdd();
              addProject(goalId);
            } else setLinking(value === 'task' ? 'task' : 'project');
          }}
        />
      )}
    </WorkPopover>
  );
}
