import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { safePolygon, useFloating } from '@floating-ui/react';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { dropdownMenuPopover } from '../../shared/components/animate-ui/dropdown-menu-motion';
import { WorkIcon } from '../../shared/icons/work-icon';
import { WorkIconButton, WorkSearchField } from './controls';
import styles from './picker.module.scss';

export interface WorkChoice<Value extends string = string> {
  value: Value;
  label: string;
  detail?: string;
  icon?: ReactNode;
  disabled?: boolean;
  danger?: boolean;
  action?: string;
}

function workPopoverBounds(panel: HTMLElement) {
  const bounds = panel.closest('[data-work-popover-boundary]')?.getBoundingClientRect();
  return {
    left: Math.max(0, bounds?.left ?? 0) + 8,
    right: Math.min(innerWidth, bounds?.right ?? innerWidth) - 8,
    top: Math.max(0, bounds?.top ?? 0) + 8,
    bottom: Math.min(innerHeight, bounds?.bottom ?? innerHeight) - 8,
  };
}

function workSubmenuPosition(menu: HTMLElement, width: number) {
  const parent = menu.getBoundingClientRect();
  const fits = (left: number, right: number) =>
    parent.left - left >= width + 8 || right - parent.right >= width + 8;
  const bounds = workPopoverBounds(menu);
  const { left, right } = fits(bounds.left, bounds.right)
    ? bounds
    : { left: 8, right: innerWidth - 8 };
  const side =
    parent.left - left >= width + 8
      ? 'left'
      : right - parent.right >= width + 8
        ? 'right'
        : 'stacked';
  return { side, parent, left, right };
}

