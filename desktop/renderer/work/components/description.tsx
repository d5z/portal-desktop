import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { WorkModel } from '../models/work';
import styles from './item-details.module.scss';
import layout from '../work.module.scss';

export function WorkDescription({
  work,
  label,
  limit,
  children,
}: {
  work: WorkModel;
  label: string;
  limit: number;
  children: ReactNode;
}) {
  const id = useId();
  const reading = useRef<HTMLDivElement>(null);
  const disclosure = work.collapsible(label);
  const [expanded, setExpanded] = useState(disclosure.defaultOpen);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const content = reading.current!.firstElementChild!;
    const measure = () => setOverflows(content.getBoundingClientRect().height > limit);
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(content);
    return () => observer.disconnect();
  }, [limit]);
  const toggle = (open: boolean) => {
    setExpanded(open);
    disclosure.onOpenChange(open);
  };
  const collapsed = overflows && !expanded;
  return (
    <>
      <div
        id={id}
        ref={reading}
        className={styles.descriptionReading}
        data-collapsed={collapsed || undefined}
        style={{ maxBlockSize: collapsed ? limit : undefined }}
        onFocusCapture={() => {
          if (collapsed) toggle(true);
        }}
      >
        <div>{children}</div>
      </div>
      {overflows && (
        <button
          type="button"
          className={styles.textAction}
          aria-controls={id}
          aria-expanded={expanded}
          onClick={() => toggle(!expanded)}
        >
          {expanded ? commonText('collapse') : t('expand')}
          {label}
        </button>
      )}
    </>
  );
}

export function WorkCriterion({ value, index }: { value: string; index: number }) {
  const numbered = /^\s*(C\d+)\s+([\s\S]+)$/i.exec(value);
  const text = numbered?.[2] ?? value;
  // Being's stored briefs may include a title, requirement level and reviewer.
  // Free-form criteria keep their original wording and punctuation.
  const [, title, level, reviewer, detail] =
    /^(.+?)[（(](必选|可选)(?:[，,、]\s*([^）)]+))?[）)](?:[ \t]*[：:]\s*|\s*\n\s*|$)([\s\S]*)$/.exec(
      text,
    ) ?? [];
  const [description, evidence] =
    detail?.split(/(?:^|(?<=[。；;\n]))\s*通过条件[：:]([\s\S]*)$/) ?? [];
  const id = numbered?.[1] ?? 'C' + (index + 1);
  const titleIsId = title === id && !!description;
  return (
    <div>
      <div className={layout.criterionRow}>
        <small className={layout.criterionId}>{id}</small>
        <span className={layout.criterionTitle}>{titleIsId ? description : (title ?? text)}</span>
        {level && <small className={layout.criterionLevel}>{level}</small>}
      </div>
      {(reviewer || (!titleIsId && description) || evidence) && (
        <div className={layout.criterionBody}>
          {reviewer && <small>{reviewer}</small>}
          {!titleIsId && description && <p>{description}</p>}
          {evidence && (
            <p>
              <b>{t('passCriteria')}</b> {evidence}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export function WorkCriteriaList({
  label,
  values,
  evidence,
}: {
  label: string;
  values: string[];
  evidence?: (index: number) => ReactNode;
}) {
  return (
    <ol aria-label={label} className={layout.criteriaList}>
      {values.map((value, index) => (
        <li key={value + index}>
          <WorkCriterion value={value} index={index} />
          {evidence?.(index)}
        </li>
      ))}
    </ol>
  );
}
