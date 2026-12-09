import { useState } from 'react';
import { workStages, type WorkStage } from '../../../shared/work';
import type { WorkTaskOverview } from '../../../shared/work-split';
import { WorkQuestionCard, type QuestionAction } from '../../shared/components/work-question';
import { Markdown } from '../../shared/components/markdown';
import { LocalFileLink } from '../../shared/components/local-file-link';
import { Dialog } from '../../shared/components/dialog';
import { Icon } from '../../shared/icons/icon';
import styles from '../../shared/components/work-plan.module.scss';

const nextAction: Record<WorkStage, string> = {
  backlog: '梳理要求', todo: '开始执行', in_progress: '查看进度', review: '核对交付',
  blocked: '排查阻塞', done: '总结结果', cancelled: '查看取消原因',
};

export function WorkTaskPreview({ task, answerQuestion, willQueue, close, openWork, send, resumeWindow }: {
  answerQuestion: (id: string, action: QuestionAction, answer?: string) => Promise<void>;
  task: WorkTaskOverview; willQueue: boolean; close: () => void; openWork: () => void; send: (message: string, admitted: (ok: boolean) => void, acceptResult?: string) => void;
  resumeWindow: (taskId: string) => Promise<void>;
}) {
  const isGoal = task.id.startsWith('goal_');
  const action = isGoal ? '查看目标进度' : task.waitingFor ? '查看前置任务' : nextAction[task.stage];
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(false);
  const [resumeError, setResumeError] = useState('');
  const resume = (taskId: string) => {
    if (sending) return;
    setSending(true);
    setResumeError('');
    resumeWindow(taskId).then(close, failure => { setSending(false); setResumeError((failure as Error).message); });
  };
  const submit = (message: string, acceptResult?: string) => {
    if (sending) return;
    setSending(true);
    setError(false);
    send(message, ok => {
      setSending(false);
      if (ok) close(); else setError(true);
    }, acceptResult);
  };
  return <Dialog open busy={sending} onClose={close} className={styles.preview} aria-label={isGoal ? '目标小窗' : '任务小窗'}>
    <header><span className={styles.state} data-stage={task.stage}>{workStages[task.stage]}</span>
      <button type="button" aria-label={isGoal ? '关闭目标小窗' : '关闭任务小窗'} disabled={sending} onClick={close}><Icon name="chat-close" width="16" height="16" /></button></header>
    {(task.project || task.parent) && <small>{[task.project, task.parent].filter(Boolean).join(' / ')}</small>}
    <h2>{task.title}</h2>
    {task.executor && <small>执行器　{({internal: '内置 Subagent', codex: 'Codex', deepseek: 'DeepSeek Harness'})[task.executor] || task.executor}</small>}
    {task.waitingFor && <p>{task.waitingFor}</p>}
    {task.questions?.map(question => <WorkQuestionCard key={question.id} question={question} closed={task.stage === 'done' || task.stage === 'cancelled'} submit={(action, answer) => answerQuestion(question.id, action, answer)} />)}
    {task.decision && <section><h3>需要你决定</h3><p>{task.decision}</p></section>}
    {(task.result || !!task.criteria?.length) && <section className={styles.previewReview}>
      {task.result && <><h3>{task.result.status === 'done' && (task.stage === 'review' || task.stage === 'done') ? '本次交付' : '最近一次执行结果'}</h3><div className={styles.receiptText}><Markdown content={task.result.summary} /></div>
        {!!task.result.files.length && <ul>{task.result.files.map(file => <li key={file.path}><LocalFileLink path={file.path}>{file.name}</LocalFileLink></li>)}</ul>}</>}
      {!!task.criteria?.length && <details><summary>验收标准</summary><ul>{task.criteria.map((criterion, i) => <li key={i}>{criterion}</li>)}</ul></details>}
      {task.stage === 'review' && !!task.unresolvedChecks && <p>{task.unresolvedChecks} 项退回或未核实，可在事项中复核。</p>}
      {task.stage === 'review' && task.result?.status === 'done' && <button type="button" disabled={sending || !!task.unresolvedChecks}
        onClick={() => submit('我已核对这次交付，验收通过。', task.result!.id)}>{willQueue ? '排队提交验收' : '验收通过'}</button>}
    </section>}
    {task.description && <details><summary>{isGoal ? '目标说明' : '任务说明'}</summary><p>{task.description}</p></details>}
    <div className={styles.followUp}>
      <label>{isGoal ? '补充目标要求' : '继续这项任务'}<textarea aria-label="给 Being 的补充" rows={2} placeholder="告诉 Being 接下来怎么做…" value={note} onChange={event => setNote(event.target.value)} /></label>
      {task.windowRecovery && !note.trim() && <p>上一轮停在无法确认窗口的位置。“继续”会把前台交给原窗口并接着执行；写下补充内容则改为发给 Being。</p>}
      {error && <p role="alert">未能发送，补充内容已保留。</p>}
      {resumeError && <p role="alert">{resumeError}</p>}
      <footer><button type="button" disabled={sending} onClick={openWork}>在事项中打开</button>
        {task.windowRecovery && !note.trim()
          ? <button className={styles.sendFollowUp} type="button" disabled={sending} onClick={() => resume(task.windowRecovery!)}>{sending ? '正在继续…' : '继续'}</button>
          : <button className={task.questions?.some(q => q.status === 'open') && !['done', 'cancelled'].includes(task.stage) ? undefined : styles.sendFollowUp} type="button" disabled={sending} onClick={() => submit(note.trim() || action)}>{sending ? '正在发送…' : note.trim() ? '发给 Being' : action}</button>}</footer>
    </div>
  </Dialog>;
}
