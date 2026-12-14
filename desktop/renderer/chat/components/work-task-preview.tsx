import { useState } from 'react';
import { workTaskProgress } from '../models/work-progress';
import { workStages, type WorkStage } from '../../../shared/work/domain';
import { beingTaskActions } from '../../../shared/work/view';
import { agvExecutor } from '../../../shared/work/executor';
import type { WorkTaskOverview } from '../../../shared/work/split';
import { WorkQuestionCard, type QuestionAction } from '../../shared/components/work-question';
import { Markdown } from '../../shared/components/markdown';
import { WorkArtifactFile } from '../../shared/components/work-artifact-file';
import { Dialog } from '../../shared/components/dialog';
import { Icon } from '../../shared/icons/icon';
import styles from '../../shared/components/work-plan.module.scss';

const nextAction: Record<WorkStage, string> = {
  backlog: '梳理要求', todo: '开始执行', in_progress: '查看进度', review: '核对交付',
  blocked: '排查阻塞', done: '总结结果', cancelled: '查看取消原因',
};

export function WorkTaskPreview({ task, answerQuestion, acceptDelivery, close, openWork, send, openDelivery, discuss, openSource, unavailable }: {
  openDelivery?: (id: string) => void; discuss?: () => void; openSource?: () => Promise<void>; unavailable?: boolean;
  answerQuestion: (id: string, action: QuestionAction, answer?: string) => Promise<void>;
  acceptDelivery: (resultId: string) => Promise<void>;
  task: WorkTaskOverview; close: () => void; openWork: (id: string) => void;
  send: (message: string, admitted: (ok: boolean) => void) => void;
}) {
  const isGoal = task.id.startsWith('goal_');
  const { result, prerequisiteId } = task;
  const [note, setNote] = useState('');
  const [pending, setPending] = useState<'send' | 'accept'>();
  const [error, setError] = useState('');
  const sending = !!pending;
  const message = note.trim();
  const progress = workTaskProgress(task);
  const { state } = progress;
  const blocked = state?.kind === 'blocked';
  const action = isGoal ? '查看目标进度' : blocked ? nextAction.blocked : nextAction[task.stage];
  const review = state?.kind === 'review' && result?.status === 'done';
  const inspect = state?.kind === 'check' || state?.kind === 'reviewing' || state?.kind === 'starting';
  const canAskBeing = isGoal || blocked || (!state && progress.signal !== 'unknown' && progress.signal !== 'running' && !progress.runStatus);
  const outdated = review && task.deliveryPlanVersion !== task.currentPlanVersion;
  const submit = () => {
    setPending('send');
    setError('');
    const reason = blocked && progress.detail;
    const request = message || action;
    send(reason ? `${request}\n\n${reason.replace(/^/gm, '> ')}` : request, ok => {
      setPending(undefined);
      if (ok) close(); else setError('未能发送，补充内容已保留。');
    });
  };
  const accept = async (resultId: string) => {
    setPending('accept');
    setError('');
    try {
      await acceptDelivery(resultId);
      close();
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setPending(undefined);
    }
  };
  return <Dialog open busy={sending} onClose={close} className={styles.preview} aria-label={isGoal ? '目标小窗' : '任务小窗'}>
    <header className={styles.previewHeader}>
      <div className={styles.previewIdentity}>
        <span className={styles.state} data-stage={task.stage}>{isGoal ? workStages[task.stage] : progress.status}</span>
        <h2>{task.title}</h2>
        {(task.project || task.parent || task.executor) && <div className={styles.previewMeta}>
          {(task.project || task.parent) && <span>{[task.project, task.parent].filter(Boolean).join(' / ')}</span>}
          {task.executor && <span>执行器 {({internal: '内置 Subagent', codex: 'Codex', deepseek: 'DeepSeek Harness', [agvExecutor.id]: agvExecutor.name})[task.executor] || task.executor}</span>}
        </div>}
      </div>
      <button className={styles.previewButton} type="button" aria-label={isGoal ? '关闭目标小窗' : '关闭任务小窗'} disabled={sending} onClick={close}><Icon name="chat-close" width="16" height="16" /></button>
    </header>
    <div className={styles.previewBody}>
      {unavailable && <p role="status">当前连接不可用，显示上次确认的事项。</p>}
      {(state?.kind === 'queued' || (state?.kind === 'check' && !task.decision)) && <p role="status">{state.detail}</p>}
      {task.waitingFor && <p>{task.waitingFor}</p>}
      {task.questions?.map(question => <WorkQuestionCard key={question.id} question={question} closed={unavailable || task.stage === 'done' || task.stage === 'cancelled'} submit={(action, answer) => answerQuestion(question.id, action, answer)} />)}
      {task.decision && <section><h3 className={styles.previewLabel}>需要你决定</h3><p>{task.decision}</p></section>}
      {(result || !!task.criteria?.length) && <section className={styles.previewReview}>
        {result && <>
          <h3 className={styles.previewLabel}>{result.status === 'done' && (task.stage === 'review' || task.stage === 'done') ? '本次交付' : '最近一次执行结果'}</h3>
          {!!result.files.length && <ul className={styles.deliveryFiles} aria-label="交付文件" role="list">
            {result.files.map(file => <li key={file.path}><WorkArtifactFile file={file} /></li>)}
          </ul>}
          {result.summary && (result.files.length ? <details className={styles.previewDetails}>
            <summary>执行说明</summary><Markdown className={styles.previewMarkdown} content={result.summary} />
          </details> : <Markdown className={styles.previewMarkdown} content={result.summary} />)}
        </>}
        {!!task.criteria?.length && <details className={styles.previewDetails}><summary>验收标准</summary><ul>{task.criteria.map((criterion, i) => <li key={i}>{criterion}</li>)}</ul></details>}
        {task.stage === 'review' && !!task.unresolvedChecks && <p className={styles.previewHint}>{task.unresolvedChecks} 项退回或未核实，可在事项中复核。</p>}
        {outdated && <p className={styles.previewHint}>任务要求已更新，请在事项中复核本次交付。</p>}
        {!review && !inspect && openDelivery && result?.status === 'done' && <button className={styles.previewButton} type="button" onClick={() => openDelivery(result.id)}>打开交付与验收</button>}
      </section>}
      {task.description && <details className={styles.previewDetails}><summary>{isGoal ? '目标说明' : '任务说明'}</summary><p>{task.description}</p></details>}
      <div className={styles.followUp}>
        <div className={styles.previewLinks}>
          <label htmlFor="work-preview-note">{isGoal ? '补充目标要求' : '补充说明'}</label>
          {discuss && <button className={styles.previewButton} type="button" disabled={sending} onClick={discuss}>继续讨论</button>}
          {openSource && <button className={styles.previewButton} type="button" disabled={sending}
            onClick={() => void openSource().catch(reason => setError((reason as Error).message))}>查看原消息</button>}
        </div>
        <textarea id="work-preview-note" aria-label="给 Being 的补充" rows={2} placeholder="告诉 Being 接下来怎么做…" value={note} disabled={sending} onChange={event => setNote(event.target.value)} />
      </div>
    </div>
    {error && <p role="alert">{error}</p>}
    <footer className={styles.previewActions}>
      {review && openDelivery && !outdated
        ? <button className={styles.previewButton} type="button" disabled={sending} onClick={() => openDelivery(result.id)}>打开交付与验收</button>
        : <button className={inspect && !message ? `${styles.previewButton} ${styles.previewPrimary}` : styles.previewButton} type="button" disabled={sending} onClick={() => openWork(task.id)}>{inspect ? progress.action : outdated ? '按当前要求复核交付' : '在事项中打开'}</button>}
      {!message && (blocked || state?.kind === 'waiting') && prerequisiteId && <button className={`${styles.previewButton} ${styles.previewPrimary}`} type="button" disabled={sending}
          onClick={() => openWork(prerequisiteId)}>查看前置任务</button>}
      {!message && review && !outdated && <button className={`${styles.previewButton} ${styles.previewPrimary}`} type="button" disabled={sending || unavailable || !!task.unresolvedChecks}
          onClick={() => void accept(result.id)}>{pending === 'accept' ? '正在验收…' : '验收通过'}</button>}
      {(message || canAskBeing) && <button className={prerequisiteId && !message ? styles.previewButton : `${styles.previewButton} ${styles.previewPrimary}`}
          type="button" disabled={sending || unavailable} onClick={submit}>{pending === 'send' ? '正在发送…' : message ? '发给 Being' : blocked ? beingTaskActions.blocked.label : action}</button>}
    </footer>
  </Dialog>;
}
