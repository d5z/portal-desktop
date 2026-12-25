import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { localized, listSeparator, localeTag } from '../../../shared/i18n';
import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import type { SceneTask } from '../../../shared/subagent/tasks';
import { workStages, type WorkItem } from '../../../shared/work/domain';
import { WorkIcon, type WorkIconName } from '../../shared/icons/work-icon';
import { WorkButton } from '../components/controls';
import type { WorkModel } from '../models/work';
import styles from './task-activity.module.scss';
import workStyles from '../work.module.scss';

type ActivitySource =
  | { kind: 'version'; version: number; currentTarget: 'requirements' | 'description' | 'title' }
  | { kind: 'delivery' | 'session'; id: string };

type ActivityEvent = {
  key: string;
  at: number;
  icon: WorkIconName;
  text: string;
  actor?: string;
  source?: ActivitySource;
};

const pageSize = 5;
const dayFormat = localized(
  () => new Intl.DateTimeFormat(localeTag, { month: 'long', day: 'numeric' }),
);
const yearDayFormat = localized(
  () =>
    new Intl.DateTimeFormat(localeTag, {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    }),
);
const timeFormat = localized(
  () =>
    new Intl.DateTimeFormat(localeTag, {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }),
);
const dayKey = (at: number) => new Date(at).setHours(0, 0, 0, 0);

function taskActivity(item: WorkItem, sessions: SceneTask[], work: WorkModel): ActivityEvent[] {
  const events: ActivityEvent[] = [];
  const history = item.planHistory ?? [];
  for (const [index, version] of history.entries()) {
    const previous = history[index - 1];
    if (!previous) continue;
    const requirementsChanged =
      previous.goal !== version.goal ||
      previous.specification !== version.specification ||
      previous.confirmedExcerpt?.text !== version.confirmedExcerpt?.text ||
      JSON.stringify(previous.acceptanceCriteria ?? []) !==
        JSON.stringify(version.acceptanceCriteria ?? []);
    const changes = [
      previous.title !== version.title && t('title'),
      previous.description !== version.description && t('details'),
      requirementsChanged && t('taskRequirements'),
    ].filter(Boolean);
    if (!changes.length) continue;
    events.push({
      key: 'version:' + version.version,
      at: version.at,
      icon: 'edit',
      actor:
        version.source === 'being' ? 'Being' : version.source === 'user' ? t('user') : undefined,
      text: t('updatedFields', { value: changes.join(listSeparator), version: version.version }),
      source: {
        kind: 'version',
        version: version.version,
        currentTarget: requirementsChanged
          ? 'requirements'
          : previous.description !== version.description
            ? 'description'
            : 'title',
      },
    });
  }
  for (const [index, note] of item.notes.entries()) {
    events.push({ key: 'note:' + index, at: note.at, icon: 'conversation', text: note.text });
  }
  const deliveries = (item.executions ?? []).filter((run) => run.status === 'done');
  for (const [index, entry] of (item.stageHistory ?? []).entries()) {
    if (entry.to === entry.from) continue;
    const text =
      entry.to === 'done'
        ? entry.usedEarlierInputs
          ? t('earlierInputsAccepted')
          : t('completeTask')
        : entry.to === 'cancelled'
          ? t('cancelTask')
          : entry.from === 'done' || entry.from === 'cancelled'
            ? t('reopenTaskEvent')
            : t('statusChangedToValue', { value: workStages[entry.to] });
    events.push({
      key: 'stage:' + index,
      at: entry.at,
      icon: entry.to === 'done' ? 'check' : 'refresh',
      text,
    });
  }
  for (const run of deliveries) {
    const isReview =
      run.taskId === item.workflow?.reviewTaskId || run.taskId === item.handoff?.runId;
    if (run.deliveryVersion === undefined && !isReview) continue;
    const actor =
      run.executor === 'internal'
        ? t('builtInSubagent')
        : work.agents.find((agent) => agent.id === run.executor)?.name;
    events.push({
      key: 'delivery:' + run.resultId,
      at: run.at,
      icon: isReview ? 'check' : 'file',
      actor,
      text: isReview
        ? t('automaticReviewComplete')
        : t('deliveredVersion', { deliveryVersion: run.deliveryVersion }),
      source: { kind: 'delivery', id: run.resultId },
    });
  }
  for (const session of sessions) {
    if (session.id === item.workflow?.reviewTaskId || session.id === item.handoff?.runId) continue;
    events.push({
      key: 'session:' + session.id,
      at: session.createdAt,
      icon: 'session',
      text: t('runSessionCreated'),
      source: { kind: 'session', id: session.id },
    });
  }
  if (item.createdAt)
    events.push({ key: 'created', at: item.createdAt, icon: 'add', text: t('createTask') });
  return events.filter((event) => Number.isFinite(event.at)).sort((a, b) => b.at - a.at);
}

