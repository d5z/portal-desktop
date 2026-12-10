import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { DesktopAPI } from '../../../shared/types';
import { workNeedsAttention, type WorkAttentionEntry } from '../../../shared/work';
import { WorkQuestionCard } from '../../shared/components/work-question';
import { WorkIcon, type WorkIconName } from '../../shared/icons/work-icon';
import type { WorkModel } from '../models/work';
import styles from './work-attention.module.scss';

const filters = {
  all: { label: '全部待处理', prompt: '帮我看看哪些事项需要我判断。' },
  questions: { label: '待答复', prompt: '帮我看看各项目待答复的问题，我需要补充哪些信息？' },
  review: { label: '待审核', prompt: '帮我看看各项目待审核的任务，哪些需要我验收？' },
  blocked: { label: '已阻塞', prompt: '帮我看看各项目已阻塞的任务，我可以怎么推进？' },
  deferred: { label: '已暂缓', prompt: '帮我看看各项目已暂缓的问题，哪些现在可以继续处理？' },
} satisfies Record<WorkModel['attentionStage'], { label: string; prompt: string }>;

const activeTypes = ['questions', 'review', 'blocked'] as const;
export function useWorkAttention(work: WorkModel, api: DesktopAPI) {
  const endpoint = work.endpoint;
  const [state, setState] = useState<{ endpoint: string; entries?: WorkAttentionEntry[]; error?: string }>();
  const [offline, setOffline] = useState(() => !navigator.onLine);
  const revision = useRef(0);
  const reload = useCallback(async () => {
    if (!endpoint || work.endpoint !== endpoint) return;
    const request = ++revision.current;
    try {
      const entries = await work.workRequest<WorkAttentionEntry[]>('attention');
      if (request === revision.current) setState({ endpoint, entries });
    } catch (failure) {
      if (request === revision.current) setState(previous => ({
        endpoint, entries: previous?.endpoint === endpoint ? previous.entries : undefined,
        error: (failure as Error).message,
      }));
    }
  }, [endpoint, work]);
  useEffect(() => {
    const readConnectivity = () => {
      setOffline(!navigator.onLine);
      if (navigator.onLine) void reload();
    };
    window.addEventListener('online', readConnectivity);
    window.addEventListener('offline', readConnectivity);
    const unsubscribe = api.onWorkChanged?.(changed => { if (changed === endpoint) void reload(); });
    void reload();
    return () => {
      revision.current++;
      unsubscribe?.();
      window.removeEventListener('online', readConnectivity);
      window.removeEventListener('offline', readConnectivity);
    };
  }, [api, endpoint, reload]);

  const entries = state?.endpoint === endpoint ? state.entries : undefined;
  const active = entries?.filter(item => workNeedsAttention(item));
  const groups = entries && active && {
    all: active,
    questions: active.filter(item => item.questions?.some(q => q.status === 'open')),
    review: active.filter(item => item.stage === 'review'),
    blocked: active.filter(item => item.stage === 'blocked'),
    deferred: entries.filter(item => item.questions?.some(q => q.status === 'deferred')),
  };
  return { groups, offline, reload, error: state?.endpoint === endpoint ? state.error : undefined };
}

