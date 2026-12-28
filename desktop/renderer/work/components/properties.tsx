import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { localized, localeTag } from '../../../shared/i18n';
import {
  Fragment,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { WorkIcon, type WorkIconName } from '../../shared/icons/work-icon';
import { WorkButton } from './controls';
import { WorkChoiceList, WorkPopover, type WorkChoice } from './picker';
import styles from './properties.module.scss';
import { WorkLabelChips } from '../tasks/task-labels';

export interface PropertyActions {
  busy: boolean;
  autoFocus?: boolean;
  cancel: () => void;
  save: (write: () => Promise<unknown>, keepOpen?: boolean) => void;
}

export interface WorkProperty {
  id: string;
  label: string;
  icon: WorkIconName;
  marker?: ReactNode;
  value?: string;
  labels?: readonly string[];
  displayValue?: string;
  placeholder?: string;
  count?: number;
  hint?: string;
  overdue?: boolean;
  popoverWidth?: number;
  editor?: (actions: PropertyActions) => ReactNode;
}

const relationFields = new Set(['projectId', 'parentId', 'goals', 'goalId', 'tasks']);
const editorWidth = (field: WorkProperty) =>
  relationFields.has(field.id) ? 300 : (field.popoverWidth ?? 240);
const rowEndFields = new Set(['projectId', 'dueDate']);

export function WorkProperties({
  fields,
  label,
  className,
  compact = false,
  leading,
  trailing,
  layout,
  editRequest,
}: {
  fields: readonly WorkProperty[];
  label: string;
  className?: string;
  compact?: boolean;
  leading?: ReactNode;
  trailing?: ReactNode;
  layout?: 'row' | 'facts';
  editRequest?: { field: string };
}) {
  const popover = useId();
  const addMenu = popover + '-add';
  const addEditor = addMenu + '-editor';
  const group = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [editor, setEditor] = useState<{ field: WorkProperty; revision: number }>();
  const activeField = editor?.field;
  const [addOpen, setAddOpen] = useState(false);
  const [selection, setSelection] = useState<{ id: string; focus: boolean }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const visible = fields.filter(
    (field) =>
      field.value ||
      (layout === 'row' && field.id === 'priority' && field.placeholder && field.editor),
  );
  const rowPriority =
    layout === 'row' ? visible.find((field) => field.id === 'priority') : undefined;
  const available = compact ? [] : fields.filter((field) => !field.value && field.editor);
  const selectedField = fields.find((field) => field.id === selection?.id && field.editor);
  const handled = useRef<typeof editRequest>(undefined);
  const requested =
    editRequest && fields.find((field) => field.id === editRequest.field && field.editor);
  useLayoutEffect(() => {
    if (!editRequest || handled.current === editRequest || !requested) return;
    const panel = document.getElementById(popover) as
      (HTMLElement & { showPopover(options: { source?: HTMLElement }): void }) | null;
    if (!panel) return;
    handled.current = editRequest;
    const trigger = group.current?.querySelector<HTMLButtonElement>(
      `button[data-work-property="${requested.id}"]`,
    );
    opener.current = trigger || add.current;
    setEditor((previous) => ({ field: requested, revision: (previous?.revision ?? 0) + 1 }));
    setError('');
    panel.showPopover({ source: opener.current ?? group.current ?? undefined });
  }, [editRequest, popover, requested]);
  useLayoutEffect(() => {
    if (!addOpen || !selection) return;
    const menu = document.getElementById(addMenu);
    const panel = document.getElementById(addEditor) as
      (HTMLElement & { showPopover(options: { source: HTMLElement }): void }) | null;
    const row = menu?.querySelector<HTMLElement>(`[data-value="${CSS.escape(selection.id)}"]`);
    if (!row || !panel) return;
    if (!panel.matches(':popover-open')) {
      setError('');
      if (!selection.focus) panel.dataset.workHoverOpen = '';
      panel.showPopover({ source: row });
    }
    if (selection.focus)
      panel.querySelector<HTMLElement>('input, [role="listbox"]')?.focus({ preventScroll: true });
  }, [addOpen, selection, addMenu, addEditor]);
  if (!open && !addOpen && !visible.length && !available.length && !leading && !trailing)
    return null;

  const fallbackFocus = () =>
    add.current ||
    group.current?.querySelector<HTMLButtonElement>('button') ||
    group.current?.closest('li')?.querySelector<HTMLButtonElement>('[data-work-item]') ||
    null;
  const closeEditor = (fromAdd: boolean) => {
    const panel = document.getElementById(fromAdd ? addMenu : popover);
    if (!panel?.matches(':popover-open')) return;
    panel.hidePopover();
    const source = fromAdd ? add.current : opener.current;
    (source?.isConnected ? source : fallbackFocus())?.focus({ preventScroll: true });
  };
  async function save(write: () => Promise<unknown>, fromAdd: boolean, keepOpen = false) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await write();
      if (!keepOpen) closeEditor(fromAdd);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const renderEditor = (field: WorkProperty, fromAdd: boolean) => (
    <>
      {field.editor?.({
        busy,
        autoFocus: !fromAdd,
        cancel: () => closeEditor(fromAdd),
        save: (write, keepOpen) => void save(write, fromAdd, keepOpen),
      })}
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </>
  );
  const editorClass = (field: WorkProperty) =>
    relationFields.has(field.id) ? `${styles.editor} ${styles.relationEditor}` : styles.editor;

  function property(field: WorkProperty) {
    const title = field.value ? field.label + ' · ' + (field.hint || field.value) : field.label;
    const content = field.labels?.length ? (
      <WorkLabelChips labels={field.labels} />
    ) : (
      <>
        {field.marker ?? <PropertyIcon name={field.icon} />}
        <span>{field.displayValue || field.value || field.placeholder}</span>
        {!!field.count && <small>+{field.count}</small>}
      </>
    );
    const control = field.editor ? (
      <button
        key={field.id}
        className={styles.property}
        type="button"
        aria-label={field.label}
        data-work-property={field.id}
        data-empty={field.value ? undefined : ''}
        data-overdue={field.overdue || undefined}
        title={title}
        aria-description={field.hint || field.value}
        aria-haspopup="dialog"
        aria-expanded={open && activeField?.id === field.id}
        popoverTarget={popover}
        onClick={(event) => {
          opener.current = event.currentTarget;
          setEditor((previous) => ({ field, revision: (previous?.revision ?? 0) + 1 }));
          setError('');
        }}
      >
        {content}
      </button>
    ) : (
      <span
        key={field.id}
        data-work-property={field.id}
        data-empty={field.value ? undefined : ''}
        data-overdue={field.overdue || undefined}
        title={title}
        className={styles.property}
      >
        {content}
      </span>
    );

    return layout === 'facts' ? (
      <div className={styles.fact} key={field.id}>
        <span>{field.label}</span>
        {control}
      </div>
    ) : (
      control
    );
  }

  return (
    <div
      ref={group}
      role="group"
      aria-label={label}
      className={[styles.properties, className].filter(Boolean).join(' ')}
      data-layout={layout}
      data-compact={compact || undefined}
    >
      {layout === 'row' ? (
        <>
          {rowPriority && property(rowPriority)}
          <div data-work-row-metadata>
            {leading}
            {visible
              .filter((field) => field !== rowPriority && !rowEndFields.has(field.id))
              .map(property)}
            {visible.filter((field) => rowEndFields.has(field.id)).map(property)}
            {trailing}
          </div>
        </>
      ) : (
        <>
          {leading}
          {visible.map(property)}
        </>
      )}
      {!!available.length && (
        <button
          ref={add}
          className={`${styles.property} ${styles.add}`}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={addOpen}
          popoverTarget={addMenu}
        >
          <PropertyIcon name="add" />
          <span>{t('addProperty')}</span>
        </button>
      )}
      {layout !== 'row' && trailing}
      {!!(open || requested || visible.some((field) => field.editor)) && (
        <WorkPopover
          id={popover}
          label={activeField?.label ?? label}
          className={activeField ? editorClass(activeField) : styles.editor}
          width={activeField && editorWidth(activeField)}
          fallbackFocus={fallbackFocus}
          onOpenChange={setOpen}
        >
          {open && editor && (
            <Fragment key={editor.revision}>{renderEditor(editor.field, false)}</Fragment>
          )}
        </WorkPopover>
      )}
      {!!(addOpen || available.length) && (
        <WorkPopover
          id={addMenu}
          label={t('addProperty')}
          width={248}
          fallbackFocus={fallbackFocus}
          submenuWidth={(row) => {
            const field = available.find((field) => field.id === row.dataset.value);
            return field && editorWidth(field);
          }}
          onSubmenuHover={(row) => {
            const id = row.dataset.value;
            if (id)
              setSelection((current) => (current?.id === id ? current : { id, focus: false }));
          }}
          onOpenChange={(visible) => {
            setAddOpen(visible);
            if (!visible) setSelection(undefined);
          }}
        >
          {addOpen && (
            <WorkChoiceList
              label={t('addProperty')}
              drillDown
              hoverSubmenu
              busy={busy}
              selected={selection ? [selection.id] : []}
              options={available.map((field) => ({
                value: field.id,
                label: field.label,
                icon: <PropertyIcon name={field.icon} />,
              }))}
              onSelect={(id) => setSelection({ id, focus: true })}
            />
          )}
          {addOpen && selectedField && (
            <WorkPopover
              key={selectedField.id}
              id={addEditor}
              label={selectedField.label}
              placement="side"
              className={editorClass(selectedField)}
              width={editorWidth(selectedField)}
              fallbackFocus={() =>
                document.getElementById(addMenu)?.querySelector<HTMLElement>('[role="listbox"]') ??
                fallbackFocus()
              }
              onOpenChange={(visible) => {
                if (!visible)
                  setSelection((current) =>
                    current?.id === selectedField.id ? undefined : current,
                  );
              }}
            >
              {renderEditor(selectedField, true)}
            </WorkPopover>
          )}
        </WorkPopover>
      )}
    </div>
  );
}

function PropertyIcon({ name }: { name: WorkIconName }) {
  return <WorkIcon name={name} width="14" height="14" />;
}

export function PropertyButtons({
  actions,
  changed,
}: {
  actions: PropertyActions;
  changed: boolean;
}) {
  return (
    <div className={styles.actions}>
      <WorkButton compact disabled={actions.busy} onClick={actions.cancel}>
        {commonText('cancel')}
      </WorkButton>
      <WorkButton compact type="submit" variant="primary" disabled={!changed || actions.busy}>
        {actions.busy ? commonText('saving') : commonText('save')}
      </WorkButton>
    </div>
  );
}

export function WorkPropertySelect({
  label,
  choices,
  value,
  search,
  context,
  actions,
  onSave,
}: {
  label: string;
  choices: readonly WorkChoice[];
  value: string;
  search?: string;
  context?: ReactNode;
  actions: PropertyActions;
  onSave: (value: string) => Promise<unknown>;
}) {
  const [selection, setSelection] = useState(value);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (selection !== value) actions.save(() => onSave(selection));
      }}
    >
      {context && <div className={styles.context}>{context}</div>}
      <WorkChoiceList
        label={label}
        options={choices}
        searchLabel={search}
        selected={[selection]}
        busy={actions.busy}
        autoFocus={actions.autoFocus}
        onSelect={setSelection}
      />
      <PropertyButtons actions={actions} changed={selection !== value} />
    </form>
  );
}

