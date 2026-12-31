import { localized } from '../../../shared/i18n';
import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { workItemSignal, workStages, type WorkItem } from '../../../shared/work/domain';
import type { SceneTask } from '../../../shared/subagent/tasks';
import { WorkIcon } from '../../shared/icons/work-icon';
import type { PlaceTarget } from '../../shared/lib/navigation';
import { ChatMessageMarkdown } from '../../shared/components/markdown';
import { workStatus } from '../../../shared/work/view';
import type { TaskDetailSection, WorkModel } from '../models/work';
import type { TaskTextField } from '../models/items';
import { WorkChoiceList, WorkPopover } from '../components/picker';
import { WorkMaterialEditor } from '../components/artifacts';
import { WorkCompletion, WorkStageMark } from './stage-mark';
import { WorkDescription } from '../components/description';
import { WorkButton, WorkIconButton } from '../components/controls';
import { WorkExecutorMark } from '../sessions/executor-mark';
import { WorkArtifactFile } from '../../shared/components/work-artifact-file';
import { LocalFileDirectory } from '../../shared/components/local-file-link';
import { cleanContent } from '../../shared/lib/clean-content';
import { WorkResultBody, workResultRows } from '../components/results';
import styles from '../components/item-details.module.scss';
import workStyles from '../work.module.scss';

export function revealWorkTaskSection(
  work: WorkModel,
  section: TaskDetailSection,
  focus = 'summary, h3 button',
) {
  const view = work.viewKey;
  work.setTaskDetailSection(section);
  requestAnimationFrame(() => {
    if (work.viewKey !== view) return;
    const region = document.querySelector<HTMLElement>(
      `#work-item-details [data-task-section="${section}"]`,
    );
    const history = region?.closest<HTMLDetailsElement>('[data-task-history]');
    if (history) history.open = true;
    region?.scrollIntoView({ block: 'nearest' });
    region?.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
  });
}

export function canCompleteTask(item: WorkItem, items: WorkItem[]) {
  return (
    !item.runIds.length &&
    item.stage !== 'done' &&
    item.stage !== 'cancelled' &&
    !workItemSignal(item, items)
  );
}

export function WorkTaskDocument({
  item,
  work,
  onPlace,
  complete,
  busy,
  titleAction,
  properties,
  decision,
  delivery,
  actions,
}: {
  item: WorkItem;
  work: WorkModel;
  onPlace: (target: PlaceTarget) => void;
  complete: () => void;
  busy: boolean;
  titleAction?: ReactNode;
  properties?: ReactNode;
  decision?: ReactNode;
  delivery?: ReactNode;
  actions?: ReactNode;
}) {
  const canComplete = canCompleteTask(item, work.snapshot?.items ?? []);
  return (
    <>
      <header className={styles.documentHeader}>
        {canComplete && (
          <WorkCompletion
            stage={item.stage}
            className={styles.completion}
            label={t('markComplete')}
            action={{ disabled: busy, onClick: complete }}
          />
        )}
        <TaskDocumentField item={item} work={work} field="title" busy={busy} />
        {titleAction}
      </header>
      <div className={styles.document}>
        {properties}
        {decision}
        {delivery}
        {actions}
        <TaskDocumentField
          item={item}
          work={work}
          field="description"
          busy={busy}
          onPlace={onPlace}
        />
      </div>
    </>
  );
}

