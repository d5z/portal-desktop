import { useCallback, useEffect, useRef, useState } from 'react';
import type { WorkChatSource } from '../../../shared/work';
import type { FocusQuestion, WorkFocus } from '../../../shared/work-review';
import { WorkDelegations } from '../../shared/components/work-delegation';
import type { PlaceTarget } from '../../shared/lib/navigation';
import type { WorkModel } from '../models/work';
import styles from './work.module.scss';

export function WorkFocusPanel({ work, openSource, openPlace }: {
  work: WorkModel; openSource: (source: WorkChatSource) => void; openPlace: (target: PlaceTarget) => void;
}) {
  const [focus, setFocus] = useState<WorkFocus>();
  const [error, setError] = useState('');
  const [question, setQuestion] = useState<FocusQuestion>();
  const [sort, setSort] = useState(work.focusOrder);
  const [submitting, setSubmitting] = useState('');
  const questionList = useRef<HTMLUListElement>(null);
  const lastSelected = useRef('');
  const panel = useRef<HTMLElement>(null);
  const endpoint = work.endpoint;
  const read = useCallback(async () => {
    try {
      const value = await work.workRequest<WorkFocus>('focus');
      if (endpoint === work.endpoint) { setFocus(value); setError(''); }
    } catch (error) { if (endpoint === work.endpoint) setError((error as Error).message); }
  }, [work, endpoint]);
  useEffect(() => {
    void read();
    window.addEventListener('beings:work-changed', read);
    return () => window.removeEventListener('beings:work-changed', read);
  }, [read]);
  useEffect(() => {
    if (focus && panel.current && panel.current.scrollTop === 0) panel.current.scrollTop = work.focusScroll;
  }, [!!focus, work]);
  useEffect(() => {
    const next = focus?.questions.filter(row => row.deferred && row.until).map(row => row.until!).sort((a, b) => a - b)[0];
    if (!next) return;
    const timer = setTimeout(() => { void read(); void work.refresh(); }, Math.max(50, Math.min(next - Date.now() + 100, 2147483647)));
    return () => clearTimeout(timer);
  }, [focus, read, work]);
  useEffect(() => {
    if (!question && lastSelected.current) questionList.current?.querySelector<HTMLButtonElement>(
      '[data-question="' + CSS.escape(lastSelected.current) + '"]')?.focus({ preventScroll: true });
  }, [question]);
  const update = async (id: string, input: object) => {
    setSubmitting(id); setError('');
    try {
      const state = await work.workRequest<WorkFocus>('focus', 'POST', input);
      if (endpoint === work.endpoint) { setFocus(state); void work.refresh(); }
    } catch (error) { if (endpoint === work.endpoint) setError((error as Error).message); }
    finally { setSubmitting(''); }
  };
  const ordered = focus?.questions.slice();
  if (sort === 'newer') ordered?.reverse();
  const pending = ordered?.filter(row => !row.deferred) || [];
  const deferred = ordered?.filter(row => row.deferred) || [];
  const row = (question: FocusQuestion) => <li key={question.id} className={styles.focusRow}>
    <button type="button" data-question={question.id} onClick={() => {
      if (question.kind === 'review' && question.taskId) { work.openFocusCheck(question.taskId, question.id); return; }
      lastSelected.current = question.id; setQuestion(question);
    }}><span><strong>{question.text}</strong><small>{question.title}</small></span><span>{question.reason}</span></button>
  </li>;
  return <section ref={panel} onScroll={event => { if (!question) work.focusScroll = event.currentTarget.scrollTop; }} className={styles.focusPanel} aria-label="Focus">
    {error && <p role="alert">{error} <button type="button" onClick={() => void read()}>重新读取</button></p>}
    {!focus && !error && <p role="status">正在读取待判断的问题…</p>}
    {question && <section className={styles.focusQuestion} aria-label="原问题">
      <button type="button" onClick={() => setQuestion(undefined)}>返回待判断</button>
      {question.taskId && <button type="button" onClick={() => work.select(question.taskId!)}>打开原任务</button>}
      <WorkDelegations endpoint={work.endpoint} delegationId={question.delegationId} openSource={openSource} openPlace={openPlace}
        onUpdated={() => { void read(); void work.refresh(); }} />
    </section>}
    <div hidden={!!question}>
      {focus && <section aria-labelledby="focus-pending">
        <div className={styles.reviewRow}><h3 id="focus-pending">待你判断 {!!pending.length && <small>{pending.length}</small>}</h3>
          {pending.length > 1 && <select aria-label="按等待时间排列" value={sort} onChange={event => { work.focusOrder = event.target.value as 'older' | 'newer'; setSort(work.focusOrder); }}>
            <option value="older">较早等待的在前</option><option value="newer">较晚等待的在前</option>
          </select>}
        </div>
        {!!pending.length ? <ul className={styles.reviewList} ref={questionList}>{pending.map(row)}</ul>
          : !error && <p>没有需要你决定的事</p>}
        {!!deferred.length && <details className={styles.reviewDisclosure}><summary>已暂缓 · {deferred.length}</summary>
          <ul className={styles.reviewList}>{deferred.map(row)}</ul>
        </details>}
      </section>}
      {!!focus?.changes.length && <section aria-labelledby="focus-changes">
        <h3 id="focus-changes">重要变化</h3>
        <ul className={styles.reviewList}>{focus.changes.map(change => <li key={change.id} className={styles.focusRow}>
          <button type="button" onClick={() => work.select(change.taskId)}><span><strong>{change.detail}</strong><small>{change.title}</small></span></button>
          {!change.read && <button type="button" disabled={submitting === change.id} onClick={() => void update(change.id, { action: 'read', id: change.id })}>标为已读</button>}
        </li>)}</ul>
      </section>}
      {focus && <details className={styles.reviewDisclosure}><summary>关注的工作 · {focus.watches.length}</summary>
        {!!focus.watches.length ? <ul className={styles.reviewList}>{focus.watches.map(watch => <li key={watch.taskId} className={styles.focusRow}>
          <button type="button" onClick={() => work.select(watch.taskId)}>{watch.title}</button>
          <button type="button" disabled={submitting === watch.taskId} onClick={() => void update(watch.taskId,
            { action: 'watch', taskId: watch.taskId, enabled: false })}>取消关注</button>
        </li>)}</ul> : <p>可以从原任务的操作菜单关注它。</p>}
      </details>}
    </div>
  </section>;
}
