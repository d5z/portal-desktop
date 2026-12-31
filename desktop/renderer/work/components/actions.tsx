import { localized } from '../../../shared/i18n';
import type { useSidebarLayout } from './sidebar';
import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { isContextMenuShortcut, shortcutAria, shortcuts } from '../../shared/shortcuts';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import type { AppModel } from '../../app/models/app';
import { type SceneTask } from '../../../shared/subagent/tasks';
import type { WorkProject } from '../../../shared/work/types';
import {
  workReviewExecution,
  workRunScene,
  type WorkGoal,
  type WorkItem,
} from '../../../shared/work/domain';
import { beingTaskActions, workSessionStages } from '../../../shared/work/view';
import { useMenuDismiss } from '../../shared/hooks/use-menu-dismiss';
import { dropdownMenuPopover } from '../../shared/components/animate-ui/dropdown-menu-motion';
import { positionActionMenu } from '../../shared/lib/action-menu-position';
import { WorkIcon } from '../../shared/icons/work-icon';
import { Dialog } from '../../shared/components/dialog';
import { workDraftLink } from '../../shared/lib/navigation';
import { WorkButton } from './controls';
import popoverStyles from './picker.module.scss';
import { WorkProjectEditor } from '../projects/project-editor';
import { sessionDiscussion } from '../models/session-history';
import { canCompleteTask } from '../tasks/task-document';
import { revealRunSettings } from '../tasks/reveal-run-settings';
import type { WorkTaskMenuAction } from '../tasks/task-row';
import styles from '../work.module.scss';

export type WorkMenuAction = WorkTaskMenuAction & {
  danger?: boolean;
  group?: 'open' | 'edit' | 'organize' | 'copy' | 'delete';
};
function deleteCopy(label: string, detail: string) {
  return {
    title: t('deleteObject', { label }),
    description: (title: string, value: string) => t('deleteDescription', { title, value, detail }),
    confirm: t('confirmDelete'),
    icon: 'delete' as const,
  };
}
const confirmationCopy = localized(() => ({
  project: deleteCopy(t('project'), t('retainFiles')),
  goal: deleteCopy(commonText('goal'), t('retainFiles')),
  item: deleteCopy(commonText('task'), t('deleteTaskDetails')),
  importedTask: {
    title: t('removeImportedSessionTitle'),
    description: (title: string) => t('removeImportedSessionDetails', { title }),
    confirm: t('removeSession'),
    icon: 'close' as const,
  },
}));
type DeleteKind = keyof ReturnType<typeof confirmationCopy>;

