import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from 'react';
import { dropdownMenuPopover } from '../../shared/components/animate-ui/dropdown-menu-motion';
import { WorkIcon } from '../../shared/icons/work-icon';
import styles from './work-picker.module.scss';

export interface WorkChoice<Value extends string = string> {
  value: Value;
  label: string;
  detail?: string;
  icon?: ReactNode;
  disabled?: boolean;
  danger?: boolean;
  action?: string;
}

function placeWorkPopover(panel: HTMLElement, anchor: HTMLElement) {
  const rect = anchor.getBoundingClientRect();
  const bounds = panel.closest('[data-work-popover-boundary]')?.getBoundingClientRect();
  const left = Math.max(0, bounds?.left ?? 0) + 8;
  const right = Math.min(innerWidth, bounds?.right ?? innerWidth) - 8;
  const top = Math.max(0, bounds?.top ?? 0) + 8;
  const bottom = Math.min(innerHeight, bounds?.bottom ?? innerHeight) - 8;
  const parent = panel.dataset.placement === 'side' ? anchor.closest('[popover]')?.getBoundingClientRect() : undefined;
  const width = Number.parseFloat(panel.style.getPropertyValue('--work-picker-width'));
  if (parent && Math.max(parent.left - left, right - parent.right) >= width + 6) {
    const onLeft = parent.left - left >= width + 6;
    const start = onLeft ? parent.left - width - 6 : parent.right + 6;
    const anchorTop = Math.max(top, Math.min(rect.top, bottom - Math.min(panel.offsetHeight || 160, bottom - top)));
    panel.dataset.side = onLeft ? 'left' : 'right';
    panel.style.setProperty('--work-popover-start', left + 'px');
    panel.style.setProperty('--work-popover-end', right + 'px');
    panel.style.setProperty('--work-popover-side-start', start + 'px');
    panel.style.setProperty('--work-popover-edge', anchorTop + 'px');
    panel.style.setProperty('--work-popover-available', (bottom - anchorTop) + 'px');
    return;
  }
  const upperEdge = Math.min(rect.top - 6, bottom);
  const lowerEdge = Math.max(rect.bottom + 6, top);
  const above = upperEdge - top;
  const below = bottom - lowerEdge;
  const opensAbove = below < above;
  panel.dataset.side = opensAbove ? 'top' : 'bottom';
  panel.style.setProperty('--work-popover-start', `${left}px`);
  panel.style.setProperty('--work-popover-end', `${right}px`);
  panel.style.setProperty('--work-popover-trigger-start', `${rect.left}px`);
  panel.style.setProperty('--work-popover-trigger-end', `${rect.right}px`);
  panel.style.setProperty('--work-popover-trigger-center', `${rect.left + rect.width / 2}px`);
  panel.style.setProperty('--work-popover-edge', `${opensAbove ? innerHeight - upperEdge : lowerEdge}px`);
  panel.style.setProperty('--work-popover-available', `${Math.max(0, opensAbove ? above : below)}px`);
}

