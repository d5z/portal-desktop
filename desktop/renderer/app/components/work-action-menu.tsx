import * as Menu from '@radix-ui/react-menu';
import { useCallback, useRef, useState, type ReactNode } from 'react';
import { Icon, type IconName } from '../../shared/icons/icon';
import { IconButton } from '../../shared/components/icon-button';
import styles from './work.module.scss';

export type WorkMenuAction = { label: string; icon: IconName; run?: () => void; danger?: boolean; checked?: boolean; priority?: string; color?: string };
export type WorkMenuGroup = { label: string; icon: IconName; choices: WorkMenuAction[]; detail?: string };

function WorkActionItem({ action }: { action: WorkMenuAction }) {
  return <Menu.Item className={styles.menuItem}
    role={action.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={action.checked}
    data-danger={action.danger || undefined} disabled={!action.run} onSelect={action.checked ? undefined : action.run}>
    <Icon name={action.icon} width="15" height="15" data-priority-glyph={action.priority} style={action.color ? { color: action.color } : undefined} /><span>{action.label}</span>
    {action.checked && <Icon name="chat-check" width="14" height="14" />}
  </Menu.Item>;
}

export function WorkToolbarMenu({ label, actions, secondary, beforeOpen }: {
  label: string; actions: WorkMenuAction[]; secondary: (WorkMenuAction | WorkMenuGroup)[]; beforeOpen?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return <Menu.Root open={open} onOpenChange={setOpen} modal={false}>
    <Menu.Anchor asChild><IconButton ref={trigger} label={label} aria-haspopup="menu" aria-expanded={open}
      onPointerDown={() => { if (!open) beforeOpen?.(); }}
      onClick={() => setOpen(!open)}
      onKeyDown={event => {
        if (['ArrowDown', 'Enter', ' '].includes(event.key)) {
          event.preventDefault();
          if (!open) beforeOpen?.();
          setOpen(true);
        }
      }}>
      <Icon name="lucide-ellipsis" width="17" height="17" />
    </IconButton></Menu.Anchor>
    <Menu.Portal><Menu.Content className={styles.menuSurface} aria-label={label} align="end" sideOffset={6} collisionPadding={8} loop
      onKeyDownCapture={event => {
        if (event.key === 'Tab') { event.preventDefault(); setOpen(false); trigger.current?.focus({ preventScroll: true }); }
      }}
      onInteractOutside={event => { if (trigger.current?.contains(event.target as Node)) event.preventDefault(); }}
      onCloseAutoFocus={event => {
        event.preventDefault();
        if (document.activeElement === document.body) trigger.current?.focus({ preventScroll: true });
      }}>
      {actions.map(action => <WorkActionItem key={action.label} action={action} />)}
      {actions.length > 0 && secondary.length > 0 && <Menu.Separator className={styles.menuSeparator} />}
      {secondary.map(entry => <WorkMenuEntry key={entry.label} entry={entry} />)}
    </Menu.Content></Menu.Portal>
  </Menu.Root>;
}

export function WorkSubmenu({ label, icon, children, count, detail }: { label: string; icon: IconName; children: ReactNode; count?: number; detail?: string }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLDivElement>(null);
  const trackSide = useCallback((panel: HTMLDivElement | null) => {
    if (!panel) return;
    const update = () => { if (trigger.current) trigger.current.dataset.side = panel.dataset.side; };
    update();
    const observer = new MutationObserver(update);
    observer.observe(panel, { attributes: true, attributeFilter: ['data-side'] });
    return () => observer.disconnect();
  }, []);
  return <Menu.Sub open={open} onOpenChange={setOpen}>
    <Menu.SubTrigger ref={trigger} className={styles.menuItem} textValue={label} aria-label={label}>
      <Icon name={icon} width="15" height="15" /><span>{label}</span>
      {detail && <small>{detail}</small>}{!!count && <small>{count}</small>}
      <Icon name="lucide-chevron-right" width="13" height="13" />
    </Menu.SubTrigger>
    <Menu.Portal><Menu.SubContent ref={trackSide} className={styles.menuSurface} aria-label={label} loop sideOffset={2} collisionPadding={6}>
      {children}
    </Menu.SubContent></Menu.Portal>
  </Menu.Sub>;
}

function WorkMenuEntry({ entry }: { entry: WorkMenuAction | WorkMenuGroup }) {
  if (!('choices' in entry)) return <WorkActionItem action={entry} />;
  return <WorkSubmenu label={entry.label} icon={entry.icon} detail={entry.detail}>
    {entry.choices.map(action => <WorkActionItem key={action.label} action={action} />)}
  </WorkSubmenu>;
}

export function WorkActionMenu({ label, entries, opener, x, y, close }: {
  label: string; entries: (WorkMenuAction | WorkMenuGroup)[]; opener: HTMLElement; x: number; y: number; close: () => void;
}) {
  return <Menu.Root open modal={false} onOpenChange={open => { if (!open) close(); }}>
    <Menu.Anchor virtualRef={{ current: { getBoundingClientRect: () => new DOMRect(x, y, 0, 0) } }} />
    <Menu.Portal><Menu.Content className={styles.menuSurface} aria-label={label} loop align="start" collisionPadding={6}
      onCloseAutoFocus={event => { event.preventDefault(); if (document.activeElement === document.body) opener.focus({ preventScroll: true }); }}
      onKeyDownCapture={event => {
        if (event.key === 'Tab') { event.preventDefault(); close(); opener.focus({ preventScroll: true }); }
      }}
      onContextMenu={event => event.preventDefault()}>
      {entries.map(entry => <WorkMenuEntry key={entry.label} entry={entry} />)}
    </Menu.Content></Menu.Portal>
  </Menu.Root>;
}
