import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DesktopAPI } from '../../../shared/types';
import { workNeedsAttention, workStages, type WorkAttentionEntry } from '../../../shared/work';
import { SegmentedTabs } from '../../shared/components/segmented-tabs';
import { Icon } from '../../shared/icons/icon';
import type { WorkModel } from '../models/work';
import { WorkQuestionCard } from '../../shared/components/work-question';
import { WorkStageMark } from './work-stage-mark';
import styles from './work.module.scss';
import queue from './work-attention.module.scss';

const queueFilters = {
  all: { label: '待处理', prompt: '帮我看看各项目待审核、已阻塞和待答复的任务，哪些需要我决定？' },
  questions: { label: '待答复', prompt: '帮我看看各项目待答复的问题，我需要补充哪些信息？' },
  review: { label: workStages.review, prompt: '帮我看看各项目待审核的任务，哪些需要我验收？' },
  blocked: { label: workStages.blocked, prompt: '帮我看看各项目已阻塞的任务，我可以怎么推进？' },
  deferred: { label: '已暂缓', prompt: '帮我看看各项目已暂缓的问题，哪些现在可以继续处理？' },
} satisfies Record<WorkModel['attentionStage'], { label: string; prompt: string }>;

export function WorkAttention({ work, api, discuss, discussAll }: {
  work: WorkModel; api: DesktopAPI;
  discuss: (item: WorkAttentionEntry) => void; discussAll: (prompt: string) => void;
}) {
  const [entries, setEntries] = useState<WorkAttentionEntry[]>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [selectedId, setSelectedId] = useState('');
  const endpoint = work.endpoint;
  useEffect(() => {
    if (!endpoint) return;
    let revision = 0;
    const load = async () => {
      const request = ++revision;
      try {
        const next = await work.workRequest<WorkAttentionEntry[]>('attention');
        if (request === revision) { setEntries(next); setError(''); }
      } catch (error) {
        if (request === revision) setError((error as Error).message);
      }
    };
    const unsubscribe = api.onWorkChanged?.(changed => { if (changed === endpoint) void load(); });
    void load();
    return () => { revision++; unsubscribe?.(); };
  }, [api, work, endpoint, retry]);

  const full = work.panel === 'attention';
  const stage = full ? work.attentionStage : 'all';
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!full || !work.attentionReturnItem || !entries) return;
    const row = panel.current?.querySelector<HTMLButtonElement>(`[data-work-item="${CSS.escape(work.attentionReturnItem)}"]`);
    setSelectedId(work.attentionReturnItem);
    (row || panel.current)?.focus();
    work.attentionReturnItem = '';
  }, [full, entries, work]);
  if (!full && !entries && !error) return null;
  const active = entries?.filter(item => workNeedsAttention(item));
  const groups = {
    all: active, questions: active?.filter(item => item.questions?.some(q => q.status === 'open')),
    review: active?.filter(item => item.stage === 'review'), blocked: active?.filter(item => item.stage === 'blocked' || item.reason !== undefined),
    deferred: entries?.filter(item => item.questions?.some(q => q.status === 'deferred')),
  };
  const visible = full ? groups[stage] : active?.slice(0, 5);
  const selected = full ? visible?.find(item => item.id === selectedId) || visible?.[0] : undefined;
  const tabs: (typeof stage)[] = ['all', 'questions', 'review', 'blocked', 'deferred'];
  return <section ref={panel} tabIndex={full ? -1 : undefined} data-full={full || undefined} className={`${styles.decisionQueue}${full ? ' ' + queue.full : ''}`} aria-label={full ? '待我处理的任务' : '待我处理'}>
    <header className={styles.collectionHeading}>
      {full ? <SegmentedTabs choice label="筛选待判断任务" value={stage} onChange={value => {
        setSelectedId(''); work.attentionStage = value; work.changed();
      }} options={tabs.map(value => {
        const label = queueFilters[value].label;
        const count = groups[value]?.length;
        return { value, ariaLabel: count === undefined ? label : `${label}，${count} 项`,
          label: <>{label}{count !== undefined && <small>{count}</small>}</> };
      })} /> : <h2>待我处理 {!!active?.length && <small>{active.length} 项</small>}</h2>}
      {!!visible?.length && !error && <button type="button" onClick={() => discussAll(queueFilters[stage].prompt)}>与 Being 一起看</button>}
    </header>
    {error ? <p role="alert">{error} <button type="button" onClick={() => setRetry(value => value + 1)}>重试</button></p>
      : !entries ? <p className={styles.hint} role="status">正在读取待处理事项…</p>
      : !visible?.length ? <p className={styles.hint} role="status">{stage === 'all'
        ? '当前没有需要你处理的事项。' : `当前没有「${queueFilters[stage].label}」的任务。`}</p>
      : full && selected ? <div className={queue.panes}>
        <nav className={queue.queue} aria-label="待处理队列">
          {visible.map(item => {
            const question = item.questions?.find(value => value.status === (stage === 'deferred' ? 'deferred' : 'open'));
            const signal = question ? stage === 'deferred' ? '已暂缓' : '待答复'
              : item.stage === 'review' ? workStages.review : workStages.blocked;
            return <button key={item.id} type="button" data-work-item={item.id} aria-current={item.id === selected.id || undefined}
              onClick={() => setSelectedId(item.id)}>
              <small data-blocked={!question && item.stage !== 'review' || undefined}>{signal}{item.project && ` · ${item.project}`}</small>
              <strong>{item.title}</strong>
            </button>;
          })}
        </nav>
        <section className={queue.detail} aria-label="待处理详情">
          <div className={queue.document}>
            <header>
              <div>{selected.project && <small>{selected.project}</small>}<h2>{selected.title}</h2></div>
              <button type="button" onClick={() => work.select(selected.id)}>查看任务</button>
            </header>
            {selected.reason && <p className={queue.reason}>{selected.reason}</p>}
            {selected.questions?.filter(question => (stage === 'deferred') === (question.status === 'deferred')).map(question =>
              <WorkQuestionCard key={selected.id + ':' + question.id} question={question} submit={async (action, answer) => {
                await work.workRequest(`items/${selected.id}/questions`, 'POST', { id: question.id, action, answer });
                setRetry(value => value + 1);
              }} />)}
            {selected.stage === 'review' && <p>待核对{selected.deliveryVersion ? `交付 v${selected.deliveryVersion}` : '执行结果'}</p>}
            {(selected.stage === 'blocked' || selected.reason !== undefined || selected.stage === 'review') &&
              stage !== 'deferred' && stage !== 'questions' && <button type="button"
                aria-label={`${selected.stage === 'review' ? '让 Being 核对' : '让 Being 排查'}「${selected.title}」`}
                onClick={() => discuss(selected)}><Icon name="rail-chat" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" />
                {selected.stage === 'review' ? '请 Being 核对' : '请 Being 排查'}</button>}
          </div>
        </section>
      </div> : <ul className={styles.attentionList}>{visible.map(item =>
        <li key={item.id}>
          <button type="button" data-work-item={item.id} onClick={() => work.select(item.id)}>
            <strong>{item.title}</strong>
            <small className={styles.attentionMeta}><span><WorkStageMark stage={item.stage} />{workStages[item.stage]}</span>
              <span title={item.project}>{item.project || (item.projectId ? '未同步项目' : '未分配项目')}</span></small>
            {item.stage === 'review' && <small>待核对{item.deliveryVersion ? `交付 v${item.deliveryVersion}` : '执行结果'}</small>}
            {item.questions?.some(q => q.status === 'open') && <small className={styles.attentionReason}>{item.questions.find(q => q.status === 'open')?.prompt}</small>}
            {item.reason && <small className={styles.attentionReason} title={item.reason}>{item.reason}</small>}
          </button>
          {!full && item.questions?.some(q => q.status === 'open') ? <button type="button" className={styles.attentionAction}
            onClick={() => { work.attentionStage = 'questions'; work.openPanel('attention', item.id); }}>答复问题</button>
            : (item.stage === 'blocked' || item.reason !== undefined || item.stage === 'review') && stage !== 'deferred' && stage !== 'questions' && <button type="button" className={styles.attentionAction} aria-label={`${item.stage === 'review' ? '让 Being 核对' : '让 Being 排查'}「${item.title}」`}
            onClick={() => discuss(item)}><Icon name="rail-chat" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <span><span className={styles.actionPrefix}>请 Being </span>{item.stage === 'review' ? '核对' : '排查'}</span></button>}
        </li>)}</ul>}
    {!full && (!!active?.length || !!groups.deferred?.length) && <button type="button" className={styles.factLink} onClick={() => {
      work.attentionStage = !active?.length && groups.deferred?.length ? 'deferred' : 'all'; work.openPanel('attention');
    }}>{!active?.length && groups.deferred?.length ? `查看已暂缓的 ${groups.deferred.length} 项` : `查看全部 ${active?.length} 项`}<Icon name="chat-chevron-right" width="14" height="14" /></button>}
  </section>;
}
