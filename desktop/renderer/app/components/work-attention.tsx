import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DesktopAPI } from '../../../shared/types';
import { workStages, type WorkAttentionEntry } from '../../../shared/work';
import { SegmentedTabs } from '../../shared/components/segmented-tabs';
import { Icon } from '../../shared/icons/icon';
import type { WorkModel } from '../models/work';
import { WorkStageMark } from './work-stage-mark';
import styles from './work.module.scss';

export function WorkAttention({ work, api, discuss, discussAll }: {
  work: WorkModel; api: DesktopAPI;
  discuss: (item: WorkAttentionEntry) => void; discussAll: (stage?: WorkAttentionEntry['stage']) => void;
}) {
  const [entries, setEntries] = useState<WorkAttentionEntry[]>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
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
  const stage = work.attentionStage;
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!full || !work.attentionReturnItem || !entries) return;
    const row = panel.current?.querySelector<HTMLButtonElement>(`[data-work-item="${CSS.escape(work.attentionReturnItem)}"]`);
    (row || panel.current)?.focus();
    work.attentionReturnItem = '';
  }, [full, entries, work]);
  if (!full && !entries?.length && !error) return null;
  const visible = full ? entries?.filter(item => stage === 'all' || item.stage === stage) : entries?.slice(0, 5);
  return <section ref={panel} tabIndex={full ? -1 : undefined} className={styles.decisionQueue} aria-label={full ? '待判断任务列表' : '待你判断'}>
    <header className={styles.collectionHeading}>
      {full ? <SegmentedTabs choice label="筛选待判断任务" value={stage} onChange={value => {
        work.attentionStage = value; work.changed();
      }} options={(['all', 'review', 'blocked'] as const).map(value => {
        const label = value === 'all' ? '全部' : workStages[value];
        const count = value === 'all' ? entries?.length : entries?.filter(item => item.stage === value).length;
        return { value, ariaLabel: count === undefined ? label : `${label}，${count} 项`,
          label: <>{label}{count !== undefined && <small>{count}</small>}</> };
      })} /> : <h2>待你判断 {entries && <small>{entries.length} 项</small>}</h2>}
      {!!visible?.length && !error && <button type="button" onClick={() => discussAll(full && stage !== 'all' ? stage : undefined)}>与 Being 一起看</button>}
    </header>
    {error ? <p role="alert">{error} <button type="button" onClick={() => setRetry(value => value + 1)}>重试</button></p>
      : !entries ? <p className={styles.hint} role="status">正在读取待判断的任务…</p>
      : !visible?.length ? <p className={styles.hint} role="status">{!entries.length || stage === 'all'
        ? '当前没有待审核或已阻塞的任务。' : `当前没有「${workStages[stage]}」的任务。`}</p>
      : <ul className={styles.attentionList}>{visible.map(item =>
        <li key={item.id}>
          <button type="button" data-work-item={item.id} onClick={() => work.select(item.id)}>
            <strong>{item.title}</strong>
            <small className={styles.attentionMeta}><WorkStageMark stage={item.stage} />{workStages[item.stage]}
              <span>{item.project || (item.projectId ? '未同步项目' : '未分配项目')}</span></small>
            {item.reason && <small className={styles.attentionReason} title={item.reason}>{item.reason}</small>}
          </button>
          <button type="button" className={styles.attentionAction} aria-label={`${item.stage === 'review' ? '让 Being 核对' : '让 Being 排查'}「${item.title}」`}
            onClick={() => discuss(item)}><Icon name="rail-chat" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <span><span className={styles.actionPrefix}>请 Being </span>{item.stage === 'review' ? '核对' : '排查'}</span></button>
        </li>)}</ul>}
    {!full && <button type="button" className={styles.factLink} onClick={() => {
      work.attentionStage = 'all'; work.openPanel('attention');
    }}>{entries && entries.length > 5 ? `查看全部 ${entries.length} 项` : '打开待判断列表'}<Icon name="chat-chevron-right" width="14" height="14" /></button>}
  </section>;
}
