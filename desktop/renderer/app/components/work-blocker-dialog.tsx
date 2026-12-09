import * as RadioGroup from '@radix-ui/react-radio-group';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { WorkBlocker } from '../../../shared/work';
import { useModel } from '../../shared/hooks/use-model';
import { Dialog } from '../../shared/components/dialog';
import type { AppModel } from '../models/app';
import styles from './permissions.module.scss';

export function WorkBlockerDialog({ app }: { app: AppModel }) {
  const work = useModel(app.work);
  const [request, setRequest] = useState<WorkBlocker>();
  useEffect(() => {
    let revision = 0;
    const refresh = () => {
      const current = ++revision;
      void app.work.workRequest<WorkBlocker[]>('blockers').then(rows => {
        if (current === revision) setRequest(rows[0]);
      }).catch(() => { /* Keep an outstanding decision available during a reconnect. */ });
    };
    const stop = app.api.onWorkBlockersChanged?.(refresh);
    refresh();
    window.addEventListener('focus', refresh);
    return () => { revision++; stop?.(); window.removeEventListener('focus', refresh); };
  }, [app]);
  const issue = work.submissionIssue;
  if (!request && issue) {
    const close = () => { if (work.submissionIssue?.id === issue.id) { work.submissionIssue = undefined; work.changed(); } };
    return <Decision key={issue.id} app={app} request={{ ...issue, sceneId: '', checkOnly: !issue.retry }} submission={issue} close={close}/>;
  }
  return request ? <Decision key={request.id} app={app} request={request} close={() => setRequest(current => current?.id === request.id ? undefined : current)}/> : null;
}

function Decision({ app, request, close, submission }: { app: AppModel; request: WorkBlocker; close: () => void; submission?: { retry?: () => Promise<void> } }) {
  const [choice, choose] = useState<'retry' | 'abandon'>();
  const [note, setNote] = useState('');
  const [addingNote, setAddingNote] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const title = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { title.current?.focus({ preventScroll: true }); }, []);
  async function answer(action: 'retry' | 'abandon' | 'ignore') {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (submission) {
        if (action === 'retry') await submission.retry?.();
      } else await app.work.workRequest('blockers', 'POST', { id: request.id, action, note: note.trim() });
      close();
      if (!submission && app.view === 'work') void app.work.refresh();
    } catch (e) { setError((e as Error).message); setBusy(false); }
  }
  const executor = app.work.agents.find(row => row.id === request.executor)?.name || ({ internal: '内置 Subagent', codex: 'Codex', deepseek: 'DeepSeek' } as Record<string, string>)[request.executor] || request.executor || '执行器';
  return <Dialog open busy={busy} dismissOnBackdrop={false} className={styles.dialog} aria-labelledby="work-blocker-title" onClose={() => void answer('ignore')}>
    <header className={styles.header}><div><h2 id="work-blocker-title" ref={title} tabIndex={-1}>{request.title}</h2><p>{executor} · {request.collectionPending ? '交付文件待收集' : '任务执行受阻'}</p></div></header>
    <div className={styles.body}>
      <div className={styles.blockReason}><strong>受阻原因</strong><p>{request.reason}</p></div>
      {request.checkOnly ? <p>{request.collectionPending ? '恢复清单列出的原始文件后，可以重新收集本轮交付。' : '尚未收到执行结果，请先核对运行记录。'}</p> : <RadioGroup.Root className={styles.decisions} aria-labelledby="work-decision-heading" orientation="vertical"
        disabled={busy} value={choice ?? ''} onValueChange={value => choose(value as 'retry' | 'abandon')}>
        <h3 id="work-decision-heading">接下来怎么处理？</h3>
        <RadioGroup.Item value="retry"><span className={styles.decisionMark}><RadioGroup.Indicator /></span>重试这项任务</RadioGroup.Item>
        <RadioGroup.Item value="abandon"><span className={styles.decisionMark}><RadioGroup.Indicator /></span>{submission ? '放弃本次提交' : '放弃这项任务'}</RadioGroup.Item>
      </RadioGroup.Root>}
      {addingNote && <label className={styles.blockNote}>补充说明
        <textarea autoFocus placeholder="重试时交给执行器" maxLength={2000} value={note} onChange={e => setNote(e.target.value)} disabled={busy}/>
      </label>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
    <footer className={styles.footer}><button className={styles.manage} disabled={busy} onClick={() => void answer('ignore')}>忽略</button>
      {!request.checkOnly && !submission && !addingNote && <button disabled={busy} onClick={() => setAddingNote(true)}>添加备注</button>}
      {request.collectionPending ? <><button disabled={busy} onClick={() => void answer('abandon')}>放弃本轮交付</button><button disabled={busy} onClick={() => void answer('retry')}>重新收集</button></> : request.checkOnly ? <button disabled={busy} onClick={() => { if (request.itemId || request.taskId) app.openWork(request.itemId || request.taskId); else app.navigate('work'); void answer('ignore'); }}>查看任务</button> : <button className="primary" disabled={!choice || busy} onClick={() => choice && void answer(choice)}>确定</button>}</footer>
  </Dialog>;
}
