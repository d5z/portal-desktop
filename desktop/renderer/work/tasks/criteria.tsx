import styles from '../work.module.scss';

export function WorkCriteriaList({ label, values }: { label: string; values: string[] }) {
  return <ol aria-label={label} className={styles.criteriaList}>{values.map((value, index) => {
    const numbered = /^\s*(C\d+)\s+([\s\S]+)$/i.exec(value);
    const text = numbered?.[2] ?? value;
    // Being's stored briefs may include a title, requirement level and reviewer.
    // Free-form criteria keep their original wording and punctuation.
    const [, title, level, reviewer, detail] = /^(.+?)[（(](必选|可选)(?:[，,、]\s*([^）)]+))?[）)](?:[ \t]*[：:]\s*|\s*\n\s*|$)([\s\S]*)$/.exec(text) ?? [];
    const [description, evidence] = detail?.split(/(?:^|(?<=[。；;\n]))\s*通过条件[：:]([\s\S]*)$/) ?? [];
    const id = numbered?.[1] ?? 'C' + (index + 1);
    const titleIsId = title === id && !!description;
    return <li key={value + index}>
      <div className={styles.criterionRow}>
        <small className={styles.criterionId}>{id}</small>
        <span className={styles.criterionTitle}>{titleIsId ? description : title ?? text}</span>
        {level && <small className={styles.criterionLevel}>{level}</small>}
      </div>
      {(reviewer || (!titleIsId && description) || evidence) && <div className={styles.criterionBody}>
        {reviewer && <small>{reviewer}</small>}{!titleIsId && description && <p>{description}</p>}
        {evidence && <p><b>通过条件</b> {evidence}</p>}
      </div>}
    </li>;
  })}</ol>;
}
