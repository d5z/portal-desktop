import { localized } from '../../../shared/i18n';
import { t } from '../../locales/work';
import type { workCompletion } from '../../../shared/work/domain';
import WarmTooltip from '../../shared/components/react-bits/WarmTooltip';
import styles from './progress.module.scss';

const scopes = localized(() => ({
  goal: { label: t('topLevelTaskProgress'), basis: t('goalProgressHint') },
  project: { label: t('taskCompletion'), basis: t('projectProgressHint') },
  subtasks: { label: t('subtaskCompletion'), basis: t('subtaskProgressHint') },
  round: { label: t('taskCompletion'), basis: t('roundProgressHint') },
}));

export function WorkProgressRing({
  fraction,
  size = 16,
  checked,
}: {
  fraction: number;
  size?: 16 | 20;
  checked?: boolean;
}) {
  const center = size / 2;
  return (
    <svg
      className={styles.ring}
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      fill="none"
      strokeWidth={size === 16 ? 1.5 : 2}
      aria-hidden="true"
    >
      <circle className={styles.track} cx={center} cy={center} r={center - 2} />
      <circle
        className={styles.arc}
        cx={center}
        cy={center}
        r={center - 2}
        pathLength={1}
        transform={`rotate(-90 ${center} ${center})`}
        strokeLinecap="round"
        strokeDasharray="1 1"
        strokeDashoffset={1 - fraction}
        visibility={fraction ? undefined : 'hidden'}
      />
      {checked && (
        <path
          d="m-3.2 0 2.1 2.1 4.4-4.4"
          transform={`translate(${center} ${center})`}
          stroke="var(--green)"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

export function WorkProgress({
  completion,
  scope,
  size = 16,
  iconOnly,
}: {
  completion: ReturnType<typeof workCompletion>;
  scope: keyof ReturnType<typeof scopes>;
  size?: 16 | 20;
  iconOnly?: boolean;
}) {
  const { total, completed, denominator, label: counts } = completion;
  if (!total)
    return iconOnly ? null : (
      <span className={styles.empty} data-work-progress={scope}>
        {t('nothingToCountYet')}
      </span>
    );
  if (!denominator)
    return iconOnly ? null : (
      <span className={styles.empty} data-work-progress={scope}>
        {counts}
      </span>
    );
  const { label, basis } = scopes()[scope];
  return (
    <WarmTooltip
      content={
        <span className={styles.tooltip}>
          <span>{counts}</span>
          <span>{basis}</span>
        </span>
      }
      surfaceColor="var(--bg)"
      inkColor="var(--text)"
      arrow={false}
      gap={6}
      popDuration={0}
      popScale={1}
      popBlur={0}
    >
      <span
        className={styles.progress}
        data-work-progress={scope}
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuenow={completed}
        aria-valuemax={denominator}
        aria-valuetext={counts}
        tabIndex={0}
      >
        <WorkProgressRing size={size} fraction={completed / denominator} />
        {!iconOnly && scope === 'goal' && <span>{t('topLevelTasks')}</span>}
        {!iconOnly && <span>{counts}</span>}
      </span>
    </WarmTooltip>
  );
}
