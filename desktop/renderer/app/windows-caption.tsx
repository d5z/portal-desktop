import styles from './windows-caption.module.scss';

export function WindowsCaption() {
  return (
    <header className={styles.bar} aria-hidden="true">
      {document.title}
    </header>
  );
}