export function WorkPopover({ id, label, onOpenChange, initialFocus, fallbackFocus, children, className, align = 'start', onClick, width, placement }: {
  id: string; label: string; onOpenChange?: (open: boolean) => void; initialFocus?: string; children: ReactNode; className?: string;
  fallbackFocus?: () => HTMLElement | null;
  align?: 'start' | 'end';
  onClick?: ComponentProps<'div'>['onClick'];
  width?: number; placement?: 'side';
}) {
  const opener = useRef<HTMLElement | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const element = panel.current;
    if (!open || !element) return;
    const reposition = (event?: Event) => {
      if (event?.target instanceof Node && element.contains(event.target)) return;
      if (opener.current?.isConnected) placeWorkPopover(element, opener.current);
    };
    const boundary = element.closest('[data-work-popover-boundary]');
    const observer = new ResizeObserver(() => reposition());
    if (boundary) observer.observe(boundary);
    window.addEventListener('resize', reposition);
    document.addEventListener('scroll', reposition, { capture: true, passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', reposition);
      document.removeEventListener('scroll', reposition, true);
    };
  }, [open]);
  return <div ref={panel} id={id} popover="auto" role="dialog" aria-label={label} data-align={align} data-placement={placement} {...dropdownMenuPopover}
    style={width ? { '--work-picker-width': `${width}px` } as ComponentProps<'div'>['style'] : undefined}
    className={[styles.surface, styles.popover, className].filter(Boolean).join(' ')} onClick={onClick}
    onBeforeToggle={event => {
      if (event.target !== event.currentTarget) return;
      if (event.newState !== 'open') { dropdownMenuPopover.onBeforeToggle(event); return; }
      const source = (event.nativeEvent as ToggleEvent & { source?: Element }).source ?? document.activeElement;
      opener.current = source instanceof HTMLElement ? source : null;
      if (opener.current) placeWorkPopover(event.currentTarget, opener.current);
      dropdownMenuPopover.onBeforeToggle(event);
    }}
    onKeyDown={event => {
      if (event.defaultPrevented || event.key !== 'Escape' || event.nativeEvent.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.hidePopover();
      const source = opener.current;
      if (source?.isConnected) source.focus({ preventScroll: true });
      if (!source || document.activeElement !== source) fallbackFocus?.()?.focus({ preventScroll: true });
    }}
    onToggle={event => {
      if (event.target !== event.currentTarget) return;
      const element = event.currentTarget;
      const open = event.newState === 'open';
      setOpen(open);
      if (open) {
        onOpenChange?.(true);
        if (initialFocus) Array.from(element.querySelectorAll<HTMLElement>(initialFocus))
          .find(target => target.getClientRects().length)?.focus({ preventScroll: true });
      } else {
        const transitions = element.getAnimations();
        if (!transitions.length) onOpenChange?.(false);
        else void Promise.allSettled(transitions.map(transition => transition.finished)).then(() => {
          if (panel.current === element && !element.matches(':popover-open') && !element.getAnimations().length) onOpenChange?.(false);
        });
      }
    }}>
    {children}
  </div>;
}