export function WorkSessionTaskDocument({
  item,
  run,
  work,
  titleAction,
  onPlace,
}: {
  item: WorkItem;
  run: SceneTask;
  work: WorkModel;
  titleAction?: ReactNode;
  onPlace: (target: PlaceTarget) => void;
}) {
  const delivery =
    run.status === 'done'
      ? workResultRows(work, item.projectId || undefined).rows.find(
          (row) =>
            row.taskId === run.id &&
            (run.latestTurnId
              ? row.id === run.latestTurnId
              : row.id === run.id || row.at === run.endedAt),
        )
      : undefined;
  const indexedSummary = cleanContent(delivery?.result?.summary || run.resultPreview || '').trim();
  const readResult = run.status === 'done' && !indexedSummary && !delivery?.files.length;
  const resultKey = JSON.stringify([run.id, run.latestTurnId, run.turns, run.endedAt]);
  const [result, setResult] = useState<{ key: string; text?: string; failed?: boolean }>();
  useEffect(() => {
    if (!readResult || result?.key === resultKey) return;
    let active = true;
    void work.readRunResult(run).then(
      (text) => {
        if (active) setResult({ key: resultKey, text: cleanContent(text).trim() });
      },
      () => {
        if (active) setResult({ key: resultKey, failed: true });
      },
    );
    return () => {
      active = false;
    };
  }, [readResult, result?.key, resultKey, run, work]);
  const summary = indexedSummary || (readResult && result?.key === resultKey ? result.text : '');
  const resultLabel = delivery || run.status === 'done' ? t('results') : t('progress');
  const description = cleanContent(item.description).trim();
  const directory =
    delivery?.result?.workdir ||
    run.workdir ||
    work.projects.find((project) => project.id === item.projectId)?.directory;
  return (
    <LocalFileDirectory.Provider value={directory}>
      <div className={styles.document}>
        <header className={styles.documentHeader}>
          <h2 className={styles.documentTitle}>{item.title}</h2>
          {titleAction}
          <div className={styles.sessionTaskProperties}>
            <span className={styles.documentStage} data-value={item.stage}>
              <WorkStageMark stage={item.stage} />
              {workStages[item.stage]}
            </span>
            <WorkExecutorMark
              executor={run.runtimeExecutor || run.executor || 'internal'}
              showName
            />
            <WorkButton
              compact
              variant="secondary"
              icon="open"
              onClick={() => work.select(item.id)}
            >
              {t('viewRun')}
            </WorkButton>
          </div>
        </header>
        {item.stage === 'blocked' && (
          <section className={styles.taskDecision} aria-label={t('blocker')}>
            <h3>{t('blocker')}</h3>
            <div className={styles.blocked}>
              <p>
                <WorkIcon name="error" width="14" height="14" />
                {run.error || workStatus[run.status]}
              </p>
            </div>
          </section>
        )}
        {(readResult || summary || !!delivery?.files.length) && (
          <section className={workStyles.itemPlan} aria-label={resultLabel}>
            <header>
              <h3>{resultLabel}</h3>
            </header>
            <div className={workStyles.latestDelivery}>
              {!!delivery?.files.length && (
                <ul className={workStyles.deliveryFiles}>
                  {delivery.files.map((file) => (
                    <li key={file.source || file.path}>
                      <WorkArtifactFile file={file} historical={delivery.historical} />
                    </li>
                  ))}
                </ul>
              )}
              {summary ? (
                <WorkResultBody
                  delivery={delivery}
                  content={summary}
                  className={styles.documentText}
                  onPlace={onPlace}
                />
              ) : (
                readResult && (
                  <p className={workStyles.hint} role="status">
                    {result?.key !== resultKey
                      ? t('loadingResults')
                      : result.failed
                        ? t('resultsUnavailable')
                        : t('noResultsToShowYet')}
                  </p>
                )
              )}
            </div>
          </section>
        )}
        {description && description !== item.title && (
          <section className={styles.documentBody} aria-label={commonText('taskDescription')}>
            <h3 className={styles.documentSectionTitle}>{commonText('taskDescription')}</h3>
            <ChatMessageMarkdown
              content={description}
              className={styles.documentText}
              onPlace={onPlace}
            />
          </section>
        )}
      </div>
    </LocalFileDirectory.Provider>
  );
}

