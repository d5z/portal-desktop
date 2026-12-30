import { CopySuccessText } from './copy-feedback';
import { WorkIcon } from '../icons/work-icon';
import { useLayoutEffect, useRef } from 'react';
import styles from './toast.module.scss';

export function Toast({
  id = 'toast',
  message,
  copied,
  tone,
  quiet,
  action,
}: {
  id?: string;
  message: string;
  copied?: boolean;
  tone?: 'error' | 'sync' | 'warning';
  quiet?: boolean;
  action?: { label: string; run(): void };
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const toast = ref.current;
    // A closing dialog can detach the portal before its ref moves the toast back to the page.
    if (!toast?.isConnected) return;
    if (message) {
      if (!toast.matches(':popover-open')) toast.showPopover();
    } else if (toast.matches(':popover-open')) toast.hidePopover();
  }, [message]);
  return (
    <div
      ref={ref}
      id={id}
      className={quiet ? `${styles.root} ${styles.quiet}` : styles.root}
      popover="manual"
      data-tone={tone}
      role={tone === 'error' ? 'alert' : 'status'}
      aria-atomic="true"
    >
      {quiet && message && (
        <WorkIcon
          name={tone === 'error' ? 'error' : copied ? 'check' : 'info'}
          width="16"
          height="16"
        />
      )}
      {copied && message ? <CopySuccessText>{message}</CopySuccessText> : message}
      {action && (
        <button type="button" onClick={action.run}>
          {action.label}
        </button>
      )}
    </div>
  );
}