const firstDate = '0001-01-01';
const lastDate = '9999-12-31';
const dayName = localized(
  () => new Intl.DateTimeFormat(localeTag, { weekday: 'long', timeZone: 'UTC' }),
);
const shortDay = localized(
  () => new Intl.DateTimeFormat(localeTag, { weekday: 'narrow', timeZone: 'UTC' }),
);
const weekdays = Array.from({ length: 7 }, (_, day) => Date.UTC(2023, 0, 1 + day));
const monthLabel = localized(
  () =>
    new Intl.DateTimeFormat(localeTag, {
      year: 'numeric',
      month: 'long',
      timeZone: 'UTC',
    }),
);

export function WorkDateProperty({
  label,
  value,
  actions,
  onSave,
}: {
  label: string;
  value: string;
  actions: PropertyActions;
  onSave: (value: string) => Promise<unknown>;
}) {
  const local = new Date();
  const today = [local.getFullYear(), local.getMonth() + 1, local.getDate()]
    .map((part, i) => String(part).padStart(i ? 2 : 4, '0'))
    .join('-');
  const [date, setDate] = useState(value);
  const [cursor, setCursor] = useState(value || today);
  const calendar = useRef<HTMLDivElement>(null);
  const moveFocus = useRef(false);
  useLayoutEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    calendar.current?.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus();
  }, [cursor]);
  const active = new Date(cursor);
  const month = new Date(cursor.slice(0, 7) + '-01');
  const yearMonth = cursor.slice(0, 7);
  const start = new Date(month);
  start.setUTCDate(1 - month.getUTCDay());

  function select(value: string) {
    setDate(value);
    if (value) setCursor(value);
  }
  function moveMonth(from: Date, offset: number) {
    const target = new Date(from);
    target.setUTCDate(1);
    target.setUTCMonth(target.getUTCMonth() + offset + 1, 0);
    target.setUTCDate(Math.min(from.getUTCDate(), target.getUTCDate()));
    return target;
  }
  function navigate(event: KeyboardEvent<HTMLButtonElement>) {
    const day = new Date(event.currentTarget.value);
    const key = event.key;
    const offset = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -7,
      ArrowDown: 7,
      Home: -day.getUTCDay(),
      End: 6 - day.getUTCDay(),
    }[key];
    if (offset === undefined && key !== 'PageUp' && key !== 'PageDown') return;
    event.preventDefault();
    if (offset !== undefined) day.setUTCDate(day.getUTCDate() + offset);
    const next = (
      offset === undefined ? moveMonth(day, key === 'PageUp' ? -1 : 1) : day
    ).toISOString();
    if (next.length !== 24 || next.slice(0, 10) < firstDate || next.slice(0, 10) === cursor) return;
    moveFocus.current = true;
    setCursor(next.slice(0, 10));
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (date !== value) actions.save(() => onSave(date));
      }}
    >
      <div className={styles.date} aria-label={label}>
        <div className={styles.dateHeader}>
          <button
            type="button"
            aria-label={t('previousMonth')}
            disabled={actions.busy || yearMonth === '0001-01'}
            onClick={() => setCursor(moveMonth(active, -1).toISOString().slice(0, 10))}
          >
            <WorkIcon name="chevron-left" width="14" height="14" />
          </button>
          <span aria-live="polite">{monthLabel().format(month)}</span>
          <button
            type="button"
            aria-label={t('nextMonth')}
            disabled={actions.busy || yearMonth === '9999-12'}
            onClick={() => setCursor(moveMonth(active, 1).toISOString().slice(0, 10))}
          >
            <WorkIcon name="chevron-right" width="14" height="14" />
          </button>
        </div>
        <div
          ref={calendar}
          className={styles.calendar}
          role="group"
          aria-label={monthLabel().format(month)}
        >
          {weekdays.map((day) => (
            <span key={day} aria-label={dayName().format(day)}>
              {shortDay().format(day)}
            </span>
          ))}
          {Array.from({ length: 42 }, (_, index) => {
            const day = new Date(start);
            day.setUTCDate(start.getUTCDate() + index);
            const iso = day.toISOString();
            const value = iso.slice(0, 10);
            return (
              <button
                key={iso}
                type="button"
                value={value}
                tabIndex={value === cursor ? 0 : -1}
                aria-label={value}
                aria-current={value === today ? 'date' : undefined}
                aria-pressed={date === value}
                data-outside={!value.startsWith(yearMonth) || undefined}
                disabled={actions.busy || iso.length !== 24 || value < firstDate}
                onKeyDown={navigate}
                onClick={() => {
                  moveFocus.current = value !== cursor;
                  select(value);
                }}
              >
                {day.getUTCDate()}
              </button>
            );
          })}
        </div>
        <div className={styles.dateTools}>
          <button type="button" disabled={actions.busy} onClick={() => select(today)}>
            <WorkIcon name="calendar" width="14" height="14" />
            {t('today')}
          </button>
          <button type="button" disabled={!date || actions.busy} onClick={() => select('')}>
            {t('clear')}
          </button>
          <input
            aria-label={label}
            type="date"
            autoFocus={actions.autoFocus}
            min={firstDate}
            max={lastDate}
            value={date}
            disabled={actions.busy}
            onChange={(event) => {
              const input = event.currentTarget;
              setDate(input.value);
              if (input.value && input.validity.valid) setCursor(input.value);
            }}
          />
        </div>
      </div>
      <PropertyButtons actions={actions} changed={date !== value} />
    </form>
  );
}
