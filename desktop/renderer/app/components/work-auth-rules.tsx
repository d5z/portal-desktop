import { workClock } from '../models/work-board';
import { workTouches, type WorkAuthRule } from '../models/work-view';
import styles from './work-board.module.scss';

/**
 * The authorization rules a person's answers made (D10): which project, which kind of thing, since when. A rule in
 * force can be taken back here, and only here; a rule that was taken back stays in the list and says so.
 */
export function WorkAuthRules({ rules, projects, busy, onRevoke }: {
  rules: readonly WorkAuthRule[]; projects: readonly { id: string; name: string }[]; busy: boolean; onRevoke: (rule: WorkAuthRule) => void;
}) {
  if (!rules.length) return null;
  const inForce = rules.filter(rule => !rule.revokedAt).length;
  return <section aria-label="授权规则">
    <h2 className={styles.listTitle}>授权规则<span className={styles.meta}>{inForce} 条在用</span></h2>
    <p className={styles.hint}>你答过「这一类以后你自己定」的事。在用的规则管着的派发不再问你；撤销以后，同类的事重新要问。</p>
    <ul className={styles.files} aria-label="授权规则列表">
      {[...rules].sort((a, b) => Number(!!a.revokedAt) - Number(!!b.revokedAt) || b.at - a.at).map(rule => <li key={rule.id} className={styles.decisionLine}>
        <p><strong>{rule.revokedAt ? '已撤销' : '在用'}</strong>：{projects.find(project => project.id === rule.project)?.name || '没有项目的任务'}里碰「{workTouches[rule.touch]}」
          {rule.keyword ? `、带「${rule.keyword}」` : ''}的派发不用问
          <span className={styles.meta}> · {rule.by} · {workClock(rule.at)} 定的{rule.revokedAt ? ` · ${workClock(rule.revokedAt)} 撤销` : ''}</span></p>
        {!rule.revokedAt && <button type="button" disabled={busy} aria-label={`撤销这条规则：碰「${workTouches[rule.touch]}」的派发不用问`} onClick={() => onRevoke(rule)}>撤销</button>}
      </li>)}
    </ul>
  </section>;
}
