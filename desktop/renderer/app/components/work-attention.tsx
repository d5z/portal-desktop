import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { DesktopAPI } from '../../../shared/types';
import { workNeedsAttention, type WorkAttentionEntry } from '../../../shared/work';
import { WorkQuestionCard } from '../../shared/components/work-question';
import { WorkIcon } from '../../shared/icons/work-icon';
import { cleanContent } from '../../shared/lib/clean-content';
import { markdownText } from '../../shared/components/markdown';
import type { WorkModel } from '../models/work';
import styles from './work-attention.module.scss';

const filters = {
  all: { label: '全部待处理', prompt: '帮我看看哪些事项需要我判断。' },
  questions: { label: '待答复', prompt: '帮我看看各项目待答复的问题，我需要补充哪些信息？' },
  review: { label: '待审核', prompt: '帮我看看各项目待审核的任务，哪些需要我验收？' },
  blocked: { label: '已阻塞', prompt: '帮我看看各项目已阻塞的任务，我可以怎么推进？' },
  deferred: { label: '已暂缓', prompt: '帮我看看各项目已暂缓的问题，哪些现在可以继续处理？' },
} satisfies Record<WorkModel['attentionStage'], { label: string; prompt: string }>;

const queueStages = ['all', 'questions', 'review', 'blocked', 'deferred'] as const;

