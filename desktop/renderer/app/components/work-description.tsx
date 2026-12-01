import styles from './work.module.scss';

export function WorkDescription({ text, label }: { text: string; label: string }) {
  if (text.length <= 220 && text.split('\n').length <= 3) return <p className={styles.itemDescription}>{text}</p>;
  return <div className={styles.longDescription}>
    <p className={styles.itemDescription} aria-hidden="true">{text}</p>
    <details><summary>{label}</summary><p className={styles.itemDescription}>{text}</p></details>
  </div>;
}
