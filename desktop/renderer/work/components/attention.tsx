import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { DesktopAPI } from '../../../shared/types';
import { workNeedsAttention, type WorkAttentionEntry } from '../../../shared/work/domain';
import { WorkQuestionCard } from '../../shared/components/work-question';
import { SegmentedTabs } from '../../shared/components/segmented-tabs';
import { WorkIcon } from '../../shared/icons/work-icon';
import { cleanContent } from '../../shared/lib/clean-content';
import { markdownText } from '../../shared/components/markdown';
import type { WorkModel } from '../models/work';
import { WorkButton } from './button';
import styles from './attention.module.scss';

const filters = {
  all: { label: '全部', prompt: '帮我看看哪些事项需要我判断。' },
  questions: { label: '待答复', prompt: '帮我看看各项目待答复的问题，我需要补充哪些信息？' },
  review: { label: '待审核', prompt: '帮我看看各项目待审核的任务，哪些需要我验收？' },
  blocked: { label: '已阻塞', prompt: '帮我看看各项目已阻塞的任务，我可以怎么推进？' },
  deferred: { label: '已暂缓', prompt: '帮我看看各项目已暂缓的问题，哪些现在可以继续处理？' },
} satisfies Record<WorkModel['attentionStage'], { label: string; prompt: string }>;

const queueStages = ['all', 'questions', 'review', 'blocked', 'deferred'] as const;

const signals = {
  questions: { icon: 'question', label: '待答复' },
  review: { icon: 'file', label: '待审核' },
  blocked: { icon: 'error', label: '已阻塞' },
  deferred: { icon: 'pause', label: '已暂缓' },
} as const;
type AttentionKind = keyof typeof signals;

function attentionKinds(item: WorkAttentionEntry): AttentionKind[] {
  const kinds: AttentionKind[] = [];
  if (item.questions?.some(question => question.status === 'open')) kinds.push('questions');
  if (item.stage === 'review' && !item.reviewing) kinds.push('review');
  if (item.stage === 'blocked' || item.reason !== undefined) kinds.push('blocked');
  if (item.questions?.some(question => question.status === 'deferred')) kinds.push('deferred');
  return kinds;
}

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
      revision.current += 1;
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
    review: active.filter(item => item.stage === 'review' && !item.reviewing),
    blocked: active.filter(item => item.stage === 'blocked' || item.reason !== undefined),
    deferred: entries.filter(item => item.questions?.some(q => q.status === 'deferred')),
  };
  return { groups, offline, reload, error: state?.endpoint === endpoint ? state.error : undefined };
}

