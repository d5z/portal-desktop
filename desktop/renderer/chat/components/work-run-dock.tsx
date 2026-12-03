import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ConversationWork, ConversationWorkBranch } from '../../../shared/work-conversation';
import type { WorkChatSource } from '../../../shared/work';
import type { PlaceTarget } from '../../shared/lib/navigation';
import { WorkDelegations } from '../../shared/components/work-delegation';
import styles from './work-run-dock.module.scss';

const labels: Record<ConversationWorkBranch['state'], string> = {
  accepted: '已接下', starting: '正在启动', queued: '等待执行', running: '正在执行', unconfirmed: '状态待确认',
  blocked: '等待处理', delivered: '已交回', failed: '执行失败', returned: '已交还', stopped: '已停止', ended: '执行已结束',
};

export function WorkRunDock({ endpoint, sceneId, openPlace, openPlan, openSource, openRun }: {
  endpoint: string; sceneId: string; openPlace: (target: PlaceTarget) => void; openPlan: () => void;
  openSource: (source: WorkChatSource) => void; openRun: (id: string) => void;
}) {
  const [rows, setRows] = useState<ConversationWork[]>([]);
  const [unavailable, setUnavailable] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState('');
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const step = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (selected) step.current?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  useEffect(() => {
    const controller = new AbortController();
    let request = 0;
    const read = async () => {
      if (document.hidden) return;
      const revision = ++request;
      try {
        const response = await fetch('beings://chat/api/work/conversation?scene=' + encodeURIComponent(sceneId),
          { headers: { 'X-Being-Endpoint': endpoint }, signal: controller.signal });
        if (!response.ok) throw new Error();
        const next: ConversationWork[] = await response.json();
        if (!controller.signal.aborted && revision === request) {
          setRows(next);
          setUnavailable(false);
        }
      } catch {
        if (!controller.signal.aborted && revision === request) setUnavailable(true);
      }
    };
    void read();
    const tick = setInterval(read, 3500);
    window.addEventListener('beings:work-changed', read);
    document.addEventListener('visibilitychange', read);
    return () => {
      controller.abort();
      clearInterval(tick);
      window.removeEventListener('beings:work-changed', read);
      document.removeEventListener('visibilitychange', read);
    };
  }, [endpoint, sceneId]);

  const active = rows.filter(row => row.active).length;
  const pending = rows.flatMap(row => row.branches.filter(branch => branch.question)).length;
  if (!rows.length && !expanded) return null;
  const summary = unavailable ? '工作状态待核对' : [
    active ? '正在处理 ' + active : '', pending ? '等你确认 ' + pending : '',
  ].filter(Boolean).join(' · ') || '对话工作进展';
  const navigate = (action: () => void) => {
    panel.current?.hidePopover();
    action();
  };
  return <div className={styles.dock}>
    <button ref={trigger} type="button" className={styles.trigger} popoverTarget={id} aria-expanded={expanded}>
      <span className={styles.indicator} aria-hidden="true" />{summary}<span aria-hidden="true" className={styles.chevron}>⌄</span>
    </button>
    <div ref={panel} id={id} popover="auto" className={styles.panel} aria-label="当前对话的工作"
      onToggle={event => { const open = event.newState === 'open'; setExpanded(open); if (!open) setSelected(''); }}
      onKeyDown={event => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        panel.current?.hidePopover();
        trigger.current?.focus();
      }}>
      <header><strong>当前对话的工作</strong><button type="button" onClick={() => navigate(openPlan)}>在 Plan 中查看 ↗</button></header>
      {unavailable && <p role="status">暂时无法核对状态。</p>}
      {!rows.length && !unavailable && <p role="status">当前没有在途工作或待答问题。</p>}
      {!!rows.length && <ul className={styles.work}>{rows.map(row => <li key={row.id}>
        <details>
          <summary><strong>{row.title}</strong><span>{row.branches.length > 1 ? row.branches.length + ' 路' : labels[row.branches[0].state]}
            {row.branches.some(branch => branch.question) && ' · 待答'}</span></summary>
          {row.taskId && <button type="button" onClick={() => navigate(() => openPlace({ view: 'work', id: row.taskId }))}>查看工作</button>}
          <ul className={styles.branches}>{row.branches.map(branch => <li key={branch.id}>
            {row.branches.length > 1 && <div>{branch.title} <small>{labels[branch.state]}</small></div>}
            {branch.question && <p>{branch.question.text}</p>}
            <div className={styles.actions}>
              {branch.source && <button type="button" onClick={() => navigate(() => openSource(branch.source!))}>查看原消息</button>}
              {branch.runId && <button type="button" onClick={() => navigate(() => openRun(branch.runId!))}>查看执行</button>}
              {branch.delegationId && <button type="button" aria-controls={id + '-step'} aria-expanded={selected === branch.id} onClick={() => setSelected(selected === branch.id ? '' : branch.id)}>
                {branch.question ? '查看问题' : '查看步骤'}</button>}
            </div>
          </li>)}</ul>
        </details>
      </li>)}</ul>}
      {selected && <div id={id + '-step'} ref={step}>
        <WorkDelegations key={selected} endpoint={endpoint} sceneId={sceneId} delegationId={selected}
          openPlace={target => navigate(() => openPlace(target))} />
      </div>}
    </div>
  </div>;
}