export function WorkChoiceList<Value extends string>({ label, options, selected, onSelect, searchLabel, multiple, drillDown, busy, createOption }: {
  label: string; options: readonly WorkChoice<Value>[]; selected?: readonly Value[];
  onSelect: (value: Value) => void; searchLabel?: string; multiple?: boolean; drillDown?: boolean; busy?: boolean;
  createOption?: (query: string) => WorkChoice<Value> | undefined;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState<Value>();
  const search = query.trim().toLocaleLowerCase();
  const matched = search ? options.filter(option => [option.label, option.detail || ''].some(text => text.toLocaleLowerCase().includes(search))) : options;
  const create = search && createOption?.(query.trim());
  const matches = create ? [...matched, create] : matched;
  const available = matches.filter(option => !option.disabled);
  const active = available.find(option => option.value === cursor)
    || available.find(option => selected?.includes(option.value)) || available[0];
  const activeIndex = active ? matches.indexOf(active) : -1;
  const activeId = activeIndex >= 0 ? id + '-' + activeIndex : undefined;
  const pointerMoved = useRef(false);

  useLayoutEffect(() => { (input.current || list.current)?.focus({ preventScroll: true }); }, []);
  useLayoutEffect(() => {
    if (!activeId || pointerMoved.current) return;
    list.current?.querySelector<HTMLElement>('[data-active]')?.scrollIntoView({ block: 'nearest' });
  }, [activeId]);

  const keyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) {
      event.stopPropagation();
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (active && !busy) onSelect(active.value);
      return;
    }
    if (!available.length || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
    event.preventDefault();
    pointerMoved.current = false;
    const index = active ? available.indexOf(active) : 0;
    const next = event.key === 'ArrowDown' ? (index + 1) % available.length : (index + available.length - 1) % available.length;
    setCursor(available[next].value);
  };

  return <div className={styles.choices}>
    {searchLabel && <label className={styles.search}>
      <WorkIcon name="search" width="14" height="14" />
      <input ref={input} type="search" role="combobox" aria-label={searchLabel} aria-controls={id}
        aria-expanded="true" aria-autocomplete="list" aria-activedescendant={activeId}
        autoComplete="off" placeholder={searchLabel} value={query} onChange={event => {
          pointerMoved.current = false;
          setQuery(event.target.value);
          setCursor(undefined);
          if (list.current) list.current.scrollTop = 0;
        }} onKeyDown={keyDown} onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={() => { composing.current = false; }} />
    </label>}
    <div ref={list} id={id} className={styles.list} role="listbox" aria-label={label} aria-busy={busy || undefined}
      data-icons={options.some(option => option.icon) || undefined}
      data-actions={options.some(option => option.action) || undefined}
      aria-multiselectable={multiple || undefined} aria-activedescendant={searchLabel ? undefined : activeId}
      tabIndex={searchLabel ? -1 : 0} onKeyDown={searchLabel ? undefined : keyDown}
      onPointerMove={event => {
        const row = (event.target as HTMLElement).closest<HTMLElement>('[data-choice]');
        if (!row || row.getAttribute('aria-disabled') === 'true') return;
        pointerMoved.current = true;
        setCursor(matches[Number(row.dataset.choice)]?.value);
      }}>
      {matches.map((option, index) => {
        const checked = selected?.includes(option.value) ?? false;
        return <div id={id + '-' + index} key={option.value} role="option" data-choice={index} data-value={option.value} aria-selected={checked}
          aria-disabled={option.disabled || busy || undefined} data-active={index === activeIndex || undefined}
          data-danger={option.danger || undefined} className={styles.option}
          onMouseDown={event => event.preventDefault()} onClick={() => {
            if (!option.disabled && !busy) onSelect(option.value);
          }}>
          <span className={styles.optionIcon} aria-hidden="true">{option.icon}</span>
          <span className={styles.optionText}><strong title={option.label}>{option.label}</strong>
            {option.detail && <small title={option.detail}>{option.detail}</small>}</span>
          <span className={styles.optionEnd}>
            {checked && <WorkIcon className={styles.checkmark} name="check" width="14" height="14" />}
            {option.action ? <small className={styles.choiceAction}>{option.action}</small>
              : !checked && drillDown && <WorkIcon name="chevron-right" width="12" height="12" />}
          </span>
        </div>;
      })}
      {!matches.length && <p role="status" className={styles.empty}>{search ? '没有匹配的候选项' : '暂无可选项'}</p>}
    </div>
  </div>;
}

export function WorkFieldPicker<Value extends string>({ label, value, options, onChange, searchLabel, disabled, children, className, compact, width, onClick, placement }: {
  label: string; value: Value; options: readonly WorkChoice<Value>[]; onChange: (value: Value) => void | Promise<unknown>;
  searchLabel?: string; disabled?: boolean; children?: ReactNode; className?: string; compact?: boolean;
  width?: number; onClick?: ComponentProps<'button'>['onClick']; placement?: 'side';
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const current = options.find(option => option.value === value)?.label || value;

  async function choose(next: Value) {
    setError('');
    try {
      if (next !== value) {
        setBusy(true);
        await onChange(next);
      }
      const popup = document.getElementById(id);
      if (popup?.matches(':popover-open')) {
        popup.hidePopover();
        trigger.current?.focus({ preventScroll: true });
      }
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <>
    <button ref={trigger} type="button" className={className} title={label + ' · ' + current} aria-label={label}
      aria-haspopup="dialog" aria-expanded={open} aria-busy={busy || undefined} aria-disabled={busy || undefined}
      data-value={value} popoverTarget={id} disabled={disabled} onClick={busy ? event => event.preventDefault() : onClick}>
      {children}<span>{current}</span>{!compact && <WorkIcon name="chevron-down" width="12" height="12" />}
    </button>
    <WorkPopover id={id} label={'选择' + label} width={width ?? 240} placement={placement} onOpenChange={visible => {
      setOpen(visible);
      if (visible) setError('');
    }}>
      {open && <>
        {placement === 'side' && <strong className={styles.submenuHeading}>{label}</strong>}
        <WorkChoiceList label={label} options={options} selected={[value]} searchLabel={searchLabel}
          busy={busy} onSelect={next => void choose(next)} />
      </>}
      {error && <p role="alert" className={styles.error}>{error}</p>}
    </WorkPopover>
  </>;
}
