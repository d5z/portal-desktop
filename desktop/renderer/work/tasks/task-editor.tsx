import { taskDirectory, TaskDirectoryPath } from './task-directory';
import { BeingNotification } from '../components/being-notification';
import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { Dialog } from '../../shared/components/dialog';
import { useLayoutEffect, useRef, type FormEvent } from 'react';
import {
  workDirectoryMode,
  workPriorities,
  type WorkItem,
  type WorkItemFields,
} from '../../../shared/work/domain';
import type { WorkModel } from '../models/work';
import { WorkIcon } from '../../shared/icons/work-icon';
import { WorkButton, WorkIconButton } from '../components/controls';
import { WorkModelPicker } from '../sessions/model-picker';
import { WorkPriorityMark, WorkStageMark } from './stage-mark';
import { WorkFieldPicker } from '../components/picker';
import { WorkTaskLabelPicker } from './task-labels';
import { taskStageChoices } from './task-row';
import type { WorkTaskOperation } from './types';
import styles from '../work.module.scss';

const priorities = Object.keys(workPriorities) as WorkItemFields['priority'][];

export function WorkTaskEditor({
  work,
  editor,
  sceneId,
  busy,
  perform,
  error,
  clearError,
  onCreated,
}: WorkTaskOperation & {
  work: WorkModel;
  editor: NonNullable<WorkModel['itemEditor']>;
  sceneId: string;
  error: string;
  clearError: () => void;
  onCreated?: (item: WorkItem) => void;
}) {
  const editing = editor.fields;
  const creatingItem = !editor.id;
  const items = work.snapshot?.items || [];
  const editedItem = editor.id ? items.find((row) => row.id === editor.id) : undefined;
  const workspaceLocked = !!(editedItem?.workspace || editedItem?.runIds.length);
  const titleInput = useRef<HTMLInputElement>(null);
  const executorInput = useRef<HTMLSelectElement>(null);
  useLayoutEffect(() => {
    (creatingItem ? titleInput : executorInput).current?.focus();
  }, [creatingItem]);

  const closeEditor = () => {
    work.itemEditor = undefined;
    clearError();
    if (editor.originGoal) work.openGoals(editor.originGoal);
    else work.changed();
  };
  const editingGoal = work.goalForProject(editing.projectId);
  const editingAgent = work.executorChoices.find((agent) => agent.id === editing.executor);

  const editingProject = work.projects.find((project) => project.id === editing.projectId);
  const defaultExecutor = editingProject?.rules?.executor;
  const editingProjectDirectory = editingProject?.directory;
  const parentTitle = editing.parentId && items.find((row) => row.id === editing.parentId)?.title;
  const update = (fields: Partial<WorkItemFields>) => {
    work.itemEditor = { ...editor, fields: { ...editing, ...fields } };
    if (editor.draftKey) work.items.storeItemDraft(editor.draftKey, work.itemEditor.fields);
    work.changed();
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    const launch = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'launch';
    const endpoint = work.endpoint;
    void perform(async () => {
      const original = editor.original;
      const changes = original
        ? Object.fromEntries(
            Object.entries(editing).filter(
              ([key, value]) => value !== original[key as keyof WorkItemFields],
            ),
          )
        : editing;
      const saved = await work.saveItem(
        editor.id,
        changes,
        editor.expectedVersion,
        launch ? { sceneId, executor: createExecutor } : undefined,
      );
      if (endpoint === work.endpoint && !launch && creatingItem && !editor.originGoal)
        onCreated?.(saved);
    });
  };
  const createExecutor = editing.executor || defaultExecutor || '';
  const offerLaunch = creatingItem && editing.stage === 'todo' && !!createExecutor;
  const launchIssue = !work.canExecute(createExecutor)
    ? t('executorUnavailable')
    : !sceneId
      ? t('openAConversationFirst')
      : editing.isolated && !editingProjectDirectory
        ? t('worktreeFolderHint')
        : '';
  const executorSelect = (
    <label className={creatingItem ? styles.createExecutor : undefined}>
      {!creatingItem && commonText('executor')}
      <select
        ref={executorInput}
        aria-label={commonText('executor')}
        value={editing.executor && !editingAgent ? '__unavailable' : editing.executor}
        onChange={(event) => update({ executor: event.target.value, modelSelection: null })}
      >
        {editing.executor && !editingAgent && (
          <option value="__unavailable" disabled>
            {work.agents.find((agent) => agent.id === editing.executor)?.name || editing.executor}
            {t('unavailableSuffix')}
          </option>
        )}
        <option value="">
          {defaultExecutor
            ? t('projectDefault', {
                value:
                  work.agents.find((agent) => agent.id === defaultExecutor)?.name ||
                  defaultExecutor,
              })
            : t('chooseExecutor')}
        </option>
        {work.executorChoices.map((agent) => (
          <option key={agent.id} value={agent.id}>
            {agent.name}
          </option>
        ))}
      </select>
    </label>
  );
  const folder = taskDirectory(
    work.snapshot?.workspace,
    editingProjectDirectory,
    editing,
    editedItem,
  );
  const executionFields = (
    <>
      <div className={styles.itemFields}>
        {!creatingItem && executorSelect}
        {editingAgent?.capabilities?.models && (
          <label>
            {t('model')}
            <WorkModelPicker
              key={work.endpoint + ':' + editing.executor}
              endpoint={work.endpoint}
              executor={editing.executor}
              value={editing.modelSelection}
              disabled={busy}
              onChange={(modelSelection) => update({ modelSelection })}
            />
          </label>
        )}
        <label>
          {t('workspace')}
          <select
            aria-label={t('workspace')}
            value={workDirectoryMode(
              editing,
              editingProjectDirectory,
              editedItem?.executionDirectory,
            )}
            disabled={workspaceLocked}
            onChange={(event) =>
              update({
                isolated: event.target.value === 'isolated',
                useWorkDirectory: event.target.value === 'managed',
              })
            }
          >
            {editingProjectDirectory && <option value="shared">{t('sharedProjectFolder')}</option>}
            <option value="managed">{t('taskWorkingFolder')}</option>
            <option value="isolated" disabled={!editingProjectDirectory}>
              {t('separateGitWorktree')}
            </option>
          </select>
          {editing.isolated && <small>{t('worktreeDescription')}</small>}
        </label>
      </div>
      {folder && <TaskDirectoryPath name={folder.label} directory={folder.directory} />}
      {creatingItem && (
        <BeingNotification
          enabled={editing.notifyBeing}
          onChange={(notifyBeing) => update({ notifyBeing })}
        />
      )}
    </>
  );

  return (
    <Dialog
      open
      busy={busy}
      onClose={closeEditor}
      aria-labelledby="work-item-editor-title"
      className={creatingItem ? styles.itemDialog : `${styles.itemDialog} ${styles.standardDialog}`}
    >
      <form
        className={`dialog-form ${styles.itemEditor}`}
        onSubmit={save}
        data-create={creatingItem || undefined}
      >
        <header className="dialog-heading">
          <h2 id="work-item-editor-title">
            {creatingItem && <WorkIcon name="task" width="14" height="14" />}
            {creatingItem ? t('newTask') : t('configureExecutorAndEnvironment')}
          </h2>
          {creatingItem && (
            <WorkIconButton
              icon="close"
              label={t('closeNewTask')}
              nativeTooltip
              disabled={busy}
              onClick={() => {
                work.items.storeItemDraft(editor.draftKey!);
                closeEditor();
              }}
            />
          )}
        </header>
        <div
          className={`dialog-body ${styles.itemEditorBody}`}
          role="region"
          aria-label={t('taskFields')}
          inert={busy}
          tabIndex={creatingItem ? -1 : 0}
        >
          {!creatingItem ? (
            executionFields
          ) : (
            <>
              <div className={styles.taskEssentials}>
                <label className={styles.taskTitle}>
                  <span className={styles.srOnly}>{t('title')}</span>
                  <input
                    ref={titleInput}
                    required
                    maxLength={200}
                    placeholder={t('taskTitle')}
                    value={editing.title}
                    onChange={(event) => update({ title: event.target.value })}
                    onKeyDown={(event) => {
                      if (
                        event.key === 'Enter' &&
                        (event.nativeEvent.isComposing || event.keyCode === 229)
                      )
                        event.preventDefault();
                    }}
                  />
                </label>
                <label className={styles.taskDescription}>
                  <span className={styles.srOnly}>{t('description')}</span>
                  <textarea
                    rows={1}
                    placeholder={t('addADescription')}
                    value={editing.description}
                    onChange={(event) => update({ description: event.target.value })}
                  />
                </label>
              </div>
              {editingGoal && (
                <p className={styles.editorGoal}>{t('goalTitle', { title: editingGoal.title })}</p>
              )}
              {work.goals
                .filter((goal) => editing.goalIds?.includes(goal.id))
                .map((goal) => (
                  <p className={styles.editorGoal} key={goal.id}>
                    {t('directlyLinkedGoalTitle', { title: goal.title })}
                  </p>
                ))}
              {editing.parentId && (
                <p className={styles.editorGoal}>{t('parentTaskValue', { value: parentTitle })}</p>
              )}
              <div className={styles.taskChips} role="group" aria-label={t('commonProperties')}>
                <WorkFieldPicker
                  className={styles.taskChip}
                  width={168}
                  label={commonText('status')}
                  value={editing.stage}
                  disabled={editedItem?.stageLocked}
                  options={taskStageChoices(editing)}
                  onChange={(stage) => update({ stage })}
                >
                  <WorkStageMark stage={editing.stage} />
                </WorkFieldPicker>
                <WorkFieldPicker
                  className={styles.taskChip}
                  label={t('project')}
                  value={editing.projectId}
                  disabled={!!editing.parentId}
                  searchLabel={t('searchProjects')}
                  options={[
                    { value: '', label: t('unassigned') },
                    ...work.projects.map((row) => ({ value: row.id, label: row.name })),
                  ]}
                  onChange={(projectId) => update({ projectId })}
                >
                  <WorkIcon name="project" width="14" height="14" />
                </WorkFieldPicker>
                {executorSelect}
                <WorkFieldPicker
                  className={styles.taskChip}
                  width={168}
                  label={t('priority')}
                  value={editing.priority}
                  options={priorities.map((value) => ({
                    value,
                    label:
                      value === 'none'
                        ? t('priority')
                        : t('priorityLabel', { value: workPriorities[value] }),
                  }))}
                  onChange={(priority) => update({ priority })}
                >
                  <WorkPriorityMark priority={editing.priority} />
                </WorkFieldPicker>
                <WorkTaskLabelPicker
                  className={styles.taskChip}
                  label={t('labels')}
                  items={items}
                  labels={editing.labels}
                  onSelect={(_name, labels) => update({ labels })}
                />
              </div>
              <details className={styles.taskExtraFields} open={editing.dueDate ? true : undefined}>
                <summary>
                  {t('moreProperties')}
                  <WorkIcon name="chevron-right" width="14" height="14" />
                </summary>
                <div className={`${styles.itemFields} ${styles.taskScheduling}`}>
                  <label>
                    {t('dueDate')}
                    <input
                      type="date"
                      value={editing.dueDate}
                      onChange={(event) => update({ dueDate: event.target.value })}
                    />
                  </label>
                  <div className={styles.taskParentField}>
                    {t('parentTask')}
                    <WorkFieldPicker
                      className={styles.taskChip}
                      label={t('parentTask')}
                      value={editing.parentId}
                      searchLabel={t('searchParentTasks')}
                      options={[
                        { value: '', label: t('none') },
                        ...items
                          .filter((row) => row.projectId === editing.projectId)
                          .map((row) => ({ value: row.id, label: row.title })),
                      ]}
                      onChange={(parentId) => update({ parentId })}
                    />
                  </div>
                </div>
                <details
                  className={styles.taskRequirements}
                  open={
                    !!(editing.specification || editing.acceptanceCriteria?.some(Boolean)) ||
                    undefined
                  }
                >
                  <summary>
                    {t('requirementsAndAcceptanceCriteria')}
                    <WorkIcon name="chevron-right" width="14" height="14" />
                  </summary>
                  <div className={styles.itemFields}>
                    <label>
                      {t('requirements')}
                      <textarea
                        className={styles.textField}
                        aria-label={t('requirements')}
                        rows={3}
                        value={editing.specification || ''}
                        onChange={(event) => update({ specification: event.target.value })}
                      />
                    </label>
                    <label>
                      {t('acceptanceCriteria')}
                      <textarea
                        className={styles.textField}
                        aria-label={t('acceptanceCriteria')}
                        rows={3}
                        placeholder={t('onePerLine')}
                        value={editing.acceptanceCriteria?.join('\n') || ''}
                        onChange={(event) =>
                          update({ acceptanceCriteria: event.target.value.split('\n') })
                        }
                      />
                    </label>
                  </div>
                </details>
                <section
                  className={styles.taskExecution}
                  aria-labelledby="work-item-execution-title"
                >
                  <h3 id="work-item-execution-title">{t('runSettings')}</h3>
                  {executionFields}
                </section>
              </details>
            </>
          )}
        </div>
        <footer className="dialog-footer">
          {error && (
            <p role="alert" className={styles.itemError}>
              {error}
            </p>
          )}
          <div className={styles.itemActions}>
            {creatingItem && (
              <WorkButton
                className={styles.keepTaskDraft}
                disabled={busy}
                title={t('saveDraftHint')}
                onClick={() => {
                  clearError();
                  work.items.keepItemDraft();
                }}
              >
                {t('saveDraft')}
              </WorkButton>
            )}
            <WorkButton
              disabled={busy}
              onClick={() => {
                if (creatingItem) work.items.storeItemDraft(editor.draftKey!);
                closeEditor();
              }}
            >
              {commonText('cancel')}
            </WorkButton>
            <WorkButton
              type="submit"
              variant={offerLaunch ? 'secondary' : 'primary'}
              icon={creatingItem ? 'add' : 'edit'}
              pending={busy}
              disabled={!editing.title.trim()}
              disabledReason={t('enterATaskTitle')}
            >
              {creatingItem ? t('createTask') : t('saveChanges')}
              {creatingItem && <kbd aria-hidden="true">↵</kbd>}
            </WorkButton>
            {offerLaunch && (
              <WorkButton
                type="submit"
                value="launch"
                variant="primary"
                icon="play"
                disabled={busy || !editing.title.trim() || !!launchIssue}
                disabledReason={launchIssue || t('enterATaskTitle')}
              >
                {t('createAndStart')}
              </WorkButton>
            )}
          </div>
        </footer>
      </form>
    </Dialog>
  );
}
