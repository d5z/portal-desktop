import { useState } from 'react';
import { workDetailWords as words } from '../models/work-home';
import { workClock, workHumanPassed, type WorkCheck, type WorkTaskView } from '../models/work-board';
import { workVerdictResults, type WorkDeliveryFile, type WorkVerdict, type WorkVerdictResult } from '../models/work-view';
import styles from './work-board.module.scss';

const marks: Record<WorkVerdictResult, string> = { pass: '✓', return: '↩', pending: '○', not_run: '⊘', undeterminable: '？' };
/** Past this, the evidence line is cut and opens on a click. */
const evidenceLimit = 42;

export interface WorkAcceptVersion { version: number; at?: number; by?: string }
export interface WorkAcceptBelow { total: number; open: number; done: number; cancelled: number }

/**
 * Pass every row the reader has not already passed, then complete. A failure stops the sequence: complete is not called,
 * and the board already shows why the write failed.
 */
export async function workConfirmAll(
  checks: readonly WorkCheck[], version: number,
  judge: (check: WorkCheck, evidence: string) => Promise<boolean>, complete: () => Promise<unknown> | void,
) {
  for (const check of checks) {
    if (workHumanPassed(check)) continue;
    if (!await judge(check, words.seen(version))) return false;
  }
  await complete();
  return true;
}

/** Take a return back. The new row is 没看: pending, with a note the card does not show as evidence. */
export function workUndoReturn(check: WorkCheck, judge: (check: WorkCheck, result: WorkVerdictResult, evidence: string) => Promise<boolean>) {
  return judge(check, 'pending', words.undoNote);
}

function EvidenceLine({ verdict }: { verdict: WorkVerdict }) {
  const [open, setOpen] = useState(false);
  if (verdict.result === 'pending' && verdict.evidence === words.undoNote) return null;
  const who = verdict.source === 'human_confirmed' ? '你' : verdict.judgedBy;
  const long = verdict.evidence.length > evidenceLimit;
  const text = long && !open ? `${verdict.evidence.slice(0, evidenceLimit)}…` : verdict.evidence;
  return <p className={styles.evidence}>
    {who}：{text}
    {long && <button type="button" className={styles.link} onClick={() => setOpen(value => !value)}>{open ? words.shorter : words.full}</button>}
  </p>;
}

function Earlier({ verdict }: { verdict: WorkVerdict }) {
  const who = verdict.source === 'human_confirmed' ? '你' : verdict.judgedBy;
  return <p className={styles.evidence}>第 {verdict.deliveryVersion} 版 · {workVerdictResults[verdict.result]} · {who}：{verdict.evidence}</p>;
}

/**
 * One card for a delivery: the conclusion, each criterion on a line or two, and one button.
 * The only words the reader has to type are why a row goes back. Looking and finding nothing wrong is the pass.
 * a Being closes a task through `@task end`; this card is the person's confirmation surface.
 */