export function WorkTaskActivity({
  item,
  sessions,
  work,
}: {
  item: WorkItem;
  sessions: SceneTask[];
  work: WorkModel;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const errorId = useId();
  const returnFocus = useRef(false);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const note = work.items.taskTextDrafts.get(item.id)?.note ?? '';
  const events = taskActivity(item, sessions, work);
  const groups = new Map<number, ActivityEvent[]>();
  for (const event of events.slice(0, page * pageSize)) {
    const key = dayKey(event.at);
    const group = groups.get(key);
    if (group) group.push(event);
    else groups.set(key, [event]);
  }
  useLayoutEffect(() => {
    if (editing) {
      input.current?.scrollIntoView({ block: 'nearest' });
      input.current?.focus({ preventScroll: true });
    } else if (returnFocus.current) {
      returnFocus.current = false;
      trigger.current?.focus();
    }
  }, [editing]);

  function updateDraft(value: string) {
    work.items.taskTextDrafts.set(item.id, {
      ...work.items.taskTextDrafts.get(item.id),
      note: value,
    });
    work.changed();
  }

  function close() {
    returnFocus.current = true;
    setEditing(false);
    setError('');
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    const submitted = note.trim();
    if (!submitted || saving) return;
    setSaving(true);
    setError('');
    const endpoint = work.endpoint;
    try {
      await work.workRequest('items/' + item.id + '/notes', 'POST', { value: submitted });
      if (work.endpoint !== endpoint) return;
      if (work.items.taskTextDrafts.get(item.id)?.note === note) updateDraft('');
      await work.refresh({ changed: true });
      close();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setSaving(false);
    }
  }

  function openSource(source: ActivitySource) {
    if (source.kind === 'session') {
      work.select(source.id);
      return;
    }
    const detail = document.getElementById('work-item-details');
    let target: HTMLElement | null | undefined;
    if (source.kind === 'version') {
      if (source.version === item.planHistory?.at(-1)?.version) {
        const current =
          source.currentTarget === 'requirements'
            ? '[data-current-requirements]'
            : `[data-task-text="${source.currentTarget}"]`;
        target = detail?.querySelector<HTMLElement>(current);
      }
      target ??= detail?.querySelector<HTMLElement>(
        `[data-requirement-version="${source.version}"]`,
      );
    } else {
      target = detail?.querySelector<HTMLElement>(
        `[data-delivery-result="${CSS.escape(source.id)}"]`,
      );
    }
    if (!target) return;
    const disclosure = target.closest('details');
    if (disclosure) disclosure.open = true;
    if (target instanceof HTMLButtonElement && target.getAttribute('aria-expanded') === 'false')
      target.click();
    requestAnimationFrame(() => {
      target.scrollIntoView({ block: 'nearest' });
      target.focus({ preventScroll: true });
    });
  }

  return (
    <section className={styles.activity} aria-labelledby="task-activity-heading">
      <header className={styles.header}>
        <h3 id="task-activity-heading">
          <WorkIcon name="time" width="14" height="14" />
          {t('taskActivity')}
        </h3>
        {!editing && (
          <button
            ref={trigger}
            type="button"
            className={styles.action}
            onClick={() => setEditing(true)}
          >
            <WorkIcon name="add" width="14" height="14" />
            {note ? t('continueEditingNote') : t('addNote')}
          </button>
        )}
      </header>
      {editing && (
        <form
          className={styles.composer}
          aria-label={t('addNote')}
          onSubmit={(event) => void save(event)}
        >
          <textarea
            ref={input}
            className={workStyles.textField}
            aria-label={t('workNote')}
            placeholder={t('writeANoteAboutThisTask')}
            rows={2}
            maxLength={8000}
            aria-invalid={!!error || undefined}
            aria-describedby={error ? errorId : undefined}
            value={note}
            readOnly={saving}
            onChange={(event) => updateDraft(event.target.value)}
            onKeyDown={(event) => {
              if (saving || event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                close();
              }
            }}
          />
          {error && (
            <p className={workStyles.textFieldError} id={errorId} role="alert">
              {error}
            </p>
          )}
          <div className={styles.actions}>
            <WorkButton disabled={saving} onClick={close}>
              {commonText('cancel')}
            </WorkButton>
            <WorkButton variant="primary" type="submit" disabled={saving || !note.trim()}>
              {saving ? commonText('saving') : t('saveNote')}
            </WorkButton>
          </div>
        </form>
      )}
      {events.length > 0 && (
        <div>
          {[...groups].map(([day, entries]) => (
            <div className={styles.day} key={day}>
              <h4>
                {(new Date(day).getFullYear() === new Date().getFullYear()
                  ? dayFormat()
                  : yearDayFormat()
                ).format(day)}
              </h4>
              <ol>
                {entries.map((entry, index) => (
                  <li key={entry.key} className={styles.row}>
                    <WorkIcon name={entry.icon} width="18" height="18" />
                    <div className={styles.content}>
                      {entry.actor && <span className={styles.actor}>{entry.actor}</span>}
                      {entry.source ? (
                        <button
                          type="button"
                          className={styles.eventLink}
                          onClick={() => openSource(entry.source!)}
                        >
                          {entry.text}
                        </button>
                      ) : (
                        <p>{entry.text}</p>
                      )}
                    </div>
                    <time
                      className={
                        index > 0 &&
                        Math.floor(entries[index - 1].at / 60000) === Math.floor(entry.at / 60000)
                          ? styles.visuallyHidden
                          : undefined
                      }
                      dateTime={new Date(entry.at).toISOString()}
                    >
                      {timeFormat().format(entry.at)}
                    </time>
                  </li>
                ))}
              </ol>
            </div>
          ))}
          {events.length > page * pageSize && (
            <button
              className={styles.action}
              type="button"
              onClick={() => setPage((value) => value + 1)}
            >
              {t('showEarlierActivity')}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