function placeWorkPopover(panel: HTMLElement, anchor: HTMLElement) {
  const rect = anchor.getBoundingClientRect();
  const { left, right, top, bottom } = workPopoverBounds(panel);
  const parentMenu =
    panel.dataset.placement === 'side' ? anchor.closest<HTMLElement>('[popover]') : null;
  const width = Number.parseFloat(panel.style.getPropertyValue('--work-picker-width'));
  if (parentMenu) {
    const { side, parent, left, right } = workSubmenuPosition(parentMenu, width);
    const start =
      side === 'left' ? parent.left - width - 8 : side === 'right' ? parent.right + 8 : parent.left;
    const anchorTop = Math.max(top, side === 'stacked' ? parent.top : rect.top);
    panel.dataset.side = side;
    panel.style.setProperty('--work-popover-start', left + 'px');
    panel.style.setProperty('--work-popover-end', right + 'px');
    panel.style.setProperty('--work-popover-parent-width', parent.width + 'px');
    panel.style.setProperty('--work-popover-side-start', start + 'px');
    panel.style.setProperty('--work-popover-edge', anchorTop + 'px');
    panel.style.setProperty('--work-popover-room-below', bottom - anchorTop + 'px');
    panel.style.setProperty('--work-popover-available', bottom - top + 'px');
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
  panel.style.setProperty(
    '--work-popover-edge',
    `${opensAbove ? innerHeight - upperEdge : lowerEdge}px`,
  );
  panel.style.setProperty(
    '--work-popover-available',
    `${Math.max(0, opensAbove ? above : below)}px`,
  );
}

export function WorkPopover({
  id,
  label,
  onOpenChange,
  initialFocus,
  fallbackFocus,
  children,
  className,
  align = 'start',
  onClick,
  width,
  placement,
  onSubmenuHover,
  submenuWidth,
}: {
  id: string;
  label: string;
  onOpenChange?: (open: boolean) => void;
  initialFocus?: string;
  children: ReactNode;
  className?: string;
  fallbackFocus?: () => HTMLElement | null;
  align?: 'start' | 'end';
  onClick?: ComponentProps<'div'>['onClick'];
  width?: number;
  placement?: 'side';
  onSubmenuHover?: (row: HTMLElement) => void;
  submenuWidth?: number | ((row: HTMLElement) => number | undefined);
}) {
  const opener = useRef<HTMLElement | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const { context } = useFloating();
  const hoverOrigin = useRef<{ row: HTMLElement; x: number; y: number } | undefined>(undefined);
  const hoverTimer = useRef(0);
  const hoverOpened = useRef(false);
  useEffect(() => () => window.clearTimeout(hoverTimer.current), [open]);
  const close = (element: HTMLElement) => {
    element.hidePopover();
    const source = opener.current;
    if (source?.isConnected) source.focus({ preventScroll: true });
    if (!source || document.activeElement !== source)
      fallbackFocus?.()?.focus({ preventScroll: true });
  };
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
  return (
    <div
      ref={panel}
      id={id}
      popover="auto"
      role="dialog"
      aria-label={label}
      data-align={align}
      data-placement={placement}
      {...dropdownMenuPopover}
      style={
        width
          ? ({ '--work-picker-width': `${width}px` } as ComponentProps<'div'>['style'])
          : undefined
      }
      className={[styles.surface, styles.popover, className].filter(Boolean).join(' ')}
      onClick={onClick}
      onPointerMove={(event) => {
        if (event.pointerType !== 'mouse' || event.buttons) return;
        const menu = event.currentTarget;
        const row = (event.target as Element).closest<HTMLElement>('[data-work-submenu]');
        window.clearTimeout(hoverTimer.current);
        if (
          !row ||
          row.closest('[popover]') !== menu ||
          row.matches(':disabled, [aria-disabled="true"]')
        )
          return;
        const targetMenu = row instanceof HTMLButtonElement ? row.popoverTargetElement : null;
        const submenu = targetMenu instanceof HTMLElement ? targetMenu : null;
        const childWidth = submenu
          ? Number.parseFloat(submenu.style.getPropertyValue('--work-picker-width'))
          : typeof submenuWidth === 'function'
            ? submenuWidth(row)
            : submenuWidth;
        if (!childWidth || workSubmenuPosition(menu, childWidth).side === 'stacked') return;
        const { clientX: x, clientY: y } = event;
        const previous = hoverOrigin.current;
        const show = () => {
          hoverOrigin.current = { row, x, y };
          if (submenu && !submenu.matches(':popover-open')) {
            submenu.dataset.workHoverOpen = '';
            (
              submenu as HTMLElement & { showPopover(options: { source: HTMLElement }): void }
            ).showPopover({ source: row });
          } else if (!submenu) onSubmenuHover?.(row);
        };
        const active = menu.querySelector<HTMLElement>('[data-placement="side"]:popover-open');
        const side = active?.dataset.side;
        if (
          previous &&
          previous.row !== row &&
          active &&
          (side === 'left' ? x < previous.x : side === 'right' && x > previous.x)
        ) {
          let inside = true;
          safePolygon({ requireIntent: false, buffer: 4 })({
            ...context,
            x: previous.x,
            y: previous.y,
            placement: side === 'left' ? 'left' : 'right',
            elements: { ...context.elements, domReference: previous.row, floating: active },
            onClose: () => {
              inside = false;
            },
          })(event.nativeEvent);
          if (inside) {
            hoverTimer.current = window.setTimeout(() => {
              if (row.matches(':hover') && menu.matches(':popover-open')) show();
            }, 180);
            return;
          }
        }
        show();
      }}
      onBeforeToggle={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.newState !== 'open') {
          hoverOrigin.current = undefined;
          window.clearTimeout(hoverTimer.current);
          dropdownMenuPopover.onBeforeToggle(event);
          return;
        }
        hoverOpened.current = event.currentTarget.hasAttribute('data-work-hover-open');
        delete event.currentTarget.dataset.workHoverOpen;
        const source =
          (event.nativeEvent as ToggleEvent & { source?: Element }).source ??
          document.activeElement;
        opener.current = source instanceof HTMLElement ? source : null;
        if (opener.current) placeWorkPopover(event.currentTarget, opener.current);
        dropdownMenuPopover.onBeforeToggle(event);
      }}
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229)
          return;
        if (
          event.key === 'ArrowLeft' &&
          placement === 'side' &&
          !(event.target instanceof HTMLInputElement)
        ) {
          event.preventDefault();
          event.stopPropagation();
          close(event.currentTarget);
          return;
        }
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        const child = event.currentTarget.querySelector<HTMLElement>(
          '[data-placement="side"]:popover-open',
        );
        if (child) child.hidePopover();
        else close(event.currentTarget);
      }}
      onToggle={(event) => {
        if (event.target !== event.currentTarget) return;
        const element = event.currentTarget;
        const open = event.newState === 'open';
        setOpen(open);
        if (open) {
          onOpenChange?.(true);
          if (initialFocus && !hoverOpened.current)
            requestAnimationFrame(() => {
              if (element.matches(':popover-open'))
                Array.from(element.querySelectorAll<HTMLElement>(initialFocus))
                  .find((target) => target.getClientRects().length)
                  ?.focus({ preventScroll: true });
            });
        } else {
          const transitions = element.getAnimations();
          if (!transitions.length) onOpenChange?.(false);
          else
            void Promise.allSettled(transitions.map((transition) => transition.finished)).then(
              () => {
                if (
                  panel.current === element &&
                  !element.matches(':popover-open') &&
                  !element.getAnimations().some((animation) => animation.playState === 'running')
                )
                  onOpenChange?.(false);
              },
            );
        }
      }}
    >
      {placement === 'side' && (
        <button
          type="button"
          className={styles.submenuBack}
          onClick={(event) => close(event.currentTarget.parentElement!)}
        >
          <WorkIcon name="chevron-left" width="14" height="14" />
          {t('goUpOneLevel')}
        </button>
      )}
      {children}
    </div>
  );
}

