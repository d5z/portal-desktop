import * as RadioGroup from '@radix-ui/react-radio-group';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { WorkBlocker } from '../../../shared/work';
import { useModel } from '../../shared/hooks/use-model';
import { Icon } from '../../shared/icons/icon';
import { Dialog } from '../../shared/components/dialog';
import type { AppModel } from '../models/app';
import styles from './permissions.module.scss';
import workStyles from './work.module.scss';

export function WorkBlockerDialog({ app }: { app: AppModel }) {
  const work = useModel(app.work);
  const [requests, setRequests] = useState<WorkBlocker[]>([]);
  const [selected, setSelected] = useState('');
  const [readError, setReadError] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let revision = 0;
    const refresh = () => {
      const current = ++revision;
      void app.work.workRequest<WorkBlocker[]>('blockers').then(rows => {
        if (current === revision) { setRequests(rows); setReadError(''); }
      }).catch((error: Error) => { if (current === revision) setReadError(error.message); });
    };
    const stop = app.api.onWorkBlockersChanged?.(refresh);
    refresh();
    window.addEventListener('focus', refresh);
    return () => { revision++; stop?.(); window.removeEventListener('focus', refresh); };
  }, [app, reload]);
  const issue = work.submissionIssue;
  const thread = work.selected;
  const all = work.panel === 'sessions' && !thread && !work.creating;
  const rows = requests.filter(row => all || (row.itemId && row.itemId === work.itemId) ||
    (row.taskId && thread?.tasks.some(task => task.id === row.taskId)));
  const submission = issue && (all || !issue.taskId || thread?.tasks.some(task => task.id === issue.taskId)) ? issue : undefined;
  if (submission) rows.unshift({ ...submission, sceneId: '', checkOnly: !submission.retry });
  if (!rows.length && !(readError && all)) return null;
  const request = rows.find(row => row.id === selected);
  return <details className={workStyles.blockerList}><summary>执行异常 · {rows.length}</summary>
    {readError && <p role="alert">{readError} <button type="button" onClick={() => setReload(value => value + 1)}>重新读取</button></p>}
    {rows.map(row => <button type="button" key={row.id} aria-label={'处理执行异常：' + row.title} onClick={() => setSelected(row.id)}>
      <strong>{row.title}</strong><span>{row.reason}</span></button>)}
    {request && <Decision key={request.id} app={app} request={request}
      submission={submission?.id === request.id ? submission : undefined} close={() => setSelected('')}
      resolved={() => {
        if (work.submissionIssue?.id === request.id) { work.submissionIssue = undefined; work.changed(); }
        setSelected(''); setReload(value => value + 1);
      }} />}
  </details>;
}

function Decision({ app, request, close, resolved, submission }: { app: AppModel; request: WorkBlocker; close: () => void; resolved: () => void; submission?: { retry?: () => Promise<void> } }) {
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
      resolved();
      if (!submission && app.view === 'work') void app.work.refresh();
    } catch (e) { setError((e as Error).message); setBusy(false); }
  }
  const executor = app.work.agents.find(row => row.id === request.executor)?.name || ({ internal: '内置执行器', codex: 'Codex', deepseek: 'DeepSeek' } as Record<string, string>)[request.executor] || request.executor || '执行器';
  return <Dialog open busy={busy} dismissOnBackdrop={false} className={styles.dialog} aria-labelledby="work-blocker-title" onClose={close}>
    <header className={styles.header}><div><h2 id="work-blocker-title" ref={title} tabIndex={-1}>{request.title}</h2><p>{executor} · 任务执行受阻</p></div><button type="button" disabled={busy} onClick={close} aria-label="关闭执行异常"><Icon name="lucide-x" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" /></button></header>
    <div className={styles.body}>
      <p className={styles.action}>{request.reason}</p>
      {request.checkOnly ? <p>尚未收到执行结果，请先核对运行记录。</p> : <RadioGroup.Root className={styles.decisions} aria-labelledby="work-decision-heading" orientation="vertical"
        disabled={busy} value={choice ?? ''} onValueChange={value => choose(value as 'retry' | 'abandon')}>
        <h3 id="work-decision-heading">接下来怎么处理？</h3>
        <RadioGroup.Item value="retry"><span className={styles.decisionMark}><RadioGroup.Indicator /></span><span>重试这项任务</span></RadioGroup.Item>
        <RadioGroup.Item value="abandon"><span className={styles.decisionMark}><RadioGroup.Indicator /></span><span>{submission ? '放弃本次提交' : '放弃这项任务'}</span></RadioGroup.Item>
      </RadioGroup.Root>}
      {addingNote && <textarea aria-label="补充说明" placeholder="补充说明，重试时交给执行器" maxLength={2000} value={note} onChange={e => setNote(e.target.value)} disabled={busy}/>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
    <footer className={styles.footer}><button className={styles.manage} disabled={busy} onClick={() => void answer('ignore')}>忽略</button>
      {!request.checkOnly && !submission && !addingNote && <button disabled={busy} onClick={() => setAddingNote(true)}>添加备注</button>}
      {request.checkOnly ? <button disabled={busy} onClick={() => { if (request.itemId || request.taskId) app.openWork(request.itemId || request.taskId); else app.navigate('work'); close(); }}>查看任务</button> : <button className="primary" disabled={!choice || busy} onClick={() => choice && void answer(choice)}>{choice === 'retry' ? '重试' : choice === 'abandon' ? (submission ? '放弃提交' : '放弃任务') : '确定'}</button>}</footer>
  </Dialog>;
}
