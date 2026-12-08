import * as Collapsible from '@radix-ui/react-collapsible';
import { Icon } from '../../shared/icons/icon';
import styles from './work.module.scss';

export function WorkCriteria({ label, values }: { label: string; values: string[] }) {
  return <Collapsible.Root className={styles.criteria} defaultOpen>
    <Collapsible.Trigger type="button" className={styles.criteriaHeading}>
      <Icon name="rail-work" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" />
      {label}<small>{values.length}</small><Icon name="chat-chevron-right" width="14" height="14" />
    </Collapsible.Trigger>
    <Collapsible.Content className={styles.criteriaDisclosure}>
      <WorkCriteriaList label={label} values={values} />
    </Collapsible.Content>
  </Collapsible.Root>;
}

export function WorkCriteriaList({ label, values }: { label: string; values: string[] }) {
  return <ol aria-label={label} className={styles.criteriaList}>{values.map((value, index) => {
    const numbered = /^\s*(C\d+)\s+([\s\S]+)$/i.exec(value);
    const text = numbered?.[2] ?? value;
    // Being's stored briefs may include a title, requirement level and reviewer.
    // Free-form criteria keep their original wording and punctuation.
    const [, title, level, reviewer, detail] = /^(.+?)[（(](必选|可选)(?:[，,、]\s*([^）)]+))?[）)](?:[ \t]*[：:]\s*|\s*\n\s*|$)([\s\S]*)$/.exec(text) ?? [];
    const longText = !title && text.length > 64;
    const sentence = longText && /^(.{1,64}?(?:[。！？]|[.!?](?=\s)))\s*([\s\S]+)$/.exec(text);
    const preview = sentence ? sentence[1] : longText ? text.slice(0, 48).trimEnd() + '…' : text;
    const [description, evidence] = detail?.split(/(?:^|(?<=[。；;\n]))\s*通过条件[：:]([\s\S]*)$/) ?? [];
    const expandable = reviewer || detail || longText;
    const summary = <>
      <small className={styles.criterionId}>{numbered?.[1] ?? 'C' + (index + 1)}</small>
      <span className={styles.criterionTitle}>{title ?? preview}</span>
      {level && <small className={styles.criterionLevel}>{level}</small>}
      {expandable && <Icon name="chat-chevron-right" width="14" height="14" />}
    </>;
    return <li key={value + index}>{expandable ? <Collapsible.Root>
      <Collapsible.Trigger type="button" className={styles.criterionRow}>{summary}</Collapsible.Trigger>
      <Collapsible.Content className={styles.criteriaDisclosure}>
        <div className={styles.criterionBody}>{reviewer && <small>{reviewer}</small>}{longText && <p>{sentence ? sentence[2] : text}</p>}{description && <p>{description}</p>}
          {evidence && <p><b>通过条件</b> {evidence}</p>}</div>
      </Collapsible.Content>
    </Collapsible.Root> : <div className={styles.criterionRow}>{summary}</div>}</li>;
  })}</ol>;
}