export function WorkChoiceList<Value extends string>({
  label,
  options,
  selected,
  onSelect,
  searchLabel,
  multiple,
  drillDown,
  hoverSubmenu,
  busy,
  createOption,
  clearSearchOnSelect,
  autoFocus = true,
}: {
  label: string;
  options: readonly WorkChoice<Value>[];
  selected?: readonly Value[];
  onSelect: (value: Value) => void;
  hoverSubmenu?: boolean;
  searchLabel?: string;
  multiple?: boolean;
  drillDown?: boolean;
  busy?: boolean;
  autoFocus?: boolean;
  createOption?: (query: string) => WorkChoice<Value> | undefined;
  clearSearchOnSelect?: boolean;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState<Value>();
  const search = query.trim().toLocaleLowerCase();
  const matched = search
    ? options.filter((option) =>
        [option.label, option.detail || ''].some((text) =>
          text.toLocaleLowerCase().includes(search),
        ),
      )
    : options;
  const create = search && createOption?.(query.trim());
  const matches = create ? [...matched, create] : matched;
  const available = matches.filter((option) => !option.disabled);
  const active =
    available.find((option) => option.value === cursor) ||
    available.find((option) => selected?.includes(option.value)) ||
    available[0];
  const activeIndex = active ? matches.indexOf(active) : -1;
  const activeId = activeIndex >= 0 ? id + '-' + activeIndex : undefined;
  const pointerMoved = useRef(false);
  const clearSearch = () => {
    pointerMoved.current = false;
    setQuery('');
    setCursor(undefined);
    if (list.current) list.current.scrollTop = 0;
  };
  const select = (value: Value) => {
    if (clearSearchOnSelect && query) clearSearch();
    onSelect(value);
  };

  useLayoutEffect(() => {
    if (autoFocus) (input.current || list.current)?.focus({ preventScroll: true });
  }, [autoFocus]);
  useLayoutEffect(() => {
    if (!activeId || pointerMoved.current) return;
    list.current?.querySelector<HTMLElement>('[data-active]')?.scrollIntoView({ block: 'nearest' });
  }, [activeId]);

  const keyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) {
      event.stopPropagation();
      return;
    }
    if (event.key === 'Enter' || (event.key === 'ArrowRight' && hoverSubmenu && !query)) {
      event.preventDefault();
      if (active && !busy) select(active.value);
      return;
    }
    if (!available.length || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
    event.preventDefault();
    pointerMoved.current = false;
    const index = active ? available.indexOf(active) : 0;
    const next =
      event.key === 'ArrowDown'
        ? (index + 1) % available.length
        : (index + available.length - 1) % available.length;
    setCursor(available[next].value);
  };

  return (
    <div className={styles.choices}>
      {searchLabel && (
        <WorkSearchField
          clear={query ? clearSearch : undefined}
          clearLabel={commonText('clearSearch')}
        >
          <input
            ref={input}
            type="search"
            role="combobox"
            aria-label={searchLabel}
            aria-controls={id}
            aria-expanded="true"
            aria-autocomplete="list"
            aria-activedescendant={activeId}
            autoComplete="off"
            placeholder={searchLabel}
            value={query}
            onChange={(event) => {
              pointerMoved.current = false;
              setQuery(event.target.value);
              setCursor(undefined);
              if (list.current) list.current.scrollTop = 0;
            }}
            onKeyDown={keyDown}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={() => {
              composing.current = false;
            }}
          />
        </WorkSearchField>
      )}
      <div
        ref={list}
        id={id}
        className={styles.list}
        role="listbox"
        aria-label={label}
        aria-busy={busy || undefined}
        data-icons={options.some((option) => option.icon) || !!(create && create.icon) || undefined}
        data-actions={options.some((option) => option.action) || undefined}
        aria-multiselectable={multiple || undefined}
        aria-activedescendant={searchLabel ? undefined : activeId}
        tabIndex={searchLabel ? -1 : 0}
        onKeyDown={searchLabel ? undefined : keyDown}
        onPointerMove={(event) => {
          const row = (event.target as HTMLElement).closest<HTMLElement>('[data-choice]');
          if (!row || row.getAttribute('aria-disabled') === 'true') return;
          pointerMoved.current = true;
          setCursor(matches[Number(row.dataset.choice)]?.value);
        }}
      >
        {matches.map((option, index) => {
          const checked = selected?.includes(option.value) ?? false;
          return (
            <div
              id={id + '-' + index}
              key={option.value}
              role="option"
              data-choice={index}
              data-value={option.value}
              aria-selected={checked}
              aria-disabled={option.disabled || busy || undefined}
              data-active={index === activeIndex || undefined}
              data-danger={option.danger || undefined}
              className={styles.option}
              data-work-submenu={hoverSubmenu || undefined}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                if (!option.disabled && !busy) select(option.value);
              }}
            >
              <span className={styles.optionIcon} aria-hidden="true">
                {option.icon}
              </span>
              <span className={styles.optionText}>
                <strong title={option.label}>{option.label}</strong>
                {option.detail && (
                  <small
                    title={option.detail}
                    dir={/^(?:\/|[a-z]:[\\/]|\\\\)/i.test(option.detail) ? 'rtl' : undefined}
                  >
                    <bdi>{option.detail}</bdi>
                  </small>
                )}
              </span>
              <span className={styles.optionEnd}>
                {checked && !hoverSubmenu && (
                  <WorkIcon className={styles.checkmark} name="check" width="14" height="14" />
                )}
                {option.action ? (
                  <small className={styles.choiceAction}>{option.action}</small>
                ) : (
                  drillDown &&
                  (!checked || hoverSubmenu) && (
                    <WorkIcon name="chevron-right" width="12" height="12" />
                  )
                )}
              </span>
            </div>
          );
        })}
        {!matches.length && (
          <p role="status" className={styles.empty}>
            {search ? t('noMatchingOptions') : t('noOptionsAvailable')}
          </p>
        )}
      </div>
    </div>
  );
}

