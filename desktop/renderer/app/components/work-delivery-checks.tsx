import { useState, type ReactNode } from 'react';
import * as Collapsible from '@radix-ui/react-collapsible';
import { Icon } from '../../shared/icons/icon';
import { workVerdicts, type WorkCriterionReview, type WorkExecutionVersion, type WorkItem } from '../../../shared/work';
import type { WorkModel } from '../models/work';
import styles from './work.module.scss';

export function WorkDeliveryChecks({ item, run, editable, work, draftRework, children }: {
  item: WorkItem; run: WorkExecutionVersion; editable: boolean; work: WorkModel; draftRework?: (message: string) => void;
  children?: ReactNode;
}) {
  const [draft, setDraft] = useState<WorkCriterionReview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const criteria = item.planHistory?.find(plan => plan.version === run.planVersion)?.acceptanceCriteria;
  if (!run.deliveryVersion || !criteria?.length || (!editable && !run.reviews?.length))
    return children ? <div className={styles.reviewActions}>{children}</div> : null;
  const returned = run.reviews?.filter(row => row.verdict === 'fail').sort((a, b) => a.index - b.index) || [];
  const canRework = editable && returned.length > 0 && !!draftRework;
  return <section className={styles.deliveryChecks} aria-label="分项验收">
    <Collapsible.Root asChild><div>
      <h4 className={styles.planHeading}><Collapsible.Trigger type="button">
        分项验收<small>{run.reviews?.length || 0} / {criteria.length} 已记录</small><Icon name="chat-chevron-right" width="14" height="14" />
      </Collapsible.Trigger></h4>
      <Collapsible.Content>
        {editable && run.planVersion !== item.planHistory?.at(-1)?.version && <small>本版按要求 v{run.planVersion} 执行，当前要求已更新至 v{item.planHistory?.at(-1)?.version}。</small>}
        <ol>{criteria.map((criterion, index) => {
          const review = run.reviews?.find(row => row.index === index);
          return <li key={index} data-verdict={review?.verdict}><div className={styles.reviewCriterion}><span>{criterion}</span>{editable
            ? <button type="button" disabled={busy} aria-expanded={draft?.index === index} onClick={() => { setError(''); setDraft(draft?.index === index ? undefined : review || { index, verdict: 'unverified', evidence: '' }); }}>{review ? workVerdicts[review.verdict] : '记录结论'}</button>
            : <small>{review ? workVerdicts[review.verdict] : '未记录'}</small>}</div>
            {draft?.index === index && editable ? <form onSubmit={async e => {
              e.preventDefault();
              setBusy(true); setError('');
              try {
                await work.workRequest(`items/${item.id}/criteria`, 'POST', { ...draft, resultId: run.resultId, planVersion: run.planVersion });
                await work.refresh(); setDraft(undefined);
              } catch (failure) { setError((failure as Error).message); }
              finally { setBusy(false); }
            }}>
              <label>核对结论<select aria-label="核对结论" disabled={busy} value={draft.verdict} onChange={e => setDraft({ ...draft, verdict: e.target.value as WorkCriterionReview['verdict'] })}>
                {Object.entries(workVerdicts).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select></label>
              <label>核对依据<textarea maxLength={2000} rows={2} required disabled={busy} value={draft.evidence}
                onChange={e => setDraft({ ...draft, evidence: e.target.value })}/></label>
              {error && <p role="alert">{error}</p>}
              <div className={styles.reviewActions}><button type="button" disabled={busy} onClick={() => setDraft(undefined)}>取消</button><button className={styles.primaryButton} disabled={busy || !draft.evidence.trim()}>保存结论</button></div>
            </form> : review && <p>{review.evidence}</p>}
          </li>;
        })}</ol>
      </Collapsible.Content>
    </div></Collapsible.Root>
    {editable && !canRework && run.reviews?.some(row => row.verdict !== 'pass') && <small>请复核退回或未核实的项目，再验收此版本。</small>}
    {!draft && (children || canRework) && <div className={styles.reviewActions}>
      {canRework && <button type="button" className={styles.primaryButton} disabled={busy}
        onClick={() => {
          const feedback = returned.map(row => `- ${criteria[row.index]}\n  ${row.evidence}`).join('\n\n');
          draftRework(`请修改「${item.title}」的交付 v${run.deliveryVersion}。以下是按要求 v${run.planVersion} 核对后退回的项目。\n\n${feedback}`);
        }}>
        起草返工意见（{returned.length} 项）
      </button>}
      {children}
    </div>}
  </section>;
}
