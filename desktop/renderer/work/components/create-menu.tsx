import type { WorkProject } from '../../../shared/work/types';
import type { AppModel } from '../../app/models/app';
import { t } from '../../locales/work';
import { WorkIcon } from '../../shared/icons/work-icon';
import { WorkExecutorMark } from '../sessions/executor-mark';
import styles from '../work.module.scss';
import menu from './create-menu.module.scss';
import { WorkChoiceList, WorkPopover } from './picker';

type CreateMenuProps = {
  app: AppModel;
  navigate: (action: () => void) => void;
} & (
  | { mode: 'project'; project: WorkProject; delegate: (project: WorkProject) => void }
  | {
      mode: 'all';
      project?: WorkProject;
      goalId: string;
      newProject: (goalId?: string) => void;
    }
);

export function WorkCreateMenu(props: CreateMenuProps) {
  const { app, project, navigate } = props;
  const projectOnly = props.mode === 'project';
  const id = projectOnly ? 'work-project-create' : 'work-create';
  const goalId = projectOnly ? '' : props.goalId;
  const work = app.work;
  const projectId = project?.id || '';
  const open = (action: () => void) => {
    document.getElementById(id)?.hidePopover();
    navigate(action);
  };
  return (
    <WorkPopover
      id={id}
      label={projectOnly ? t('projectCreateTask') : t('newWork')}
      align={projectOnly ? 'end' : 'start'}
      className={`${styles.displayMenu} ${menu.panel}`}
      width={268}
      initialFocus="button"
    >
      <button
        type="button"
        onClick={() =>
          open(() =>
            work.items.createItem(goalId ? { projectId: '', goalIds: [goalId] } : { projectId }),
          )
        }
      >
        <WorkIcon name="task" width="16" />
        {t('newTask')}
      </button>
      {projectOnly ? (
        <button type="button" onClick={() => open(() => props.delegate(props.project))}>
          <WorkIcon name="sparkle" width="16" />
          {t('askBeingToCreateTask')}
        </button>
      ) : (
        <>
          <button type="button" onClick={() => open(() => work.createGoal())}>
            <WorkIcon name="goal" width="16" />
            {t('newGoal')}
          </button>
          <button type="button" onClick={() => open(() => props.newProject(goalId || undefined))}>
            <WorkIcon name="project" width="16" />
            {t('newProject')}
          </button>
        </>
      )}
      {work.snapshot && (
        <section>
          <p>
            {t('agentChat')}
            <span title={project?.directory || project?.name}>
              {project?.name || t('standaloneSession')}
            </span>
          </p>
          <WorkChoiceList
            label={t('agentChat')}
            autoFocus={false}
            busy={work.sending}
            options={work.agents.map((agent) => ({
              value: agent.id,
              label: agent.name,
              icon: <WorkExecutorMark executor={agent.id} />,
              disabled: !work.canExecute(agent.id),
              action: !agent.available
                ? t('notReady')
                : agent.canExecute === false
                  ? t('syncOnly')
                  : work.runs.hasNewDraft(projectId, agent.id)
                    ? t('chatDraft')
                    : undefined,
            }))}
            onSelect={(executor) => open(() => work.startNew(projectId, executor))}
          />
        </section>
      )}
      {!projectOnly && (
        <footer>
          <button type="button" onClick={() => open(() => app.openWorkAgentSettings())}>
            <WorkIcon name="settings" width="16" />
            {t('executorConnections')}
          </button>
        </footer>
      )}
    </WorkPopover>
  );
}