export function WorkAttention({ work, queue, discuss, discussItem, host }: {
  host: HTMLDivElement | null;
  work: WorkModel; queue: ReturnType<typeof useWorkAttention>; discuss: (prompt: string) => void;
  discussItem: (item: WorkAttentionEntry, kind: 'review' | 'blocked') => void;
}) {
  const { groups, offline, error, reload } = queue;
  const stage = work.attentionStage;
  const visible = groups?.[stage];
  const panel = useRef<HTMLElement>(null);
  const restored = useRef(false);
  const [selection, setSelection] = useState({ id: '', index: 0 });
  const advance = useRef<{
    id: string; index: number; questionId: string; status: 'open' | 'deferred'; stage: typeof stage;
  } | null>(null);
  const current = visible?.find(row => row.id === selection.id) ?? visible?.[Math.min(selection.index, visible.length - 1)];
  const kinds = current ? attentionKinds(current) : [];
  const sourceResult = kinds.includes('review') && current?.latestResultId
    ? work.snapshot?.results?.entries.find(row => row.id === current.latestResultId) : undefined;
  const resultLead = sourceResult && markdownText(cleanContent(sourceResult.summary).split(/\n\s*\n/, 1)[0]);
  const task = current && work.snapshot?.items?.find(item => item.id === current.id);
  const runId = task?.runIds.findLast(id => work.threads.some(thread => thread.id === id));

  const changeStage = (value: typeof stage) => {
    work.attentionStage = value;
    setSelection({ id: '', index: 0 });
    work.changed();
  };

  useLayoutEffect(() => {
    if (restored.current || !visible) return;
    restored.current = true;
    const position = work.viewScroll.get(work.viewKey + ':attention-list') || work.viewScroll.get(work.viewKey + ':page');
    if (position) panel.current?.querySelector('[data-work-scroll="attention-list"]')?.scrollTo(position.left, position.top);
    if (work.attentionReturnItem) {
      const id = work.attentionReturnItem;
      const index = visible.findIndex(item => item.id === id);
      if (index >= 0) setSelection({ id, index });
      const row = panel.current?.querySelector<HTMLButtonElement>('[data-work-item="' + CSS.escape(id) + '"]');
      (row || panel.current?.querySelector<HTMLButtonElement>('[role="radio"][aria-checked="true"]'))?.focus({ preventScroll: true });
      work.attentionReturnItem = '';
    }
  }, [visible, work]);

  useLayoutEffect(() => {
    const next = advance.current;
    if (!next || !visible) return;
    if (next.stage !== stage) { advance.current = null; return; }
    const previous = visible.find(row => row.id === next.id);
    if (previous?.questions?.some(question => question.id === next.questionId && question.status === next.status)) return;
    advance.current = null;
    if (selection.id && selection.id !== next.id) return;
    const activeElement = document.activeElement;
    const detail = panel.current?.querySelector('[data-attention-detail]');
    if (activeElement !== document.body && !detail?.contains(activeElement)) return;
    const nextItem = previous ?? visible[Math.min(next.index, visible.length - 1)];
    setSelection(nextItem ? { id: nextItem.id, index: visible.indexOf(nextItem) } : { id: '', index: 0 });
    const row = nextItem && panel.current?.querySelector<HTMLButtonElement>('[data-work-item="' + CSS.escape(nextItem.id) + '"]');
    const nextQuestions = previous && detail?.querySelector('[data-inline-questions="' + (next.status === 'deferred' ? 'open' : next.status) + '"]');
    const nextQuestion = nextQuestions && (nextQuestions.querySelector<HTMLElement>('input:not([readonly])') ??
      nextQuestions.querySelector<HTMLElement>('button:enabled'));
    const nextAction = previous && detail?.querySelector<HTMLElement>('[data-attention-action]:enabled');
    (nextQuestion || nextAction || row || panel.current?.querySelector<HTMLButtonElement>('[role="radio"][aria-checked="true"]'))?.focus();
  }, [visible, stage, selection.id]);

  function renderQuestions(item: WorkAttentionEntry, status: 'open' | 'deferred') {
    const questions = item.questions?.filter(question => question.status === status);
    if (!questions?.length) return null;
    return <section className={styles.section} aria-label={status === 'open' ? '待答复' : '已暂缓'}>
      <h3>{status === 'open' ? '待答复' : '已暂缓'}</h3>
      <div className={styles.questions} data-inline-questions={status}>
        {questions.map(question => <WorkQuestionCard key={question.id} question={question} drafts={work.answerDrafts}
          inline readOnly={offline} submit={async (action, answer) => {
            await work.workRequest('items/' + item.id + '/questions', 'POST', { id: question.id, action, answer });
            advance.current = { id: item.id, index: visible?.indexOf(item) ?? 0, questionId: question.id, status, stage };
            await reload();
          }} />)}
      </div>
    </section>;
  }

  const sections = current && {
    questions: renderQuestions(current, 'open'),
    deferred: renderQuestions(current, 'deferred'),
    review: <section className={styles.section} aria-label="待审核">
        <h3>待审核{current.deliveryVersion && <small>交付 v{current.deliveryVersion}</small>}</h3>
        {resultLead && <p className={styles.resultLead}>{resultLead}</p>}
        <div className={styles.actions}>
          {current.latestResultId && <WorkButton variant="secondary" compact data-attention-action
            onClick={() => work.openDelivery(current.id, current.latestResultId!)}>查看交付</WorkButton>}
          <WorkButton variant={current.latestResultId ? 'ghost' : 'secondary'} compact data-attention-action disabled={offline} onClick={() => discussItem(current, 'review')}>让 Being 核对</WorkButton>
        </div>
      </section>,
    blocked: <section className={styles.section} aria-label="已阻塞">
        <h3>已阻塞</h3>
        {current.reason && <p>{current.reason}</p>}
        <div className={styles.actions}>
          {current.reason !== undefined && <WorkButton variant="secondary" compact data-attention-action disabled={offline}
            onClick={() => { work.blockerItemId = current.id; work.changed(); }}>处理阻塞</WorkButton>}
          <WorkButton variant={current.reason === undefined ? 'secondary' : 'ghost'} compact data-attention-action disabled={offline}
            onClick={() => discussItem(current, 'blocked')}>让 Being 排查</WorkButton>
        </div>
      </section>,
  };
  const sectionOrder = stage === 'all' ? kinds : [stage, ...kinds.filter(kind => kind !== stage)];

  return <section ref={panel} className={styles.queue} aria-label="待我处理的任务">
    {host && !!visible?.length && !error && !offline && createPortal(
      <WorkButton icon="conversation" compact onClick={() => discuss(filters[stage].prompt)}>与 Being 一起看</WorkButton>, host)}
    <div className={styles.layout}>
      <div className={styles.left}>
        <SegmentedTabs choice className={styles.filters} label="筛选待处理事项" value={stage}
          options={queueStages.map(value => ({ value, label: filters[value].label }))} onChange={changeStage} />
        {offline ? <p className={styles.state} role="status">{visible?.length ? '当前离线，显示上次读取的事项' : '当前离线，暂无法确认待处理事项'}</p>
          : error ? <div className={styles.state} role="alert">
            <span title={error}>暂时无法读取待处理事项</span>
            <WorkButton compact onClick={() => void reload()}>重试</WorkButton>
          </div> : !visible ? <p className={styles.state} role="status">正在读取待处理事项…</p>
          : !visible.length ? <p className={styles.empty} role="status">
            {stage === 'all' ? '没有需要你处理的事项' : '当前没有' + filters[stage].label + '的事项'}
          </p> : null}
        {!!visible?.length && <ul className={styles.list} role="list" data-work-scroll="attention-list">{visible.map((item, index) => {
          const summary = item.reason || item.questions?.find(question => question.status === (stage === 'deferred' ? 'deferred' : 'open'))?.prompt;
          return <li key={item.id} data-attention-row={item.id}>
            <button type="button" className={styles.entry} data-work-item={item.id} aria-current={current?.id === item.id || undefined}
              onClick={() => setSelection({ id: item.id, index })}>
              <strong title={item.title}>{item.title}</strong>
              <small className={styles.metadata}>
                {attentionKinds(item).map(kind => <span className={styles.signal} data-kind={kind} key={kind}>
                  <WorkIcon name={signals[kind].icon} width="12" height="12" />{signals[kind].label}
                </span>)}
                {item.project && <span className={styles.project} title={item.project}>{item.project}</span>}
              </small>
              {summary && <span className={styles.summary} title={summary}>{summary}</span>}
            </button>
          </li>;
        })}</ul>}
      </div>
      {current && <section key={current.id} className={styles.detail} aria-label="待处理详情" data-attention-detail data-work-scroll="attention-detail">
        <div className={styles.detailInner}>
          <header className={styles.detailHeading}>
            <h2>{current.title}</h2>
            <div className={styles.actions}>
              <WorkButton icon="open" compact onClick={() => work.select(current.id)}>
                {current.id.startsWith('work_') ? '打开任务' : '打开执行记录'}
              </WorkButton>
              {runId && <WorkButton compact onClick={() => work.select(runId)}>查看执行</WorkButton>}
            </div>
          </header>
          {sectionOrder.map(kind => <Fragment key={kind}>{sections?.[kind]}</Fragment>)}
        </div>
      </section>}
    </div>
  </section>;
}