export function useWorkActions(
  app: AppModel,
  navigation: ReturnType<typeof useSidebarLayout>,
  {
    focusComposer,
    collectionHeading,
    peeking,
    clearPeek,
    rowRuns,
    openProjectSettings,
  }: {
    focusComposer(): void;
    collectionHeading: boolean;
    peeking: boolean;
    clearPeek(): void;
    rowRuns: ReadonlyMap<string, SceneTask>;
    openProjectSettings(projectId: string): void;
  },
) {
  const { headingRef, savedViewClickTimer, navigateSidebar } = navigation;
  const work = app.work;
  const endpoint = app.snapshot?.settings.endpoint || '';
  const project = work.project;
  const allThreads = work.threads;
  const [editTaskProperty, setEditTaskProperty] = useState<{
    itemId: string;
    field: 'goals' | 'projectId';
  }>();
  const [projectInspector, setProjectInspector] = useState<{ projectId: string; open: boolean }>();
  const [renamingProject, setRenamingProject] = useState<{
    endpoint: string;
    project: WorkProject;
  }>();
  const inspectorOpen =
    !!project && projectInspector?.projectId === project.id && projectInspector.open;
  const attachProjectDirectory = (id: string) =>
    void work.attachProjectDirectory(app.api, id).catch(app.toastError);
  const menuRef = useRef<HTMLDivElement>(null);
  const [contextMenu, setContextMenu] = useState<{
    menuId?: string;
    label: string;
    title: string;
    groups: WorkMenuAction[][];
    opener: HTMLButtonElement;
    point?: { x: number; y: number };
    openerBounds: DOMRect;
  }>();
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const [deleting, setDeleting] = useState<{
    kind: DeleteKind;
    id: string;
    title: string;
    endpoint: string;
    removeRelated: boolean;
  }>();
  const confirmation = deleting && confirmationCopy()[deleting.kind];
  const linkedProjects =
    deleting?.kind === 'goal'
      ? work.projects.filter((project) => project.goalId === deleting.id)
      : [];
  const relatedProjectIds = new Set(
    deleting?.kind === 'project' ? [deleting.id] : linkedProjects.map((project) => project.id),
  );
  const relatedTaskCount = relatedProjectIds.size
    ? work.snapshot?.items?.filter((item) => relatedProjectIds.has(item.projectId)).length || 0
    : 0;
  const deleteOption = linkedProjects.length
    ? t('alsoDeleteLinkedProjectsAndTasks')
    : relatedTaskCount
      ? t('alsoDeleteTasksInThisProject')
      : '';
  const deleteImpact = linkedProjects.length
    ? deleting?.removeRelated
      ? t('deleteRelatedProjects', { length: linkedProjects.length, relatedTaskCount })
      : t('unlinkRelatedProjects', { length: linkedProjects.length })
    : relatedTaskCount &&
      (deleting?.removeRelated
        ? t('deleteRelatedTasks', { relatedTaskCount })
        : t('unassignRelatedTasks', { relatedTaskCount }));
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  useMenuDismiss(
    contextMenuOpen,
    menuRef,
    () => setContextMenuOpen(false),
    (event) => {
      if (
        contextMenu &&
        event.target instanceof Node &&
        event.target.contains(contextMenu.opener)
      ) {
        // Scrolling the button into view can deliver a scroll event after the click.
        const { x, y } = contextMenu.opener.getBoundingClientRect();
        if (x !== contextMenu.openerBounds.x || y !== contextMenu.openerBounds.y)
          setContextMenuOpen(false);
      }
    },
  );
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu || !contextMenu) return;
    if (!contextMenuOpen) {
      if (menu.matches(':popover-open')) menu.hidePopover();
      return;
    }
    if (!menu.matches(':popover-open')) menu.showPopover();
    delete menu.dataset.columns;
    if (menu.offsetHeight > innerHeight - 16) menu.dataset.columns = '';
    positionActionMenu(contextMenu.opener, menu, contextMenu.point);
    const focus = contextMenu.point ? menu : (menu.querySelector('button') ?? menu);
    focus.focus({ preventScroll: true });
  }, [contextMenu, contextMenuOpen]);
  const menuProps = (
    label: string,
    title: string,
    actions: () => WorkMenuAction[],
    menuId?: string,
  ) => {
    const open = (event: MouseEvent<HTMLButtonElement> | KeyboardEvent<HTMLButtonElement>) => {
      window.clearTimeout(savedViewClickTimer.current);
      event.preventDefault();
      event.stopPropagation();
      const opener = event.currentTarget;
      const point =
        event.type === 'contextmenu' &&
        'clientX' in event &&
        (event.clientX !== 0 || event.clientY !== 0)
          ? { x: event.clientX, y: event.clientY }
          : undefined;
      const groups: WorkMenuAction[][] = [];
      for (const action of actions()) {
        const group = groups.at(-1);
        if (group && group[0].group === action.group && group[0].danger === action.danger)
          group.push(action);
        else groups.push([action]);
      }
      setContextMenu({
        menuId,
        label,
        title,
        groups,
        opener,
        point,
        openerBounds: opener.getBoundingClientRect(),
      });
      setContextMenuOpen(true);
    };
    return {
      'aria-haspopup': 'menu' as const,
      'aria-keyshortcuts': shortcutAria(shortcuts().context.keys),
      onContextMenu: open,
      onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
        if (isContextMenuShortcut(event.nativeEvent)) open(event);
      },
    };
  };
  const copy = (value: string, label: string) =>
    void app.run(async () => {
      await app.api.copyText(value);
      app.toast(t('copied', { label }), true);
    });
  const confirmDelete = (kind: DeleteKind, id: string, title: string) => {
    setDeleteError('');
    setDeleting({ kind, id, title, endpoint, removeRelated: false });
  };
  const projectMenuProps = (
    project: WorkProject,
    fromSidebar = false,
    extra: WorkTaskMenuAction[] = [],
  ) =>
    menuProps(
      t('projectActions'),
      project.name,
      () => {
        const open = () => work.selectProject(project.id);
        const actions: WorkMenuAction[] = [
          {
            label: t('openProject'),
            icon: project.id === 'unassigned' ? 'task' : 'project',
            run: () => navigateSidebar(open),
          },
        ];
        if (fromSidebar && project.id !== 'unassigned') {
          const current =
            collectionHeading &&
            !work.projectOverview &&
            !work.views.active &&
            !work.views.draft &&
            work.projectId === project.id;
          const showInspector = !(current && inspectorOpen && !peeking);
          actions.push(
            {
              label: t('projectOverview'),
              icon: 'project',
              run: () => navigateSidebar(() => work.openProject(project.id)),
            },
            {
              label: showInspector ? t('showProjectInspector') : t('closeProjectInspector'),
              icon: 'panel-left',
              run: () =>
                navigateSidebar(() => {
                  if (!current || peeking) work.selectProject(project.id);
                  setProjectInspector({ projectId: project.id, open: showInspector });
                }),
            },
          );
        }
        if (fromSidebar) {
          actions.push({
            label: t('askBeingToPlan'),
            icon: 'conversation',
            run: () => void delegate(project),
          });
          if (project.id === 'unassigned')
            actions.push({
              label: t('runHistory'),
              icon: 'time',
              run: () => navigateSidebar(() => work.openProjectPanel('sessions', project.id)),
            });
          else
            actions.push({
              label: t('projectRunSettings'),
              icon: 'workflow',
              run: () => navigateSidebar(() => openProjectSettings(project.id)),
            });
        }
        actions.push(...extra);
        if (project.directory)
          actions.push({
            label: t('copyProjectPath'),
            icon: 'copy',
            run: () => copy(project.directory, t('projectPath')),
          });
        else if (project.id !== 'unassigned')
          actions.push({
            label: t('linkFolder'),
            icon: 'folder',
            run: () => attachProjectDirectory(project.id),
          });
        if (project.id !== 'unassigned')
          actions.push({
            label: t('renameProject'),
            icon: 'edit',
            run: () => setRenamingProject({ endpoint, project }),
          });
        if (project.id !== 'unassigned')
          actions.push({
            label: t('deleteProject'),
            icon: 'delete',
            danger: true,
            run: () => confirmDelete('project', project.id, project.name),
          });
        return actions;
      },
      'project:' + project.id,
    );
  const goalMenuProps = (goal: WorkGoal) =>
    menuProps(t('goalActions'), goal.title, () => [
      { label: t('openGoal'), icon: 'goal', run: () => work.openGoals(goal.id) },
      { label: t('editGoal'), icon: 'edit', run: () => work.editGoal(goal) },
      {
        label: t('deleteGoal'),
        icon: 'delete',
        danger: true,
        run: () => confirmDelete('goal', goal.id, goal.title),
      },
    ]);
  const taskMenuProps = (item: WorkItem, actions: WorkTaskMenuAction[] = []) =>
    menuProps(t('taskActions'), item.title, () => {
      const open = () =>
        navigateSidebar(() => {
          clearPeek();
          work.select(item.id);
        });
      const property = (field: 'goals' | 'projectId') => {
        open();
        setEditTaskProperty({ itemId: item.id, field });
      };
      const rows: WorkMenuAction[] = [
        {
          label:
            item.stage === 'blocked' && !item.inputRequest
              ? beingTaskActions().blocked.label
              : t('discussWithBeing'),
          icon: 'conversation',
          group: 'open',
          run: () => void app.run(() => discussItem(item)),
        },
      ];
      const runId = item.activeRun?.taskId || item.runIds.at(-1);
      const run = runId
        ? (work.snapshot?.tasks.find((task) => task.id === runId) ??
          allThreads.find((thread) => thread.id === runId)?.tasks[0])
        : undefined;
      if (run && !run.nativeOpen?.target)
        rows.push({
          label: t('openRunConversation'),
          icon: 'conversation',
          group: 'open',
          run: () => navigateSidebar(() => work.select(run.id)),
        });
      if (item.runIds.length)
        rows.push({
          label: t('viewTaskSessions'),
          icon: 'time',
          group: 'open',
          run: () => navigateSidebar(() => work.openTaskSessions(item)),
        });
      if (run?.nativeOpen)
        rows.push({
          label: run.nativeOpen.label,
          icon: run.nativeOpen.target ? 'conversation' : 'open',
          group: 'open',
          run: () => void app.run(() => work.openNativeSession(run.id)),
        });
      rows.push({
        label: t('advancedRunSettings'),
        icon: 'settings',
        group: 'open',
        run: () => {
          if (work.itemId !== item.id || work.selectedId) open();
          revealRunSettings(work);
        },
      });
      const reopen = item.stage === 'done' || item.stage === 'cancelled';
      const restoreArchive = item.stage === 'cancelled' && item.executions?.at(-1)?.deliveryError;
      if (reopen || canCompleteTask(item, work.snapshot?.items ?? []))
        rows.push({
          label: reopen ? t('reopenTask') : t('completeTask'),
          icon: reopen ? 'refresh' : 'check',
          group: 'edit',
          run: () =>
            void app.run(() =>
              work.moveItems(
                [item.id],
                restoreArchive ? 'delivery_failed' : reopen ? 'todo' : 'done',
              ),
            ),
        });
      rows.push({
        label: t('editTaskRequirements'),
        icon: 'edit',
        group: 'edit',
        run: () => {
          open();
          work.items.editTaskRequirements(item);
          requestAnimationFrame(() => {
            if (work.itemId === item.id)
              document
                .querySelector<HTMLElement>('#work-item-details [data-current-requirements]')
                ?.focus();
          });
        },
      });
      if (!item.projectId && !item.parentId && !item.workspace && work.projects.length)
        rows.push({
          label: t('assignToProject'),
          icon: 'project',
          group: 'organize',
          run: () => property('projectId'),
        });
      if (work.goals.length)
        rows.push({
          label: t('linkGoal'),
          icon: 'goal',
          group: 'organize',
          run: () => property('goals'),
        });
      rows.push(
        ...actions.map((action) => ({ ...action, group: 'organize' as const })),
        {
          label: t('copyTaskId'),
          icon: 'copy',
          group: 'copy',
          run: () => copy(item.id, t('taskId')),
        },
        {
          label: t('deleteTask'),
          icon: 'delete',
          group: 'delete',
          danger: true,
          run: () => confirmDelete('item', item.id, item.title),
        },
      );
      return rows;
    });
  function trackAction(id: string): WorkMenuAction[] {
    const latest = rowRuns.get(id);
    if (
      latest?.status !== 'done' ||
      latest.historyOnly ||
      work.snapshot?.items?.some((item) => item.runIds.includes(id)) ||
      work.snapshot?.removedItemRunIds?.includes(id) ||
      work.snapshot?.hiddenProjectSessionIds?.includes(id)
    )
      return [];
    return [
      {
        label: t('trackSession'),
        icon: 'task',
        run: () => {
          if (endpoint === work.endpoint) void app.run(() => work.trackSession(id, latest));
        },
      },
    ];
  }
  function removeImportedSessionAction(id: string, title: string): WorkMenuAction[] {
    if (!work.snapshot?.importedTaskIds?.includes(id)) return [];
    return [
      {
        label: t('removeImportedSession'),
        icon: 'close',
        danger: true,
        run: () => confirmDelete('importedTask', id, title),
      },
    ];
  }
  const sessionMenuProps = (id: string, title: string, fromProject = false) =>
    menuProps(
      t('sessionActions'),
      title,
      () => {
        const run = rowRuns.get(id);
        const executor = run?.runtimeExecutor || run?.executor || 'internal';
        const agent =
          fromProject && run && !run.historyOnly && work.canExecute(executor)
            ? work.agents.find((entry) => entry.id === executor)
            : undefined;
        const actions: WorkMenuAction[] = [
          {
            label: agent ? t('resumeAgentChat', { name: agent.name }) : t('openRunHistory'),
            icon: agent ? 'conversation' : 'open',
            run: () => {
              const alreadyOpen = work.selected?.id === id;
              navigateSidebar(() => work.select(id));
              if (agent && alreadyOpen) focusComposer();
            },
          },
        ];
        actions.push(...trackAction(id));
        if (run && workSessionStages[run.status] === 'blocked')
          actions.push({
            label: beingTaskActions().blocked.label,
            icon: 'conversation',
            run: () => void app.run(() => discussSession(title, run)),
          });
        actions.push(
          {
            label: t('copyLink'),
            icon: 'copy',
            run: () => copy(`beings://work/${id}`, t('sessionLink')),
          },
          { label: t('copySessionId'), icon: 'copy', run: () => copy(id, t('sessionId')) },
          ...removeImportedSessionAction(id, title),
        );
        return actions;
      },
      'session:' + id,
    );

  async function deleteEntry() {
    if (!deleting || deleting.endpoint !== endpoint || deleteBusy) return;
    setDeleteBusy(true);
    setDeleteError('');
    try {
      await work.deleteEntry(deleting.kind, deleting.id, !!deleteOption && deleting.removeRelated);
      setDeleting(undefined);
      if (deleting.kind === 'importedTask' && deleting.endpoint === work.endpoint)
        app.toast(t('sessionRemoved'));
      requestAnimationFrame(() => headingRef.current?.focus({ preventScroll: true }));
    } catch (error) {
      setDeleteError((error as Error).message);
    } finally {
      setDeleteBusy(false);
    }
  }
  useEffect(() => {
    if (editTaskProperty && editTaskProperty.itemId !== work.itemId) setEditTaskProperty(undefined);
  }, [editTaskProperty, work.itemId]);
  const delegate = (target?: WorkProject) =>
    app.run(() =>
      app.draftWorkMessage(
        target?.id === 'unassigned'
          ? t('standaloneTaskDraft')
          : target
            ? t('projectTaskDraft', {
                value: workDraftLink(target.name, target.id, { kind: 'project' }),
              })
            : t('createTaskDraft'),
      ),
    );
  const discussSession = (title: string, run: SceneTask) =>
    app.draftWorkMessage(sessionDiscussion(title, run, work.snapshot?.items ?? []), run.sceneId);
  const discussItem = (item: WorkItem) => {
    const { stage } = item;
    const { draft } = beingTaskActions()[stage];
    const execution =
      stage === 'review' || stage === 'done' ? workReviewExecution(item) : item.executions?.at(-1);
    const runId =
      (stage === 'in_progress' ? item.activeRun?.taskId : undefined) ||
      execution?.taskId ||
      item.runIds.at(-1);
    const origin =
      work.snapshot?.tasks.find((task) => task.id === runId)?.sceneId ||
      work.snapshot?.results?.entries.find((result) => result.id === execution?.resultId)
        ?.sceneId ||
      workRunScene(item, runId);
    if (item.inputRequest) {
      return app.draftWorkMessage(
        [
          t('discussInput', { task: workDraftLink(item.title, item.id) }),
          ...item.inputRequest.questions.map(({ prompt, options }) =>
            [prompt, ...options].join('\n'),
          ),
        ].join('\n\n'),
        origin,
      );
    }
    if (stage === 'todo') {
      const previous = item.runIds.at(-1);
      const requestId = previous
        ? 'after-' + previous.slice(-70).replace(/[^a-zA-Z0-9-]/g, '-')
        : 'initial';
      return app.draftWorkMessage(
        draft(workDraftLink(item.title, item.id, { kind: 'run', value: requestId })),
        origin,
      );
    }
    return app.draftWorkMessage(
      draft(workDraftLink(item.title, item.id, { kind: 'stage', value: stage }), item.reason),
      origin,
    );
  };
  useEffect(() => {
    setEditTaskProperty(undefined);
    setProjectInspector(undefined);
    setContextMenu(undefined);
    setContextMenuOpen(false);
    setDeleting(undefined);
    setRenamingProject(undefined);
  }, [endpoint]);
  const dialogs = (
    <>
      {' '}
      {renamingProject?.endpoint === endpoint && (
        <WorkProjectEditor
          key={renamingProject.project.id}
          initialName={renamingProject.project.name}
          rename={(name) => work.renameProject(renamingProject.project.id, name)}
          close={() => setRenamingProject(undefined)}
        />
      )}
      {contextMenu && (
        <div
          ref={menuRef}
          className={popoverStyles.surface + ' ' + styles.contextMenu}
          popover="manual"
          {...dropdownMenuPopover}
          role="menu"
          aria-label={contextMenu.label}
          aria-description={contextMenu.title}
          tabIndex={-1}
          onContextMenu={(event) => event.preventDefault()}
          onKeyDown={(event) => {
            if (!event.currentTarget.matches(':popover-open')) return;
            if (event.key === 'Escape' || event.key === 'Tab') {
              event.preventDefault();
              event.stopPropagation();
              setContextMenuOpen(false);
              contextMenu.opener.focus({ preventScroll: true });
              return;
            }
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            event.stopPropagation();
            const buttons = Array.from(
              event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'),
            );
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
            const next =
              event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? buttons.length - 1
                  : event.key === 'ArrowUp'
                    ? index > 0
                      ? index - 1
                      : buttons.length - 1
                    : (index + 1) % buttons.length;
            buttons[next]?.focus({ preventScroll: true });
          }}
        >
          {contextMenu.groups.map((group, index) => (
            <div
              className={styles.contextMenuGroup}
              key={group[0].label}
              role="group"
              data-menu-break={index > 0 || undefined}
            >
              {index > 0 && <hr role="separator" />}
              {group.map((action) => (
                <button
                  key={action.label}
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  data-danger={action.danger || undefined}
                  onClick={() => {
                    contextMenu.opener.focus({ preventScroll: true });
                    setContextMenuOpen(false);
                    action.run();
                  }}
                >
                  <WorkIcon name={action.icon} width="16" height="16" />
                  <span>{action.label}</span>
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
      <Dialog
        className={`utility-dialog ${styles.deleteDialog}`}
        open={!!deleting && deleting.endpoint === endpoint}
        busy={deleteBusy}
        aria-labelledby="work-delete-title"
        aria-describedby="work-delete-description"
        onClose={() => setDeleting(undefined)}
      >
        <h2 id="work-delete-title">{confirmation?.title}</h2>
        <p id="work-delete-description" className="utility-subtitle">
          {deleting && confirmation?.description(deleting.title, deleteImpact || '')}
        </p>
        {deleteOption && (
          <label className={styles.deleteOption}>
            <input
              type="checkbox"
              checked={deleting?.removeRelated}
              disabled={deleteBusy}
              onChange={(event) => {
                if (deleting) setDeleting({ ...deleting, removeRelated: event.target.checked });
              }}
            />
            {deleteOption}
          </label>
        )}
        {deleting?.kind === 'item' &&
          work.snapshot?.items?.some((row) => row.parentId === deleting.id) && (
            <p className="utility-subtitle">{t('subtasksWillMoveUpOneLevel')}</p>
          )}
        {deleteError && (
          <p className={styles.itemError} role="alert">
            {deleteError}
          </p>
        )}
        <div className={styles.deleteActions}>
          <WorkButton
            variant="secondary"
            autoFocus
            disabled={deleteBusy}
            onClick={() => setDeleting(undefined)}
          >
            {commonText('cancel')}
          </WorkButton>
          <WorkButton
            variant="destructive"
            icon={confirmation?.icon}
            pending={deleteBusy}
            onClick={() => void deleteEntry()}
          >
            {confirmation?.confirm}
          </WorkButton>
        </div>
      </Dialog>
    </>
  );
  return {
    menuProps,
    projectMenuProps,
    goalMenuProps,
    taskMenuProps,
    sessionMenuProps,
    trackAction,
    openMenuId: contextMenuOpen ? contextMenu?.menuId : undefined,
    dialogs,
    removeImportedSessionAction,
    copy,
    attachProjectDirectory,
    delegate,
    discussItem,
    discussSession,
    editTaskProperty,
    inspectorOpen,
    setProjectInspector,
  };
}