export function WorkAttention({ work, queue, discuss, discussItem }: {
  work: WorkModel; queue: ReturnType<typeof useWorkAttention>; discuss: (prompt: string) => void;
  discussItem: (item: WorkAttentionEntry) => void;
}) {
  const { groups, offline, error, reload } = queue;
  const stage = work.attentionStage;
  const visible = groups?.[stage];
  const panel = useRef<HTMLElement>(null);
  const filter = useRef<HTMLSelectElement>(null);
  const questionsId = useId();
  const restored = useRef(false);
  const [expanded, setExpanded] = useState('');
  const advance = useRef<{ id: string; index: number; questionId: string; stage: typeof stage } | null>(null);
  const questionStatus = stage === 'deferred' ? 'deferred' : 'open';

  useLayoutEffect(() => {
    if (restored.current || !groups) return;
    restored.current = true;
    const position = work.viewScroll.get(work.viewKey + ':page');
    if (position) panel.current?.parentElement?.scrollTo(position.left, position.top);
    if (work.attentionReturnItem) {
      const row = panel.current?.querySelector<HTMLButtonElement>(`[data-work-item="${CSS.escape(work.attentionReturnItem)}"]`);
      (row || filter.current)?.focus({ preventScroll: true });
      work.attentionReturnItem = '';
    }
  }, [groups, work]);

  useLayoutEffect(() => {
    const next = advance.current;
    if (!next || !visible) return;
    if (next.stage !== stage) { advance.current = null; return; }
    const current = visible.find(row => row.id === next.id);
    if (current?.questions?.some(question => question.id === next.questionId && question.status === questionStatus)) return;
    advance.current = null;
    const active = document.activeElement;
    const currentRow = panel.current?.querySelector(`[data-attention-row="${CSS.escape(next.id)}"]`);
    // Leave focus in place if the user started working somewhere else while saving.
    if (active !== document.body && !currentRow?.contains(active)) return;
    const rows = panel.current?.querySelectorAll<HTMLButtonElement>('[data-work-item]');
    const target = current
      ? currentRow?.querySelector<HTMLElement>('[data-inline-questions] input, [data-inline-questions] button:enabled') ??
        currentRow?.querySelector<HTMLButtonElement>('[data-work-item]')
      : rows?.[Math.min(next.index, rows.length - 1)];
    (target || filter.current)?.focus();
  }, [visible, stage, questionStatus]);

  return <section ref={panel} className={styles.queue} aria-label="待我处理的任务">
    <header className={styles.toolbar}>
      <div className={styles.toolbarFilter}>
        <label className={styles.filter}>
          <select ref={filter} aria-label="筛选待处理事项" value={stage} onChange={event => {
            work.attentionStage = event.target.value as typeof stage;
            setExpanded('');
            work.changed();
          }}>
            <option value="all">{filters.all.label}</option>
            <optgroup label="按类型">{activeTypes.map(value => <option key={value} value={value}>{filters[value].label}</option>)}</optgroup>
            <optgroup label="稍后处理"><option value="deferred">{filters.deferred.label}</option></optgroup>
          </select>
          <WorkIcon name="chevron-down" aria-hidden="true" width="14" height="14" />
        </label>
        {!!visible?.length && <span className={styles.count}>{visible.length} 项</span>}
      </div>
      {!!visible?.length && !error && !offline && <button className={styles.action} type="button" onClick={() => discuss(filters[stage].prompt)}>与 Being 一起看</button>}
    </header>
    {offline ? <p className={styles.state} role="status">{visible?.length ? '当前离线，显示上次读取的事项' : '当前离线，暂无法确认待处理事项'}</p>
      : error ? <div className={styles.state} role="alert">
        <span title={error}>暂时无法读取待处理事项</span>
        <button className={styles.action} type="button" onClick={() => void reload()}>重试</button>
      </div> : !visible ? <p className={styles.state} role="status">正在读取待处理事项…</p>
      : !visible.length ? <p className={stage === 'all' ? styles.empty : styles.state} role="status">
        {stage === 'all' ? '没有需要你处理的事项' : `当前没有${filters[stage].label}的事项`}
      </p> : null}
    {!!visible?.length && <ul className={styles.list} role="list">{visible.map((item, index) => {
      const questions = stage === 'all' || stage === 'questions' || stage === 'deferred'
        ? item.questions?.filter(question => question.status === questionStatus) ?? [] : [];
      const kind = stage === 'all' ? [
        questions.length && filters.questions.label, item.stage === 'review' && filters.review.label, item.stage === 'blocked' && filters.blocked.label,
      ].filter(Boolean).join(' · ') : filters[stage].label;
      const reviewing = item.stage === 'review' && (stage === 'all' || stage === 'review');
      const blocked = item.stage === 'blocked' && (stage === 'all' || stage === 'blocked');
      const icon: WorkIconName = questions.length ? (stage === 'deferred' ? 'pause' : 'question') : reviewing ? 'task' : 'error';
      const task = item.id.startsWith('work_');
      const open = expanded === item.id && questions.length > 0;
      const summary = questions[0]?.prompt || item.title;
      const context = [questions.length ? item.title : '', item.project, !task && '执行会话',
        reviewing && (item.deliveryVersion ? `交付 v${item.deliveryVersion}` : '待验收交付'), blocked && item.reason].filter(Boolean).join(' · ');
      return <li key={item.id} data-attention-row={item.id}>
        <div className={styles.row} data-expanded={open || undefined}>
          <button type="button" className={styles.entry} data-work-item={item.id} onClick={() => work.select(item.id)}>
            <WorkIcon name={icon} width="16" height="16" />
            <span>
              <strong title={summary}>{summary}</strong>
              {context && <small title={context}>{context}</small>}
            </span>
          </button>
          <div className={styles.trailing}>
            <div className={styles.meta}>
              <span>{kind}</span>
            </div>
            {questions.length > 0 ? <button className={styles.action} type="button" aria-expanded={open}
              aria-controls={open ? questionsId : undefined} onClick={() => setExpanded(open ? '' : item.id)}>
              {open ? '收起' : stage === 'deferred' ? '查看问题' : '答复'}
            </button> : (blocked || reviewing) && <button className={styles.action} type="button" onClick={() => discussItem(item)}>
              {reviewing ? '让 Being 核对' : '让 Being 排查'}
            </button>}
          </div>
        </div>
        {open && <div className={styles.questions} id={questionsId} data-inline-questions>
          {questions.map((question, questionIndex) => <WorkQuestionCard key={question.id} question={question}
            showPrompt={questionIndex > 0} drafts={work.answerDrafts} submit={async (action, answer) => {
              await work.workRequest(`items/${item.id}/questions`, 'POST', { id: question.id, action, answer });
              advance.current = { id: item.id, index, questionId: question.id, stage };
              await reload();
            }} />)}
        </div>}
      </li>;
    })}</ul>}
  </section>;
}
