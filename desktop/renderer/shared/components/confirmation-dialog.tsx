import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConfirmationAnswer, ConfirmationPrompt } from '../../../shared/host/window';
import { Dialog } from './dialog';
import styles from './confirmation-dialog.module.scss';

export function ConfirmationDialog({
  prompt,
  onAnswer,
  modal = true,
}: {
  prompt: ConfirmationPrompt;
  onAnswer: (answer: ConfirmationAnswer) => void;
  modal?: boolean;
}) {
  const [checked, setChecked] = useState(false);
  const cancel = () => onAnswer({ response: -1, checkboxChecked: false });
  const detail = prompt.detail;
  return (
    <Dialog
      open
      modal={modal}
      dismissOnBackdrop={false}
      onClose={cancel}
      backdropClassName={styles.backdrop}
      className={styles.dialog}
      aria-label={prompt.title}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || modal) return;
        event.stopPropagation();
        cancel();
      }}
    >
      <h2>{prompt.title}</h2>
      <p>{prompt.message}</p>
      {typeof detail === 'object' ? (
        <div className={styles.preview} role="region" aria-label={prompt.message} tabIndex={0}>
          <p>{detail.intro}</p>
          <ul>
            {detail.entries.map(({ id, heading, text }) => (
              <li key={id}>
                {'\n\n'}
                <strong>{heading}</strong>
                {'\n'}
                <span>{text}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        detail && <p className={styles.detail}>{detail}</p>
      )}
      {prompt.checkboxLabel && (
        <label className={styles.option}>
          <input
            type="checkbox"
            checked={checked}
            onChange={(event) => setChecked(event.target.checked)}
          />
          {prompt.checkboxLabel}
        </label>
      )}
      <footer className={styles.actions}>
        {prompt.buttons.map((label, index) => (
          <button
            key={label}
            type="button"
            autoFocus={index === 0}
            className={index === prompt.buttons.length - 1 ? styles.primary : styles.secondary}
            onClick={() => onAnswer({ response: index, checkboxChecked: checked })}
          >
            {label}
          </button>
        ))}
      </footer>
    </Dialog>
  );
}

export function useConfirmation({ modal = true } = {}) {
  const [prompt, setPrompt] = useState<ConfirmationPrompt>();
  const pending = useRef<((confirmed: boolean) => void) | undefined>(undefined);
  const confirm = useCallback((next: ConfirmationPrompt) => {
    if (pending.current) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      pending.current = resolve;
      setPrompt(next);
    });
  }, []);
  const finish = useCallback((confirmed: boolean) => {
    const resolve = pending.current;
    if (!resolve) return;
    pending.current = undefined;
    setPrompt(undefined);
    resolve(confirmed);
  }, []);
  const cancel = useCallback(() => finish(false), [finish]);
  useEffect(
    () => () => {
      pending.current?.(false);
      pending.current = undefined;
    },
    [],
  );
  const dialog = prompt && (
    <ConfirmationDialog
      prompt={prompt}
      modal={modal}
      onAnswer={({ response }) => finish(response === 1)}
    />
  );
  return { confirm, cancel, dialog };
}
