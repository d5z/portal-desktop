import { CopySuccessText } from './copy-feedback';
import { WorkIcon } from '../icons/work-icon';
import { useLayoutEffect, useRef } from 'react';
import styles from './toast.module.scss';

export function Toast({
  message,
  copied,
  tone,
  quiet,
}: {
  message: string;
  copied?: boolean;
  tone?: 'error' | 'sync' | 'warning';
  quiet?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const toast = ref.current;
    if (!toast) return;
    if (message) {
      if (!toast.matches(':popover-open')) toast.showPopover();
    } else if (toast.matches(':popover-open')) toast.hidePopover();
  }, [message]);
  return (
    <div
      ref={ref}
      id="toast"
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
    </div>
  );
}
