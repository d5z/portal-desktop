import { useLayoutEffect, useRef } from 'react';
import { mountEnvelope, type EnvelopeActions } from './motion';
import template from './paper.html?raw';
import css from './paper.scss?inline';
import { t } from '../../locales/home-access';
import styles from './letter.module.scss';

export default function Envelope(actions: EnvelopeActions) {
  const dialog = useRef<HTMLDialogElement>(null);
  // Refreshing Home can replace the request session while the letter stays open.
  const latest = useRef(actions);
  useLayoutEffect(() => {
    latest.current = actions;
  });
  useLayoutEffect(() => {
    const modal = dialog.current!;
    const host = modal.firstElementChild!;
    const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
    // Only static, bundled artwork enters the template. Home text uses textContent.
    root.innerHTML = template;
    const style = document.createElement('style');
    style.textContent = css;
    root.prepend(style);
    modal.showModal();
    const dispose = mountEnvelope(root, {
      ...latest.current,
      prepareArchive: (unread) => latest.current.prepareArchive(unread),
      confirm: () => latest.current.confirm(),
      complete: () => latest.current.complete(),
      refresh: () => latest.current.refresh(),
      manage: () => latest.current.manage(),
      logout: () => latest.current.logout(),
      close: latest.current.close ? () => latest.current.close?.() : undefined,
    });
    return () => {
      dispose();
      modal.close();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className={styles.dialog}
      aria-label={t('letterTitle')}
      onCancel={(event) => event.preventDefault()}
    >
      <div />
    </dialog>
  );
}
