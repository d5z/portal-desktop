import { useState } from 'react';
import { workAllPassed, workClock, workSourceLabels, type WorkCheck, type WorkTaskView } from '../models/work-board';
import { workVerdictResults, type WorkVerdict, type WorkVerdictResult } from '../models/work-view';
import styles from './work-board.module.scss';

const results = Object.keys(workVerdictResults) as WorkVerdictResult[];
const marks: Record<WorkVerdictResult, string> = { pass: '☑', return: '↩', pending: '□', not_run: '⊘', undeterminable: '？' };

function VerdictLine({ verdict, version }: { verdict: WorkVerdict; version?: boolean }) {
  return <p className={styles.evidence}>
    {version && <span>第 {verdict.deliveryVersion} 版 · {workVerdictResults[verdict.result]} · </span>}
    证据：{verdict.evidence}
    <span className={styles.meta}> · {verdict.judgedBy} · {workSourceLabels[verdict.source]} · {workClock(verdict.judgedAt)}</span>
  </p>;
}

/**
 * One row per criterion. Every result needs evidence before it can be recorded, and returning one row leaves the
 * others as they are. 没跑成 and 判不了 are their own results, shown apart from 退回: none of the three is a pass.
 * The button here is the person's own confirmation; a Being closes a task through `@work end`, and the person can reopen it.
 * Before the first delivery there is nothing to judge: the rows are the criteria alone, under one line that says so.
 */
export function WorkChecks({ task, checks, version, busy, initialDraft, onJudge, onComplete }: {
  task: WorkTaskView; checks: readonly WorkCheck[]; version: number; busy: boolean;
  initialDraft?: { criterionId: string; result: WorkVerdictResult; evidence?: string };
  onJudge: (check: WorkCheck, result: WorkVerdictResult, evidence: string) => Promise<boolean>; onComplete: () => void;
}) {
  const [draft, setDraft] = useState(initialDraft && { criterionId: initialDraft.criterionId, result: initialDraft.result });
  const [evidence, setEvidence] = useState(initialDraft?.evidence || '');
  const latest = version === task.version;
  const closed = task.state === 'done' || task.state === 'cancelled';
  const blocked = closed ? '' : !task.version ? `还没有成果，${checks.length} 条检查都还没有判定。交了第 1 版再检查。`
    : !latest ? `这是第 ${version} 版的检查记录。只能对最新的第 ${task.version} 版下结论，在上面切回去。` : '';
  const canJudge = !closed && !blocked;
  if (!checks.length) return <p className={styles.empty}>这个任务还没有写怎么算做完，所以没有可以逐条检查的。在上面「要做什么」里加一条标准。</p>;
  return <>
    {blocked && <p className={styles.hint}>{blocked}</p>}
    <ol className={styles.checks}>
      {checks.map(check => {
        const result = check.verdict?.result || 'pending';
        const open = draft?.criterionId === check.criterion.id;
        return <li key={check.criterion.id} data-result={result}>
          <div className={styles.checkRow}>
            <span className={styles.checkMark} aria-hidden="true">{marks[result]}</span>
            <p className={styles.checkText}><strong>第 {check.index + 1} 条</strong> {check.criterion.text}
              {!!task.version && <span className={styles.checkResult}>{workVerdictResults[result]}</span>}</p>
            {!!task.version && <span className={styles.checkButtons} role="group" aria-label={`第 ${check.index + 1} 条的检查结果`}>
              {results.map(value => <button key={value} type="button" disabled={busy || !canJudge}
                aria-pressed={open ? draft.result === value : !!check.verdict && result === value}
                onClick={() => { setDraft({ criterionId: check.criterion.id, result: value }); if (!open) setEvidence(''); }}>{workVerdictResults[value]}</button>)}
            </span>}
          </div>
          {check.verdict ? <VerdictLine verdict={check.verdict} /> : task.version ? <p className={styles.evidence}>这一版还没有人看过这一条。</p> : null}
          {open && <form className={styles.evidenceForm} onSubmit={event => {
            event.preventDefault();
            if (!evidence.trim() || busy) return;
            void onJudge(check, draft.result, evidence.trim()).then(recorded => { if (recorded) setDraft(undefined); });
          }}>
            <label>记为「{workVerdictResults[draft.result]}」的证据（必填）
              <input autoFocus value={evidence} maxLength={500} disabled={busy} placeholder="一句话、一行命令，或一个文件路径"
                onChange={event => setEvidence(event.target.value)} />
            </label>
            <button type="button" disabled={busy} onClick={() => setDraft(undefined)}>算了</button>
            <button type="submit" className={styles.primary} disabled={busy || !evidence.trim()}>记下「{workVerdictResults[draft.result]}」</button>
          </form>}
          {!!check.history.length && <details className={styles.checkHistory}>
            <summary>之前的检查（{check.history.length}）</summary>
            {check.history.map(verdict => <VerdictLine key={verdict.id} verdict={verdict} version />)}
          </details>}
        </li>;
      })}
    </ol>
    {!closed && <div className={styles.complete}>
      <button type="button" className={styles.primary} disabled={busy || !latest || !workAllPassed(checks)} onClick={onComplete}>标记完成</button>
      <p className={styles.hint}>每一条都通过后才能点。没跑成和判不了都不算通过。执行的人自己说做完不算；Being 判定做完的，你可以重新打开。</p>
    </div>}
  </>;
}
