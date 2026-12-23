import { useId, useRef, type MouseEvent } from 'react';
import { t } from '../../locales/app';
import { t as commonText } from '../../shared/locales/common';
import { Icon } from '../../shared/icons/icon';
import styles from '../../shared/components/permissions.module.scss';

export function DeclineButton({
  intent = 'deny',
  busy,
  onClick,
}: {
  intent?: 'deny' | 'cancel' | 'stop';
  busy?: boolean;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button type="button" aria-disabled={busy} data-approval-action="deny" onClick={onClick}>
      {intent === 'cancel' ? commonText('cancel') : intent === 'stop' ? t('nativeStop') : t('deny')}
    </button>
  );
}

export function AllowOptions({
  busy,
  attach,
  once,
  always,
}: {
  busy: boolean;
  attach?: (button: HTMLButtonElement | null) => void;
  once: (event: MouseEvent<HTMLButtonElement>) => void;
  always: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const menuId = useId();
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <div className={styles.allowSplit}>
      <button
        type="button"
        ref={attach}
        className="primary"
        disabled={busy}
        data-approval-action="allow"
        onClick={once}
      >
        {t('taskOnly')}
      </button>
      <button
        type="button"
        ref={trigger}
        className="primary"
        disabled={busy}
        data-approval-action="allow-options"
        aria-label={t('allowOptions')}
        aria-haspopup="menu"
        popoverTarget={menuId}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            event.currentTarget.click();
          }
        }}
      >
        <Icon name="chat-chevron-down" width="16" height="16" />
      </button>
      <div
        id={menuId}
        ref={menu}
        popover="auto"
        role="menu"
        aria-label={t('allowOptions')}
        className={`${styles.menu} ${styles.allowMenu}`}
        onKeyDown={(event) => {
          if (event.key === 'Tab') {
            menu.current?.hidePopover();
            trigger.current?.focus();
            return;
          }
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const [first, last] = event.currentTarget.querySelectorAll('button');
          const start =
            event.key === 'Home' || (event.key !== 'End' && document.activeElement === last);
          (start ? first : last).focus();
        }}
      >
        <button
          type="button"
          role="menuitem"
          ref={(button) => {
            // Native popover focus must be ready before the next key event.
            if (button) button.autofocus = true;
          }}
          disabled={busy}
          onClick={(event) => {
            menu.current?.hidePopover();
            once(event);
          }}
        >
          {t('taskOnly')}
        </button>
        <button
          type="button"
          role="menuitem"
          data-approval-action="review-always"
          disabled={busy}
          onClick={(event) => {
            menu.current?.hidePopover();
            always(event);
          }}
        >
          {commonText('alwaysAllowOperation')}
        </button>
      </div>
    </div>
  );
}
