import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { WorkIcon, type WorkIconName } from '../../shared/icons/work-icon';
import { WorkIconButton } from './work-button';
import { WorkChoiceList, WorkPopover, type WorkChoice } from './work-picker';
import styles from './work-task-toolbar.module.scss';

type WorkFilterField<Key extends string> = {
  key: Key;
  label: string;
  icon: WorkIconName;
  choices: readonly WorkChoice[];
  selected: readonly string[];
  multiple?: boolean;
  searchable?: boolean;
};

export function useWorkFilterMenu<Key extends string>() {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [activeField, setActiveField] = useState<{ key: Key; focus: boolean }>();
  return { id, trigger, open, setOpen, activeField, setActiveField };
}

export function WorkFilterButton<Key extends string>({ menu, label, count, className }: {
  menu: ReturnType<typeof useWorkFilterMenu<Key>>; label: string; count: number; className?: string;
}) {
  return <WorkIconButton ref={menu.trigger} icon="filter" label={label} compact className={className} aria-haspopup="dialog"
    aria-expanded={menu.open} data-filter-active={count > 0 || undefined}
    aria-description={count ? `${count} 个筛选条件` : undefined}
    popoverTarget={menu.id} onClick={() => menu.setActiveField(undefined)} />;
}

export function WorkFilterMenu<Key extends string>({ menu, label, fields, matchLabel, searchFields, canClear, saved, select, clearField, clearAll }: {
  menu: ReturnType<typeof useWorkFilterMenu<Key>>; label: string; fields: readonly WorkFilterField<Key>[];
  matchLabel?: string; searchFields?: boolean; canClear: boolean; saved?: ReactNode;
  select: (key: Key, value: string) => void; clearField: (key: Key) => void; clearAll: () => void;
}) {
  const { id, trigger, open, setOpen, activeField, setActiveField } = menu;
  const valuesId = id + '-values';
  const field = fields.find(row => row.key === activeField?.key);
  const count = fields.reduce((sum, row) => sum + row.selected.length, 0);
  const focusFields = () => document.getElementById(id)?.querySelector<HTMLElement>('input[aria-label="搜索筛选字段"], [role="listbox"][aria-label="筛选字段"]') ?? null;
  const selectField = (key: Key) => setActiveField({ key, focus: true });

  useLayoutEffect(() => {
    if (!open || !activeField) return;
    const panel = document.getElementById(id);
    const values = document.getElementById(valuesId) as (HTMLElement & { showPopover(options: { source: HTMLElement }): void }) | null;
    if (!panel || !values) return;
    const row = panel.querySelector<HTMLElement>(`[role="listbox"][aria-label="筛选字段"] [data-value="${CSS.escape(activeField.key)}"]`);
    if (values.dataset.field !== activeField.key && values.matches(':popover-open')) values.hidePopover();
    if (!values.matches(':popover-open')) {
      values.dataset.field = activeField.key;
      if (!activeField.focus) values.dataset.workHoverOpen = '';
      values.showPopover({ source: row ?? panel });
    }
    if (activeField.focus) values.querySelector<HTMLElement>('input, [role="listbox"]')?.focus({ preventScroll: true });
  }, [open, activeField, id, valuesId]);

  return <WorkPopover id={id} label={label} align="end" width={248} className={styles.filterMenu}
    submenuWidth={236} onSubmenuHover={row => {
      const hovered = fields.find(candidate => candidate.key === row.dataset.value);
      if (hovered) setActiveField(current => current?.key === hovered.key ? current : { key: hovered.key, focus: false });
    }} onOpenChange={visible => {
      setOpen(visible);
      if (!visible) setActiveField(undefined);
    }} fallbackFocus={() => trigger.current}>
    {open && <>
      {matchLabel && <header className={styles.menuHeading}><strong>筛选</strong>{count > 0 && <small>{count} 个条件</small>}</header>}
      {saved}
      <WorkChoiceList label="筛选字段" searchLabel={searchFields ? '搜索筛选字段' : undefined} drillDown hoverSubmenu
        selected={field ? [field.key] : []} options={fields.map(({ key, label, icon, choices, selected }) => ({
          value: key, label, icon: <WorkIcon name={icon} width="14" height="14" />,
          detail: selected.length === 1 ? choices.find(choice => choice.value === selected[0])?.label : undefined,
        }))} onSelect={selectField} />
      {(matchLabel || canClear) && <footer className={styles.filterFooter}>
        {matchLabel && <small>{matchLabel}</small>}
        <button type="button" className={styles.popoverButton} disabled={!canClear} onClick={clearAll}>{matchLabel ? '清除筛选' : '清除全部'}</button>
      </footer>}
      {field && <WorkPopover id={valuesId} label={field.label + '条件'} width={236} placement="side"
        className={styles.filterMenu} fallbackFocus={focusFields}
        onOpenChange={visible => { if (!visible) setActiveField(current => current?.key === field.key ? undefined : current); }}>
        <header className={styles.menuHeading}><strong>{field.label}</strong>{field.selected.length > 0 && matchLabel && <small>{field.selected.length} 已选</small>}</header>
        <WorkChoiceList key={field.key} label={field.label} selected={field.selected} multiple={field.multiple} autoFocus={false}
          options={field.choices} searchLabel={field.searchable || field.choices.length > 8 ? '搜索' + field.label : undefined}
          onSelect={value => {
            select(field.key, value);
            if (!field.multiple) {
              document.getElementById(valuesId)?.hidePopover();
              focusFields()?.focus({ preventScroll: true });
            }
          }} />
        {(matchLabel || field.selected.length > 0) && <footer className={styles.filterFooter}>
          <button type="button" className={styles.popoverButton} disabled={!field.selected.length} onClick={() => clearField(field.key)}>{matchLabel ? '清除' : `清除${field.label}`}</button>
        </footer>}
      </WorkPopover>}
    </>}
  </WorkPopover>;
}
