import { useLayoutEffect, useRef, type ComponentProps, type ReactNode } from 'react';

/** Keep the native modal stack, focus restoration, Escape and backdrop behavior. */
export function Dialog({
  open,
  onClose,
  busy = false,
  dismissOnBackdrop = true,
  modal = true,
  backdropClassName,
  children,
  ...props
}: Omit<ComponentProps<'dialog'>, 'open' | 'onClose' | 'closedby'> & {
  open: boolean;
  onClose: () => void;
  busy?: boolean;
  dismissOnBackdrop?: boolean;
  modal?: boolean;
  backdropClassName?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    if (open && !dialog.open) {
      if (modal) dialog.showModal();
      else dialog.show();
    } else if (!open && dialog.open) dialog.close();
    // Removing a still-open modal from the tree leaves Chromium's top-layer
    // backdrop painted until the next unrelated layout/paint.
    return () => {
      if (dialog.open) dialog.close();
    };
  }, [open, modal]);
  return (
    <>
      {open && !modal && (
        <div
          data-ui-dialog-backdrop
          className={backdropClassName}
          aria-hidden="true"
          onClick={dismissOnBackdrop && !busy ? onClose : undefined}
        />
      )}
      <dialog
        {...props}
        ref={ref}
        data-ui-dialog
        closedby={modal ? (dismissOnBackdrop && !busy ? 'any' : 'closerequest') : 'none'}
        aria-busy={busy || undefined}
        onCancel={(event) => {
          if (event.target !== event.currentTarget) return;
          event.preventDefault();
          if (!busy) onClose();
        }}
        onClose={(event) => {
          const dialog = ref.current;
          if (event.target !== event.currentTarget || !open || !dialog || dialog.open) return;
          // Chromium may force a native close after repeated Escape requests.
          // Keep the controlled dialog visible until the owner accepts dismissal
          // (for example after resolving an unsaved draft or an in-flight save).
          if (modal) dialog.showModal();
          else dialog.show();
          if (!busy) onClose();
        }}
      >
        {children}
      </dialog>
    </>
  );
}
