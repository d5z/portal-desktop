import { useState } from 'react';
import { workStages } from '../../../shared/work';
import type { WorkTaskOverview } from '../../../shared/work-split';
import { WorkQuestionCard, type QuestionAction } from '../../shared/components/work-question';
import { Markdown } from '../../shared/components/markdown';
import { WorkArtifactFile } from '../../shared/components/work-artifact-file';
import { Dialog } from '../../shared/components/dialog';
import { WorkIcon } from '../../shared/icons/work-icon';
import styles from '../../shared/components/work-plan.module.scss';

export function WorkTaskPreview({ task, answerQuestion, willQueue, close, openWork, discuss, accept }: {
  answerQuestion: (id: string, action: QuestionAction, answer?: string) => Promise<void>;
  task: WorkTaskOverview; willQueue: boolean; close: () => void; openWork: () => void; discuss: () => void;
  accept: (resultId: string, admitted: (ok: boolean) => void) => void;
}) {
  const isGoal = task.id.startsWith('goal_');
  const { result } = task;
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(false);
  const candidate = task.stage === 'review' && result?.status === 'done' ? result : undefined;
  const submit = () => {
    if (sending || !candidate) return;
    setSending(true);
    setError(false);
    accept(candidate.id, ok => {
      setSending(false);
      if (ok) close(); else setError(true);
    });
  };
  return <Dialog open busy={sending} onClose={close} className={styles.preview} aria-label={isGoal ? '目标小窗' : '任务小窗'}>
    <header className={styles.previewHeader}>
      <WorkIcon name={isGoal ? 'goal' : task.stage === 'blocked' ? 'error' : task.stage === 'done' ? 'check' : 'task'} width="18" />
      <div className={styles.previewIdentity}>
        <h2>{task.title}</h2>
        <div className={styles.previewMeta}>
          {(task.project || task.parent) && <span>{[task.project, task.parent].filter(Boolean).join(' / ')}</span>}
          <span className={styles.state} data-stage={task.stage}>{isGoal && task.stage === 'done' ? '已结项' : workStages[task.stage]}</span>
        </div>
      </div>
      <button className={styles.previewButton} type="button" aria-label="在事项中打开" title="在事项中打开" disabled={sending}
        onClick={openWork}><WorkIcon name="open" width="16" /></button>
      <button className={styles.previewButton} type="button" autoFocus aria-label={isGoal ? '关闭目标小窗' : '关闭任务小窗'}
        disabled={sending} onClick={close}><WorkIcon name="close" width="16" /></button>
    </header>
    {!!(task.description || task.waitingFor || task.questions?.length || task.decision || result || task.criteria?.length) && <div className={styles.previewBody}>
      {task.questions?.map(question => <WorkQuestionCard key={question.id} question={question} closed={task.stage === 'done' || task.stage === 'cancelled'} submit={(action, answer) => answerQuestion(question.id, action, answer)} />)}
      {task.decision && <section><h3 className={styles.previewLabel}>需要你决定</h3><p>{task.decision}</p></section>}
      {task.description && <p className={styles.previewDescription}>{task.description}</p>}
      {task.waitingFor && <p className={styles.previewHint}>{task.waitingFor}</p>}
      {(result || !!task.criteria?.length) && <section className={styles.previewReview}>
        {result && <>
          <h3 className={styles.previewLabel}>{result.status === 'done' && (task.stage === 'review' || task.stage === 'done') ? '本次交付' : '最近一次执行结果'}</h3>
          {!!result.files.length && <ul className={styles.deliveryFiles} aria-label="交付文件" role="list">
            {result.files.map(file => <li key={file.path}><WorkArtifactFile file={file} /></li>)}
          </ul>}
          {result.summary && (result.files.length || result.summary.length > 160 ? <details className={styles.previewDetails}>
            <summary>执行说明</summary><Markdown className={styles.previewMarkdown} content={result.summary} />
          </details> : <Markdown className={styles.previewMarkdown} content={result.summary} />)}
        </>}
        {!!task.criteria?.length && <details className={styles.previewDetails}><summary>验收标准</summary><ul>{task.criteria.map((criterion, i) => <li key={i}>{criterion}</li>)}</ul></details>}
        {task.stage === 'review' && !!task.unresolvedChecks && <p className={styles.previewHint}>{task.unresolvedChecks} 项退回或未核实，可在事项中复核。</p>}
      </section>}
    </div>}
    <footer className={styles.previewActions}>
      {error && <span role="alert">未能提交验收，请重试。</span>}
      <button className={`${styles.previewButton}${candidate ? '' : ` ${styles.previewPrimary}`}`} type="button"
        disabled={sending} onClick={discuss}>继续讨论</button>
      {candidate && <button className={`${styles.previewButton} ${styles.previewPrimary}`} type="button" disabled={sending || !!task.unresolvedChecks}
        aria-busy={sending || undefined} onClick={submit}>{willQueue ? '排队提交验收' : '验收通过'}</button>}
    </footer>
  </Dialog>;
}
