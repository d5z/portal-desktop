import type { WorkAgentDescriptor } from '../../../shared/work/executor';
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
  const choices = work.newSessionChoices;
  const heading = t('agentChat');
  const chatAction = (agent: WorkAgentDescriptor) => {
    if (work.runs.hasNewDraft(projectId, agent.id)) return t('chatDraft');
    if (agent.defaultAgent) return t('default');
  };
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
      {choices.length > 0 && (
        <section>
          <p>
            {heading}
            <span title={project?.directory || project?.name}>
              {project?.name || t('standaloneSession')}
            </span>
          </p>
          <WorkChoiceList
            label={heading}
            autoFocus={false}
            busy={work.sending}
            options={choices.map((agent) => ({
              value: agent.id,
              label: agent.name,
              icon: <WorkExecutorMark executor={agent.id} />,
              action: chatAction(agent),
            }))}
            onSelect={(value) => open(() => work.startNew(projectId, value))}
          />
        </section>
      )}
      {(!projectOnly || !choices.length) && (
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
