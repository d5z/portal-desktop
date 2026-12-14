import { useEffect, useRef, useState } from 'react';
import type { ConfirmationAnswer, ConfirmationPrompt } from '../../../shared/confirmation';
import { Dialog } from './dialog';
import styles from './confirmation-dialog.module.scss';

export function ConfirmationDialog({ prompt, onAnswer, modal = true }: {
  prompt: ConfirmationPrompt;
  onAnswer: (answer: ConfirmationAnswer) => void;
  modal?: boolean;
}) {
  const [checked, setChecked] = useState(false);
  const cancel = () => onAnswer({ response: -1, checkboxChecked: false });
  return <Dialog open modal={modal} dismissOnBackdrop={false} onClose={cancel} backdropClassName={styles.backdrop}
    className={styles.dialog} aria-label={prompt.title}
    onKeyDown={event => {
      if (event.key !== 'Escape' || modal) return;
      event.stopPropagation();
      cancel();
    }}>
    <h2>{prompt.title}</h2>
    <p>{prompt.message}</p>
    {prompt.detail && <p className={styles.detail}>{prompt.detail}</p>}
    {prompt.checkboxLabel && <label className={styles.option}>
      <input type="checkbox" checked={checked} onChange={event => setChecked(event.target.checked)} />
      {prompt.checkboxLabel}
    </label>}
    <footer className={styles.actions}>
      {prompt.buttons.map((label, index) => <button key={label} type="button" autoFocus={index === 0}
        className={index === prompt.buttons.length - 1 ? styles.primary : styles.secondary}
        onClick={() => onAnswer({ response: index, checkboxChecked: checked })}>{label}</button>)}
    </footer>
  </Dialog>;
}

export function useConfirmation(prompt: ConfirmationPrompt) {
  const [open, setOpen] = useState(false);
  const pending = useRef<((confirmed: boolean) => void) | undefined>(undefined);
  useEffect(() => () => { pending.current?.(false); pending.current = undefined; }, []);
  const confirm = useRef(() => {
    if (pending.current) return Promise.resolve(false);
    return new Promise<boolean>(resolve => { pending.current = resolve; setOpen(true); });
  }).current;
  const dialog = open && <ConfirmationDialog prompt={prompt} onAnswer={({ response }) => {
    const resolve = pending.current;
    pending.current = undefined;
    setOpen(false);
    resolve?.(response === 1);
  }} />;
  return { confirm, dialog };
}