function attentionKind(item: WorkAttentionEntry, stage: WorkModel['attentionStage']) {
  if (stage === 'deferred' || stage === 'review' || stage === 'blocked') return stage;
  if (item.questions?.some(question => question.status === 'open')) return 'question';
  return item.stage === 'review' ? 'review' : 'blocked';
}
const signals = {
  deferred: { icon: 'pause', label: '已暂缓' },
  question: { icon: 'question', label: '待答复' },
  review: { icon: 'file', label: '待审核' },
  blocked: { icon: 'error', label: '已阻塞' },
} as const;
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
      if (request === revision.current) setState(previous => {
        if (previous?.endpoint !== endpoint || !previous.entries) return { endpoint, entries };
        const incoming = new Map(entries.map(item => [item.id, item]));
        const retained = previous.entries.flatMap(({ id }) => {
          const item = incoming.get(id);
          incoming.delete(id);
          return item ? [item] : [];
        });
        return { endpoint, entries: [...retained, ...incoming.values()] };
      });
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
    blocked: active.filter(item => item.stage === 'blocked' || item.reason !== undefined),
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

  const currentTab = useRef<HTMLButtonElement>(null);
  const questionsId = useId();
  const restored = useRef(false);
  const [selected, setSelected] = useState('');
  const [expanded, setExpanded] = useState('');
  const advance = useRef<{ id: string; index: number; questionId: string; stage: typeof stage } | null>(null);
  const questionStatus = stage === 'deferred' ? 'deferred' : 'open';
  const current = visible?.find(row => row.id === selected) || visible?.[0];
  const questions = current && (stage === 'all' || stage === 'questions' || stage === 'deferred')
    ? current.questions?.filter(question => question.status === questionStatus) ?? [] : [];
  const active = current && attentionKind(current, stage);
  const showingQuestions = current?.id === expanded && questions.length > 0;
  const sourceResult = current?.latestResultId && work.snapshot?.results?.entries.find(row => row.id === current.latestResultId);
  const resultLead = sourceResult && markdownText(cleanContent(sourceResult.summary).split(/\n\s*\n/, 1)[0]);
  const reason = current?.reason;

  useLayoutEffect(() => {
    if (restored.current || !groups) return;
    restored.current = true;
    const position = work.viewScroll.get(work.viewKey + ':attention-list') || work.viewScroll.get(work.viewKey + ':page');
    if (position) panel.current?.querySelector('[data-work-scroll="attention-list"]')?.scrollTo(position.left, position.top);
    if (work.attentionReturnItem) {
      const id = work.attentionReturnItem;
      setSelected(id);
      const row = panel.current?.querySelector<HTMLButtonElement>('[data-work-item="' + CSS.escape(id) + '"]');
      (row || currentTab.current)?.focus({ preventScroll: true });
      work.attentionReturnItem = '';
    }
  }, [groups, work]);

  useLayoutEffect(() => {
    const next = advance.current;
    if (!next || !visible) return;
    if (next.stage !== stage) { advance.current = null; return; }
    const previous = visible.find(row => row.id === next.id);
    if (previous?.questions?.some(question => question.id === next.questionId && question.status === questionStatus)) return;
    advance.current = null;
    const activeElement = document.activeElement;
    const detail = panel.current?.querySelector('[data-attention-detail]');
    if (activeElement !== document.body && !detail?.contains(activeElement)) return;
    if (selected && selected !== next.id) return;
    const nextItem = previous || visible[Math.min(next.index, visible.length - 1)];
    setSelected(nextItem?.id || '');
    const row = nextItem && panel.current?.querySelector<HTMLButtonElement>('[data-work-item="' + CSS.escape(nextItem.id) + '"]');
    const nextQuestion = previous && detail?.querySelector<HTMLElement>('[data-inline-questions] input, [data-inline-questions] button:enabled');
    (nextQuestion || row || currentTab.current)?.focus();
  }, [visible, stage, questionStatus, selected]);

  return <section ref={panel} className={styles.queue} aria-label="待我处理的任务">
    <header className={styles.toolbar}>
      <div className={styles.toolbarFilter}>
        <div className={styles.tabs} role="group" aria-label="筛选待处理事项">{queueStages.map(value => <button key={value} type="button"
          ref={stage === value ? currentTab : undefined} aria-pressed={stage === value} onClick={() => {
            work.attentionStage = value;
            setExpanded('');
            setSelected('');
            work.changed();
          }}>{filters[value].label}</button>)}</div>
        {!!visible?.length && <span className={styles.count}>{visible.length} 项</span>}
      </div>
      {!!visible?.length && !error && !offline && <button className={styles.action} type="button" onClick={() => discuss(filters[stage].prompt)}>
        <WorkIcon name="conversation" width="14" height="14" />与 Being 一起看
      </button>}
    </header>
    <div className={styles.layout}>
      <div className={styles.left}>
        {offline ? <p className={styles.state} role="status">{visible?.length ? '当前离线，显示上次读取的事项' : '当前离线，暂无法确认待处理事项'}</p>
          : error ? <div className={styles.state} role="alert">
            <span title={error}>暂时无法读取待处理事项</span>
            <button className={styles.action} type="button" onClick={() => void reload()}>重试</button>
          </div> : !visible ? <p className={styles.state} role="status">正在读取待处理事项…</p>
          : !visible.length ? <p className={styles.empty} role="status">
            {stage === 'all' ? '没有需要你处理的事项' : '当前没有' + filters[stage].label + '的事项'}
          </p> : null}
        {!!visible?.length && <ul className={styles.list} role="list" data-work-scroll="attention-list">{visible.map(item => {
          const kind = attentionKind(item, stage);
          const label = signals[kind].label;
          const source = item.project || (!item.id.startsWith('work_') ? '执行会话' : undefined);
          return <li key={item.id} data-attention-row={item.id}>
            <button type="button" className={styles.entry} data-work-item={item.id} aria-current={current?.id === item.id || undefined}
              onClick={() => { setSelected(item.id); setExpanded(''); }}>
              <small className={styles.metadata} data-kind={kind} title={source}>
                <WorkIcon name={signals[kind].icon} width="13" height="13" />{label}
                {source && <span>{source}</span>}
              </small>
              <strong title={item.title}>{item.title}</strong>
            </button>
          </li>;
        })}</ul>}
      </div>
      {current && active && <section key={current.id} className={styles.detail} aria-label="待处理详情" data-attention-detail data-work-scroll="attention-detail">
        <div className={styles.detailInner}>
          <small className={styles.metadata} data-kind={active}>
            <WorkIcon name={signals[active].icon} width="14" height="14" />{signals[active].label}{current.project && <span>{current.project}</span>}
          </small>
          <h2>{current.title}</h2>
          {current.deliveryVersion && <small className={styles.metadata}>交付 v{current.deliveryVersion}</small>}
          {reason && <p>{reason}</p>}
          {!showingQuestions && questions[0] && <p>{questions[0].prompt}</p>}
          {resultLead && resultLead !== reason && <p>{resultLead}</p>}
          <div className={styles.actions}>
            {questions.length > 0 ? <button className={styles.action} type="button" aria-expanded={showingQuestions}
              aria-controls={questionsId} onClick={() => setExpanded(showingQuestions ? '' : current.id)}>
              {showingQuestions ? '收起' : stage === 'deferred' ? '查看问题' : '答复'}
            </button> : stage !== 'deferred' && stage !== 'questions' && (current.stage === 'blocked' || current.reason !== undefined || current.stage === 'review')
              && <button className={styles.action} type="button" onClick={() => discussItem(current)}>
                {current.stage === 'review' ? '让 Being 核对' : '让 Being 排查'}
              </button>}
            {current.stage === 'review' && current.latestResultId && <button className={styles.action} type="button"
              onClick={() => work.openDelivery(current.id, current.latestResultId!)}>{current.deliveryVersion ? `查看交付 v${current.deliveryVersion}` : '查看交付'}</button>}
            <button className={styles.action} type="button" onClick={() => work.select(current.id)}>
              <WorkIcon name="open" width="14" height="14" />{current.id.startsWith('work_') ? '打开任务' : '打开执行记录'}
            </button>
          </div>
          {showingQuestions && <div className={styles.questions} id={questionsId} data-inline-questions>
            {questions.map(question => <WorkQuestionCard key={question.id} question={question}
              drafts={work.answerDrafts} closed={offline} submit={async (action, answer) => {
                await work.workRequest('items/' + current.id + '/questions', 'POST', { id: question.id, action, answer });
                advance.current = { id: current.id, index: visible!.indexOf(current), questionId: question.id, stage };
                await reload();
              }} />)}
          </div>}
        </div>
      </section>}
    </div>
  </section>;
}
