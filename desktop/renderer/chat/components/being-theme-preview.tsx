import { t } from '../../locales/chat';
import { readBeingThemeProposal, type BeingThemeProposal } from '../../../shared/theme';
import styles from './being-theme-preview.module.scss';

export function extractBeingThemePreview(text: string) {
  const block = /^\x60{3}being-theme[ \t]*\r?\n([^]*?)\r?\n\x60{3}[ \t]*$/m.exec(text);
  if (!block) return;
  const body = text.replace(block[0], '').trim();
  if (block[1].length > 1024) return { body, proposal: undefined };
  try {
    return { body, proposal: readBeingThemeProposal(JSON.parse(block[1])) };
  } catch {
    return { body, proposal: undefined };
  }
}

export function BeingThemePreview({
  proposal,
  apply,
}: {
  proposal: BeingThemeProposal;
  apply: () => void;
}) {
  const swatches = [
    [t('background'), proposal.surface],
    [t('foreground'), proposal.foreground],
    [t('accent'), proposal.accent],
  ];
  return (
    <section className={styles.card} aria-label={t('themePreview')}>
      <div
        className={styles.sample}
        style={{ backgroundColor: proposal.surface, color: proposal.foreground }}
      >
        <strong>{proposal.variant === 'light' ? t('lightTheme') : t('darkTheme')}</strong>
        <span>{t('startWithAnIdea')}</span>
        <span
          className={styles.accent}
          style={{ backgroundColor: proposal.accent }}
          aria-hidden="true"
        />
      </div>
      <dl className={styles.swatches}>
        {swatches.map(([label, color]) => (
          <div key={label}>
            <dt>
              <span style={{ backgroundColor: color }} aria-hidden="true" />
              {label}
            </dt>
            <dd>{color.toUpperCase()}</dd>
          </div>
        ))}
      </dl>
      <button type="button" className={styles.apply} onClick={apply}>
        {t('applyTheme')}
      </button>
    </section>
  );
}