function TaskDocumentField({
  item,
  work,
  field,
  busy,
  onPlace,
}: {
  item: WorkItem;
  work: WorkModel;
  field: TaskTextField;
  busy: boolean;
  onPlace?: (target: PlaceTarget) => void;
}) {
  const title = field === 'title';
  const label = title ? t('title') : t('details');
  const errorId = useId();
  const draft = work.items.taskTextDrafts.get(item.id)?.[field];
  const currentVersion = item.planHistory?.at(-1)?.version || 1;
  const editing = !!draft?.editing;
  const input = useRef<HTMLTextAreaElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const focusOnClose = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  function setDraft(next: typeof draft) {
    work.items.taskTextDrafts.set(item.id, {
      ...work.items.taskTextDrafts.get(item.id),
      [field]: next,
    });
    work.changed();
  }

  function edit() {
    setError('');
    setDraft(
      draft
        ? { ...draft, editing: true }
        : {
            value: item[field],
            original: item[field],
            version: currentVersion,
            editing: true,
          },
    );
    requestAnimationFrame(() => input.current?.focus());
  }

  function close(keep: boolean) {
    focusOnClose.current = true;
    setError('');
    setDraft(
      keep && draft && draft.value !== draft.original ? { ...draft, editing: false } : undefined,
    );
  }

  useLayoutEffect(() => {
    if (editing) return;
    if (focusOnClose.current) {
      focusOnClose.current = false;
      trigger.current?.focus({ preventScroll: true });
    }
  }, [editing]);

  async function save(event?: FormEvent) {
    event?.preventDefault();
    if (!draft || saving || busy || (title && !draft.value.trim())) return;
    if (draft.value === draft.original) {
      close(false);
      return;
    }
    const endpoint = work.endpoint;
    setSaving(true);
    setError('');
    try {
      const expectedVersion = item[field] === draft.original ? currentVersion : draft.version;
      await work.items.updateTaskFields(item, { [field]: draft.value }, expectedVersion);
      if (endpoint === work.endpoint && work.items.taskTextDrafts.get(item.id)?.[field] === draft)
        close(false);
    } catch (failure) {
      if (endpoint !== work.endpoint) return;
      setError((failure as Error).message);
      await work.refresh({ changed: true });
    } finally {
      setSaving(false);
    }
  }

  if (editing && draft)
    return (
      <form className={styles.documentEditor} data-field={field} onSubmit={save}>
        {!title && <h3 className={styles.documentSectionTitle}>{commonText('taskDescription')}</h3>}
        <textarea
          ref={input}
          className={title ? workStyles.inlineTitleField : workStyles.textField}
          aria-label={label}
          data-task-text={field}
          rows={1}
          maxLength={title ? 200 : undefined}
          aria-invalid={!!error || undefined}
          aria-describedby={error ? errorId : undefined}
          aria-busy={saving || undefined}
          value={draft.value}
          placeholder={title ? t('taskTitle') : t('addADescription')}
          readOnly={saving}
          onChange={(event) => setDraft({ ...draft, value: event.target.value })}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === 'Escape') {
              event.stopPropagation();
              event.preventDefault();
              if (!saving) close(true);
            }
            if (event.key === 'Enter' && title) {
              event.preventDefault();
              void save();
            }
          }}
        />
        {error && (
          <p role="alert" className={workStyles.textFieldError} id={errorId}>
            {error}
          </p>
        )}
        <div className={styles.documentEditorActions}>
          {error && item[field] !== draft.original && (
            <button
              type="button"
              onClick={() => {
                setError('');
                setDraft({
                  value: item[field],
                  original: item[field],
                  version: currentVersion,
                  editing: true,
                });
                input.current?.focus();
              }}
            >
              {t('loadLatestLabel', { label })}
            </button>
          )}
          <WorkButton disabled={saving} onClick={() => close(true)}>
            {commonText('cancel')}
          </WorkButton>
          <WorkButton
            type="submit"
            variant="secondary"
            icon="edit"
            pending={saving}
            disabled={busy || (title && !draft.value.trim())}
            disabledReason={title && !draft.value.trim() ? t('enterATaskTitle') : undefined}
          >
            {t('saveLabel', { label })}
          </WorkButton>
        </div>
      </form>
    );

  if (title)
    return (
      <h2 className={styles.documentTitle}>
        <button
          ref={trigger}
          type="button"
          data-task-text="title"
          title={draft ? t('continueEditingTitleDraft') : t('editTaskTitle')}
          onClick={edit}
        >
          <span>{item.title}</span>
          <WorkIcon name="edit" width="14" height="14" />
        </button>
      </h2>
    );

  return item.description ? (
    <section
      className={styles.documentBody}
      aria-label={commonText('taskDescription')}
      data-task-text="description"
      tabIndex={-1}
    >
      <header className={styles.documentBodyHeading}>
        <h3 className={styles.documentSectionTitle}>{commonText('taskDescription')}</h3>
        <button ref={trigger} type="button" className={styles.textAction} onClick={edit}>
          <WorkIcon name="edit" width="14" height="14" />
          {draft ? t('continueEditingDescription') : t('editDescription')}
        </button>
      </header>
      <WorkDescription label={t('details')} limit={200} work={work}>
        <ChatMessageMarkdown
          className={styles.documentText}
          content={item.description}
          onPlace={onPlace}
        />
      </WorkDescription>
    </section>
  ) : (
    <button
      ref={trigger}
      className={styles.textAction}
      type="button"
      data-task-text="description"
      onClick={edit}
    >
      <WorkIcon name="add" width="14" height="14" />
      {draft ? t('continueEditingDescription') : t('addDescription')}
    </button>
  );
}

const addOptions = localized(
  () =>
    [
      {
        value: 'requirements',
        label: t('addRequirements'),
        icon: <WorkIcon name="edit" width="14" height="14" />,
      },
      {
        value: 'materials',
        label: t('addMaterials'),
        icon: <WorkIcon name="file" width="14" height="14" />,
      },
    ] as const,
);

export function WorkTaskAdd({
  item,
  work,
  addRequirements,
  canAddRequirements,
}: {
  item: WorkItem;
  work: WorkModel;
  addRequirements: () => void;
  canAddRequirements: boolean;
}) {
  const panelId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [addingMaterials, setAddingMaterials] = useState(false);
  const close = () => {
    document.getElementById(panelId)?.hidePopover();
    trigger.current?.focus({ preventScroll: true });
  };
  return (
    <>
      <WorkIconButton
        ref={trigger}
        icon="add"
        label={t('add')}
        title={t('addToTask')}
        compact
        popoverTarget={panelId}
        aria-haspopup="dialog"
        aria-expanded={open}
      />
      <WorkPopover
        id={panelId}
        label={t('addToTask')}
        width={addingMaterials ? 400 : undefined}
        onOpenChange={(visible) => {
          setOpen(visible);
          if (!visible) setAddingMaterials(false);
        }}
      >
        {open &&
          (addingMaterials ? (
            <WorkMaterialEditor
              key={work.endpoint + ':' + item.id}
              item={item}
              work={work}
              close={close}
              back={() => setAddingMaterials(false)}
            />
          ) : (
            <WorkChoiceList
              label={t('addToTask')}
              options={addOptions().filter(
                (option) => option.value === 'materials' || canAddRequirements,
              )}
              onSelect={(choice) => {
                if (choice === 'materials') setAddingMaterials(true);
                else {
                  close();
                  addRequirements();
                }
              }}
            />
          ))}
      </WorkPopover>
    </>
  );
}
