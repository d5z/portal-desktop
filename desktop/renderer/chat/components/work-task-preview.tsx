import { useState } from 'react';
import { workStages, type WorkStage } from '../../../shared/work';
import { agvExecutor } from '../../../shared/work-executor';
import type { WorkTaskOverview } from '../../../shared/work-split';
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

export function WorkTaskPreview({ task, answerQuestion, willQueue, close, openWork, send, openDelivery, discuss, openSource, unavailable }: {
  openDelivery?: (id: string) => void; discuss?: () => void; openSource?: () => Promise<void>; unavailable?: boolean;
  answerQuestion: (id: string, action: QuestionAction, answer?: string) => Promise<void>;
  task: WorkTaskOverview; willQueue: boolean; close: () => void; openWork: () => void; send: (message: string, admitted: (ok: boolean) => void, acceptResult?: string) => void;
}) {
  const isGoal = task.id.startsWith('goal_');
  const action = isGoal ? '查看目标进度' : task.waitingFor ? '查看前置任务' : nextAction[task.stage];
  const { result } = task;
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(false);
  const [sourceError, setSourceError] = useState('');
  const submit = (message: string, acceptResult?: string) => {
    if (sending || unavailable) return;
    setSending(true);
    setError(false);
    send(message, ok => {
      setSending(false);
      if (ok) close(); else setError(true);
    }, acceptResult);
  };
  return <Dialog open busy={sending} onClose={close} className={styles.preview} aria-label={isGoal ? '目标小窗' : '任务小窗'}>
    <header className={styles.previewHeader}>
      <div className={styles.previewIdentity}>
        <span className={styles.state} data-stage={task.stage}>{workStages[task.stage]}</span>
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
      {task.waitingFor && <p>{task.waitingFor}</p>}
      {task.questions?.map(question => <WorkQuestionCard key={question.id} question={question} closed={unavailable || task.stage === 'done' || task.stage === 'cancelled'} submit={(action, answer) => answerQuestion(question.id, action, answer)} />)}
      {task.decision && <section><h3 className={styles.previewLabel}>需要你决定</h3><p>{task.decision}</p></section>}
      {(result || !!task.criteria?.length) && <section className={styles.previewReview}>
        {result && <>
          <h3 className={styles.previewLabel}>{result.status === 'done' && (task.stage === 'review' || task.stage === 'done') ? '本次交付' : '最近一次执行结果'}</h3>
          {!!result.files.length && <ul className={styles.deliveryFiles} aria-label="交付文件" role="list">
            {result.files.map(file => <li key={file.path}><WorkArtifactFile file={file} /></li>)}
          </ul>}
          {openDelivery && result.status === 'done' && <button className={styles.previewButton} type="button" onClick={() => openDelivery(result.id)}>打开交付与验收</button>}
          {result.summary && (result.files.length ? <details className={styles.previewDetails}>
            <summary>执行说明</summary><Markdown className={styles.previewMarkdown} content={result.summary} />
          </details> : <Markdown className={styles.previewMarkdown} content={result.summary} />)}
        </>}
        {!!task.criteria?.length && <details className={styles.previewDetails}><summary>验收标准</summary><ul>{task.criteria.map((criterion, i) => <li key={i}>{criterion}</li>)}</ul></details>}
        {task.stage === 'review' && !!task.unresolvedChecks && <p className={styles.previewHint}>{task.unresolvedChecks} 项退回或未核实，可在事项中复核。</p>}
        {task.stage === 'review' && result?.status === 'done' && task.deliveryPlanVersion !== task.currentPlanVersion && <button className={styles.previewButton} type="button" onClick={openWork}>按当前要求复核交付</button>}
        {task.stage === 'review' && result?.status === 'done' && task.deliveryPlanVersion === task.currentPlanVersion && <button className={`${styles.previewButton} ${styles.previewPrimary}`} type="button" disabled={sending || unavailable || !!task.unresolvedChecks}
          onClick={() => submit(`我已按要求 v${task.currentPlanVersion ?? 1} 核对这次交付，验收通过。`, result.id)}>{willQueue ? '排队提交验收' : '验收通过'}</button>}
      </section>}
      {task.description && <details className={styles.previewDetails}><summary>{isGoal ? '目标说明' : '任务说明'}</summary><p>{task.description}</p></details>}
      {(discuss || openSource) && <div className={styles.previewActions}>
        {discuss && <button className={styles.previewButton} type="button" onClick={discuss}>继续讨论</button>}
        {openSource && <button className={styles.previewButton} type="button"
          onClick={() => void openSource().catch(reason => setSourceError((reason as Error).message))}>查看原消息</button>}
      </div>}
      {sourceError && <p role="alert">{sourceError}</p>}
      <div className={styles.followUp}>
        <label>{isGoal ? '补充目标要求' : '继续这项任务'}<textarea aria-label="给 Being 的补充" rows={2} placeholder="告诉 Being 接下来怎么做…" value={note} onChange={event => setNote(event.target.value)} /></label>
        {error && <p role="alert">未能发送，补充内容已保留。</p>}
        <footer className={styles.previewActions}><button className={styles.previewButton} type="button" disabled={sending} onClick={openWork}>在事项中打开</button>
          <button className={task.questions?.some(q => q.status === 'open') && !['done', 'cancelled'].includes(task.stage) ? styles.previewButton : `${styles.previewButton} ${styles.previewPrimary}`} type="button" disabled={sending || unavailable} onClick={() => submit(note.trim() || action)}>{sending ? '正在发送…' : note.trim() ? '发给 Being' : action}</button></footer>
      </div>
    </div>
  </Dialog>;
}