export function WorkFieldPicker<Value extends string>({
  label,
  value,
  options,
  onChange,
  searchLabel,
  disabled,
  children,
  className,
  compact,
  iconOnly,
  description,
  width,
  onClick,
  placement,
  filterButton,
  active,
}: {
  label: string;
  value: Value;
  options: readonly WorkChoice<Value>[];
  onChange: (value: Value) => void | Promise<unknown>;
  searchLabel?: string;
  disabled?: boolean;
  children?: ReactNode;
  className?: string;
  compact?: boolean;
  iconOnly?: boolean;
  description?: string;
  width?: number;
  onClick?: ComponentProps<'button'>['onClick'];
  placement?: 'side';
  filterButton?: boolean;
  active?: boolean;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const current = options.find((option) => option.value === value)?.label || value;
  const summary = description ? current + ' · ' + description : current;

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

  return (
    <>
      {filterButton ? (
        <WorkIconButton
          ref={trigger}
          icon="filter"
          className={className}
          label={label}
          title={label + ' · ' + current}
          compact
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-busy={busy || undefined}
          aria-disabled={busy || undefined}
          data-filter-active={active || undefined}
          popoverTarget={id}
          disabled={disabled}
          onClick={busy ? (event) => event.preventDefault() : undefined}
        />
      ) : (
        <button
          ref={trigger}
          type="button"
          className={className}
          title={iconOnly || placement === 'side' ? undefined : label + ' · ' + summary}
          aria-label={label}
          aria-description={iconOnly ? summary : undefined}
          data-warm-tooltip={iconOnly ? summary : undefined}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-busy={busy || undefined}
          aria-disabled={busy || undefined}
          data-value={value}
          data-work-submenu={placement === 'side' || undefined}
          popoverTarget={id}
          disabled={disabled}
          onKeyDown={(event) => {
            if (placement === 'side' && event.key === 'ArrowRight') {
              event.preventDefault();
              event.currentTarget.click();
            }
          }}
          onClick={(event) => {
            if (busy) {
              event.preventDefault();
              return;
            }
            onClick?.(event);
            const submenu = document.getElementById(id);
            if (placement === 'side' && submenu?.matches(':popover-open')) {
              event.preventDefault();
              requestAnimationFrame(() =>
                submenu
                  .querySelector<HTMLElement>('input, [role="listbox"]')
                  ?.focus({ preventScroll: true }),
              );
            }
          }}
        >
          {children}
          {!iconOnly && (
            <>
              <span>{current}</span>
              {!compact && (
                <WorkIcon
                  name={placement === 'side' ? 'chevron-right' : 'chevron-down'}
                  width="12"
                  height="12"
                />
              )}
            </>
          )}
        </button>
      )}
      <WorkPopover
        id={id}
        label={t('chooseLabel', { label })}
        width={width ?? 240}
        placement={placement}
        initialFocus={placement === 'side' ? 'input, [role="listbox"]' : undefined}
        onOpenChange={(visible) => {
          setOpen(visible);
          if (visible) setError('');
        }}
      >
        {open && (
          <>
            {placement === 'side' && <strong className={styles.submenuHeading}>{label}</strong>}
            <WorkChoiceList
              label={label}
              options={options}
              selected={[value]}
              searchLabel={searchLabel}
              autoFocus={placement !== 'side'}
              busy={busy}
              onSelect={(next) => void choose(next)}
            />
          </>
        )}
        {error && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
      </WorkPopover>
    </>
  );
}

export function WorkMenuSetting<Value extends string>({
  label,
  value,
  options,
  onChange,
  children,
}: {
  label: string;
  value: Value;
  options: readonly WorkChoice<Value>[];
  onChange: (value: Value) => void;
  children?: ReactNode;
}) {
  return (
    <div className={styles.setting}>
      <WorkFieldPicker
        label={label}
        value={value}
        options={options}
        onChange={onChange}
        placement="side"
        width={180}
        className={styles.settingTrigger}
      >
        <span className={styles.settingLabel}>{label}</span>
      </WorkFieldPicker>
      {children}
    </div>
  );
}