export function WorkAccept({ task, checks, version, busy, delivery, files, links, conclusion, below, versions, closedNote, canHandBack, initialReturn, onJudge, onComplete, onHandBack, onVersion }: {
  task: WorkTaskView; checks: readonly WorkCheck[]; version: number; busy: boolean;
  delivery?: { by: string; at: number }; files: readonly WorkDeliveryFile[]; links: readonly string[];
  conclusion?: string; below?: WorkAcceptBelow; versions: readonly WorkAcceptVersion[];
  closedNote?: string; canHandBack: boolean;
  initialReturn?: { criterionId: string; text?: string };
  onJudge: (check: WorkCheck, result: WorkVerdictResult, evidence: string) => Promise<boolean>;
  onComplete: () => Promise<unknown> | void; onHandBack: () => void; onVersion: (version: number) => void;
}) {
  const [draft, setDraft] = useState(initialReturn?.criterionId);
  const [text, setText] = useState(initialReturn?.text || '');
  const latest = version === task.version;
  const closed = task.state === 'done' || task.state === 'cancelled';
  const canAct = latest && !closed;
  const returned = checks.filter(check => check.verdict?.result === 'return' && check.verdict.source === 'human_confirmed');
  const caution = checks.flatMap(check => {
    const result = check.verdict?.result;
    return check.verdict?.source !== 'human_confirmed' && (result === 'not_run' || result === 'undeterminable')
      ? [words.cautionPart(check.index + 1, result === 'not_run' ? '没跑成' : '判不了')] : [];
  });
  const finish = () => void workConfirmAll(checks, version, (check, evidence) => onJudge(check, 'pass', evidence), onComplete);
  return <section className={styles.accept} aria-labelledby="work-section-accept" data-section="accept">
    <header className={styles.acceptHead}>
      <h3 id="work-section-accept">{words.accept}</h3>
      <p>{words.versionLine(version, delivery?.by, delivery ? workClock(delivery.at) : '')}</p>
      {!!closedNote && <p>{closedNote}</p>}
      {versions.length > 1 && <select aria-label="版本" value={version} onChange={event => onVersion(Number(event.target.value))}>
        {versions.map(row => <option key={row.version} value={row.version}>第 {row.version} 版</option>)}
      </select>}
    </header>
    {!latest && <p className={styles.hint}>{words.oldVersion(version, task.version)}
      <button type="button" className={styles.link} onClick={() => onVersion(task.version)}>{words.backTo(task.version)}</button></p>}
    <p><strong>结论</strong>：{conclusion?.trim() || words.noConclusion}</p>
    {checks.length ? <ol className={styles.checks}>
      {checks.map(check => {
        const result = check.verdict?.result || 'pending';
        const human = check.verdict?.source === 'human_confirmed' ? check.verdict.result : undefined;
        const open = draft === check.criterion.id;
        const earlier = check.history.filter(row => row.deliveryVersion < version);
        return <li key={check.criterion.id} data-result={result}>
          <div className={styles.checkRow}>
            <span className={styles.checkMark} aria-label={workVerdictResults[result]}>{marks[result]}</span>
            <div className={styles.checkBody}>
              <p className={styles.checkText}>{check.criterion.text}</p>
              {check.verdict?.evidence && <EvidenceLine verdict={check.verdict} />}
            </div>
            {canAct && human === 'return' && <button type="button" className={styles.link} disabled={busy} onClick={() => void workUndoReturn(check, onJudge)}>{words.undo}</button>}
            {canAct && human !== 'return' && human !== 'pass' && <button type="button" className={styles.link} disabled={busy}
              onClick={() => { setDraft(check.criterion.id); setText(''); }}>{words.wrong}</button>}
          </div>
          {open && <form className={styles.evidenceForm} onSubmit={event => {
            event.preventDefault();
            if (!text.trim() || busy) return;
            void onJudge(check, 'return', text.trim()).then(recorded => { if (recorded) setDraft(undefined); });
          }}>
            <label>{words.whereWrong}
              <input autoFocus value={text} maxLength={500} disabled={busy} onChange={event => setText(event.target.value)} />
            </label>
            <button type="button" disabled={busy} onClick={() => setDraft(undefined)}>{words.neverMind}</button>
            <button type="submit" className={styles.primary} disabled={busy || !text.trim()}>{words.returnThis}</button>
          </form>}
          {!!earlier.length && <details className={styles.checkHistory}>
            <summary>{words.earlier(earlier.length)}</summary>
            {earlier.map(verdict => <Earlier key={verdict.id} verdict={verdict} />)}
          </details>}
        </li>;
      })}
    </ol> : null}
    {canAct && (returned.length
      ? canHandBack
        ? <div className={styles.complete}><button type="button" className={styles.primary} disabled={busy} onClick={onHandBack}>{words.handBack(returned.length)}</button></div>
        : <p className={styles.hint}>{words.handedBack(returned.length)}</p>
      : <div className={styles.complete}>
        {!!caution.length && <p className={styles.hint}>{words.caution(caution)}</p>}
        <button type="button" className={styles.primary} disabled={busy} onClick={finish}>{words.allFine}</button>
      </div>)}
    <details className={styles.checkHistory}>
      <summary>{words.files(files.length)}</summary>
      {(!!files.length || !!links.length) && <ul className={styles.files}>
        {files.map(file => <li key={file.source}><strong title={file.name}>{file.name}</strong><span className={styles.meta} title={file.path}>{file.path}</span></li>)}
        {links.map(value => <li key={value}><span>{value}</span></li>)}
      </ul>}
    </details>
    {!!below?.total && <p>{words.split(below)}</p>}
  </section>;
}
