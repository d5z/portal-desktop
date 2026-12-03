import type { SceneTask } from '../../../shared/types';
import { SteeringMark } from './steering-mark';
import { thingsCopy } from '../../shared/lib/things-copy';
import { useEffect, useId, useRef, useState } from 'react';
import type { ConversationWork, ConversationWorkBranch } from '../../../shared/work-conversation';
import type { WorkDelegation } from '../../../shared/work-collaboration';
import type { WorkChatSource } from '../../../shared/work';
import type { PlaceTarget } from '../../shared/lib/navigation';
import { IconButton } from '../../shared/components/icon-button';
import { Icon } from '../../shared/icons/icon';
import { requestDelegation, WorkDelegations } from '../../shared/components/work-delegation';
import styles from './work-run-dock.module.scss';

type DockState = ConversationWorkBranch['state'] | 'waiting' | 'scheduled';
type DockBranch = Omit<ConversationWorkBranch, 'state'> & { state: DockState; waitsForCondition?: boolean; record?: WorkDelegation };
type DockWork = Omit<ConversationWork, 'branches'> & { branches: DockBranch[] };

const labels: Record<DockState, string> = {
  accepted: '已接下', starting: '正在确认启动', queued: '排队中', running: '正在执行', unconfirmed: '状态待核对',
  blocked: '等待处理', waiting: '等待条件', scheduled: '已安排',
  delivered: '已交回', failed: '执行失败', returned: '已交还', stopped: '已停止', ended: '执行已结束',
};
const summaryStates = [
  ['running', '正在执行'], ['queued', '排队'], ['waiting', '等待条件'], ['blocked', '等待处理'],
  ['scheduled', '已安排'], ['starting', '确认启动'], ['accepted', '已接下'], ['unconfirmed', '待核对'],
] as const;

function elapsed(ms: number) {
  if (ms >= 0 && ms < 10000) return (ms / 1000).toFixed(1) + '秒';
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds < 60 ? seconds + '秒' : Math.floor(seconds / 60) + '分' + String(seconds % 60).padStart(2, '0') + '秒';
}

function SteeringGroup({ work, tasks, endpoint, initialOpen, first, unavailable, selected, selectedMissing, onSelect, openPlan, openTask, openSource, openRun, openRelated, sceneId }: {
  work: DockWork; tasks: SceneTask[]; endpoint: string; initialOpen: boolean; first: boolean; unavailable: boolean;
  sceneId: string; openRelated: (target: PlaceTarget) => void; selected?: string; selectedMissing: boolean; onSelect: (branch?: DockBranch) => void;
  openPlan: () => void; openTask: () => void; openSource: (source: WorkChatSource) => void; openRun: (id: string) => void;
}) {
  const [open, setOpen] = useState(initialOpen);
  const [chosen, setChosen] = useState<string>();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const requests = useRef(new Map<string, { text: string; id: string }>());
  const [notice, setNotice] = useState<{ key: string; text: string }>();
  const groupId = useId();
  const { branches } = work;
  const currentBranches = selectedMissing ? branches.filter(branch => branch.id !== selected) : branches;
  const running = currentBranches.filter(branch => branch.state === 'running');
  const defaultTarget = running.length === 1 ? running[0] : currentBranches.length === 1 ? currentBranches[0] : undefined;
  const target = chosen ? currentBranches.find(branch => branch.id === chosen) : defaultTarget;
  const record = target?.record;
  const attempt = record?.attempt;
  const targetKey = target ? JSON.stringify([target.id, target.runId]) : '';
  const draft = drafts[targetKey] || '';
  const authorized = record && !record.authorization.withdrawnAt && !unavailable;
  const canPause = authorized && record.status !== 'returned' && record.status !== 'delivered';
  const canSteer = authorized && target?.state === 'running' && attempt?.sessionId && target.runId && attempt.runId === target.runId;
  const lastSteer = record?.control?.events.filter(e => e.runId === target?.runId && e.action === 'steer').at(-1);
  const unconfirmed = lastSteer?.state === 'unconfirmed' || lastSteer?.state === 'sending';
  const operation = async (action: 'pause' | 'resume' | 'steer') => {
    if (!record || pending || (action === 'steer' ? !canSteer || !draft.trim() || unconfirmed : !canPause)) return;
    setPending(true);
    setNotice(undefined);
    try {
      let request = requests.current.get(targetKey);
      if (action === 'steer' && request?.text !== draft.trim()) {
        request = { text: draft.trim(), id: crypto.randomUUID() };
        requests.current.set(targetKey, request);
      }
      const next = await requestDelegation<WorkDelegation>('beings://chat', endpoint,
        '/' + encodeURIComponent(record.id) + '?scene=' + encodeURIComponent(record.source.sceneId), {
          action, runId: target?.runId, attemptId: attempt?.id, revision: record.control?.revision ?? 0,
          ...(action === 'steer' && { requestId: request?.id, message: draft.trim() }),
        });
      if (action === 'steer') {
        const event = next.control?.events.find(e => e.id === request?.id);
        if (event?.state === 'submitted' || event?.state === 'rejected') requests.current.delete(targetKey);
        if (event?.state === 'submitted') setDrafts(values => ({ ...values, [targetKey]: '' }));
        setNotice({ key: targetKey, text: event?.state === 'submitted' ? '已发送补充' : event?.state === 'rejected' ? '补充未送达，内容已保留。' : '补充送达待确认。' });
      } else setNotice({ key: targetKey, text: next.pausedAt ? '已暂停这一步的后续安排' : '已恢复这一步的后续安排' });
    } catch (error) { setNotice({ key: targetKey, text: (error as Error).message }); }
    finally { setPending(false); window.dispatchEvent(new Event('beings:work-changed')); }
  };
  const branchState = (b: DockBranch) => b.question && ['accepted', 'blocked', 'waiting'].includes(b.state) ? '等你确认' : labels[b.state];
  const taskFor = (b: DockBranch) => tasks.find(task => task.id === b.runId && task.sceneId === sceneId);
  const liveTask = running.length === 1 ? taskFor(running[0]) : undefined;
  const executor = liveTask?.executor || (running.length === 1 ? running[0].record?.attempt?.executor : undefined);
  const created = currentBranches.flatMap(branch => { const task = taskFor(branch); return task ? [task.createdAt] : []; });
  const displayBranch = running[0] || currentBranches.find(branch => branch.question)
    || currentBranches.find(branch => summaryStates.some(([state]) => state === branch.state)) || currentBranches[0];
  const state = unavailable ? '状态待核对' : displayBranch ? branchState(displayBranch) : '已移出进行中';
  const verifyingRun = target?.state === 'running' && target.delegationId && !record;
  const placeholder = canSteer ? (running.length === 1 ? '补充执行要求…' : '补充给「' + target.title + '」…')
    : verifyingRun ? '等待核对执行状态…' : running.length > 1 && !target ? '先选择要补充的步骤' : '当前步骤不可补充';
  const pauseLabel = record?.pausedAt ? '恢复后续安排' : '暂停后续安排';
  const selectDetail = (b: DockBranch) => { setChosen(b.id); onSelect(b.id === selected ? undefined : b); };
  return <li className={styles.group}>
    <details open={open} onToggle={e => { if (e.target === e.currentTarget) setOpen(e.currentTarget.open); }}>
      <summary className={styles.groupSummary}>
        <span className={styles.heading}><strong>{work.title}</strong>
          <small>{executor && (executor === 'internal' ? '内置执行器' : executor) + ' · '}{running.length === 1 ? '第 ' + (branches.indexOf(running[0]) + 1) + ' / ' + branches.length + ' 步' : branches.length + ' 个步骤'}</small></span>
        <span className={styles.status} data-active={!unavailable && running.length > 0}><i aria-hidden="true" />{state}
          {running.length > 0 && created.length > 0 && !unavailable && <span title="自本组最早的运行创建起"> · {elapsed(Date.now() - Math.min(...created))}</span>}</span>
      </summary>
      <ol className={styles.timeline} aria-label={work.title + '的步骤'}>{branches.map(branch => {
        const detailId = groupId + '-' + branch.id;
        const current = branch.id === selected;
        const retained = selectedMissing && current;
        const description = retained ? '已移出进行中' : branchState(branch);
        const native = taskFor(branch);
        const complete = branch.state === 'delivered' || branch.state === 'ended';
        const active = branch.state === 'running' && !retained;
        const more = branch.question ? '查看问题' : '查看步骤';
        return <li key={branch.id} data-state={active ? 'active' : complete ? 'complete' : 'other'}>
          <div className={styles.branch}>
            <SteeringMark kind={active ? 'active' : complete ? 'complete' : 'pending'} />
            <button type="button" className={styles.rowLabel} aria-pressed={chosen === branch.id} aria-description={description} title={branch.title + ' · ' + description}
              onClick={() => {
                setChosen(branch.id);
                if (branch.question) onSelect(current ? undefined : branch);
                else if (!branch.delegationId && branch.runId) openRun(branch.runId);
              }}>{branch.title}</button>
            {native && (native.endedAt || active) ? <small title="自本次运行创建起">{elapsed((native.endedAt || Date.now()) - native.createdAt)}</small> :
              !active && !complete && branch.state !== 'queued' && <small>{description}{!retained && branch.waitsForCondition && ' · 等待条件'}</small>}
            <div className={styles.actions}>
              {work.taskId && <IconButton label="查看原任务" onClick={openTask}><Icon name="lucide-list-todo" width="14" height="14" /></IconButton>}
              {branch.source && <IconButton label="查看原消息" onClick={() => openSource(branch.source!)}><Icon name="lucide-message-circle" width="14" height="14" /></IconButton>}
              {branch.runId && <IconButton label="查看执行" onClick={() => openRun(branch.runId!)}><Icon name="chat-external-link" width="14" height="14" /></IconButton>}
              {branch.delegationId && <IconButton label={more} aria-expanded={current} aria-controls={current ? detailId : undefined}
                onClick={() => selectDetail(branch)}><Icon name={branch.question ? 'lucide-message-circle-question-mark' : 'lucide-list'} width="14" height="14" /></IconButton>}
            </div>
          </div>
          {branch.question && !current && <p className={styles.question}>{branch.question.text}</p>}
          {current && branch.delegationId && <div className={styles.step} id={detailId}>
            <WorkDelegations key={branch.delegationId} endpoint={endpoint} sceneId={sceneId} delegationId={branch.delegationId}
              openPlace={openRelated} />
          </div>}
        </li>;
      })}</ol>
      <div className={styles.footer}>
        <div role="group" className={styles.composer} aria-label={target ? '补充给' + target.title : '补充执行要求'}>
          <input type="text" aria-label="补充执行要求" maxLength={6000}
            placeholder={placeholder} title={target ? '补充给' + target.title : placeholder}
            value={draft} disabled={!canSteer || pending || unconfirmed} onChange={e => setDrafts({ ...drafts, [targetKey]: e.target.value })}
            onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); void operation('steer'); } }} />
          <IconButton className={styles.send} onClick={() => void operation('steer')} label="发送给这次运行" disabled={!canSteer || !draft.trim() || pending || unconfirmed}>
            <SteeringMark kind="send" /></IconButton>
        </div>
        {(notice?.key === targetKey || unconfirmed) && <p role="status">{notice?.key === targetKey ? notice.text : '补充送达待确认。'}</p>}
      </div>
    </details>
    {first ? <IconButton className={styles.spark} label={thingsCopy.view} onClick={openPlan}><SteeringMark kind="spark" /></IconButton> :
      <span className={styles.spark} aria-hidden="true"><SteeringMark kind="spark" /></span>}
    {canPause || verifyingRun ? <IconButton className={styles.pause} label={pauseLabel + ' · ' + target!.title} title={pauseLabel + ' · ' + target!.title + '（仅影响后续安排）'}
      disabled={pending || !canPause} onClick={() => void operation(record?.pausedAt ? 'resume' : 'pause')}><SteeringMark kind={record?.pausedAt ? 'resume' : 'pause'} /></IconButton> :
      <button type="button" className={styles.pause} aria-label={open ? '收起步骤' : '展开步骤'} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={open ? 'lucide-chevron-down' : 'lucide-chevron-right'} width="14" height="14" /></button>}
  </li>;
}

export function WorkRunDock({ endpoint, sceneId, tasks, openPlace, openPlan, openSource, openRun }: {
  endpoint: string; sceneId: string; tasks: SceneTask[]; openPlace: (target: PlaceTarget) => void; openPlan: () => void;
  openSource: (source: WorkChatSource) => void; openRun: (id: string) => void;
}) {
  const [rows, setRows] = useState<DockWork[]>([]);
  const [unavailable, setUnavailable] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [selection, setSelection] = useState<{ work: DockWork; branch: DockBranch }>();
  const selected = selection?.branch.id;
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    let request = 0;
    const sceneQuery = '?scene=' + encodeURIComponent(sceneId);
    const read = async () => {
      if (document.hidden) return;
      const revision = ++request;
      try {
        const response = await fetch('beings://chat/api/work/conversation' + sceneQuery, {
          headers: { 'X-Being-Endpoint': endpoint }, signal: controller.signal,
        });
        if (!response.ok) throw new Error();
        const next: ConversationWork[] = await response.json();
        const resolved = await Promise.all(next.map(async row => ({
          ...row,
          branches: await Promise.all(row.branches.map(async (branch): Promise<DockBranch> => {
            const checkSchedule = branch.state === 'accepted' || branch.state === 'blocked';
            if (!branch.delegationId || (!checkSchedule && !(expanded && branch.state === 'running'))) return branch;
            const record = await requestDelegation<WorkDelegation>('beings://chat', endpoint,
              '/' + encodeURIComponent(branch.delegationId) + sceneQuery, undefined, controller.signal).catch(() => undefined);
            if (!record) return branch;
            if (!checkSchedule) return { ...branch, record };
            const schedule = record.schedule;
            if (schedule && !schedule.cancelled && record.scheduleReceipt?.registrations.some(
              registration => registration.version === schedule.version && registration.state === 'registered',
            )) return { ...branch, record, state: 'scheduled', waitsForCondition: Boolean(schedule.condition) };
            return schedule?.condition && !schedule.cancelled ? { ...branch, record, state: 'waiting' } : { ...branch, record };
          })),
        })));
        if (!controller.signal.aborted && revision === request) {
          setRows(resolved);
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
  }, [endpoint, sceneId, expanded]);

  const selectedMissing = selection && !rows.some(row => row.branches.some(branch => branch.id === selected));
  let visibleRows = rows;
  // Keep the step the user explicitly opened in place after an answer or stop removes it from the live list.
  if (selectedMissing) {
    const { work, branch } = selection;
    const isStillListed = rows.some(row => row.id === work.id);
    visibleRows = isStillListed
      ? rows.map(row => row.id === work.id ? { ...row, branches: [...row.branches, branch] } : row)
      : [...rows, { ...work, branches: [branch] }];
  }
  const pending = new Set(rows.flatMap(row => row.branches.flatMap(branch => branch.question ? [branch.question.id] : []))).size;
  if (!rows.length && !expanded) return null;
  const summaryParts = summaryStates.flatMap(([state, label]) => {
    const count = rows.filter(row => row.branches.some(branch => branch.state === state &&
      (!branch.question || !['accepted', 'blocked', 'waiting'].includes(state)))).length;
    return count ? [label + ' ' + count] : [];
  });
  if (pending) summaryParts.push('等你确认 ' + pending);
  const summary = unavailable ? '工作状态待核对' : summaryParts.join(' · ') || '工作进展';
  const compactSummary = !unavailable && summaryParts.length > 3
    ? (pending ? [...summaryParts.slice(0, 2), summaryParts.at(-1)] : summaryParts.slice(0, 3)).join(' · ')
    : summary;
  const navigate = (action: () => void) => {
    panel.current?.hidePopover();
    action();
  };
  return <div className={styles.dock}>
    <button ref={trigger} type="button" className={styles.trigger} popoverTarget={id} aria-expanded={expanded} aria-label={summary} title={summary}>
      <span className={styles.triggerMark}><SteeringMark kind="spark" /></span>
      <span>{compactSummary}</span>
      {compactSummary !== summary && <small aria-hidden="true">+{summaryParts.length - 3}</small>}
      <Icon className={styles.chevron} name="lucide-chevron-down" width="13" height="13" />
    </button>
    <div ref={panel} id={id} popover="auto" className={styles.panel} aria-label="当前对话的工作"
      onToggle={event => {
        if (event.target !== event.currentTarget) return;
        const open = event.newState === 'open';
        setExpanded(open);
        if (!open) setSelection(undefined);
      }}
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return;
        event.preventDefault();
        panel.current?.hidePopover();
        trigger.current?.focus({ preventScroll: true });
      }}>
      {unavailable && <p role="status">暂时无法核对状态。以下为上次读取的记录。</p>}
      {!visibleRows.length && !unavailable && <p role="status">当前没有在途工作或待答问题。</p>}
      <ul className={styles.work}>{visibleRows.map((row, index) =>
        <SteeringGroup key={row.id} work={row} tasks={tasks} endpoint={endpoint} sceneId={sceneId}
          first={index === 0} initialOpen={index === 0} unavailable={unavailable} selected={selected} selectedMissing={Boolean(selectedMissing)}
          onSelect={branch => setSelection(branch ? { work: row, branch } : undefined)}
          openPlan={() => navigate(openPlan)} openTask={() => navigate(() => openPlace({ view: 'work', id: row.taskId }))}
          openRelated={place => navigate(() => openPlace(place))} openSource={source => navigate(() => openSource(source))}
          openRun={runId => navigate(() => openRun(runId))} />
      )}</ul>
    </div>
  </div>;
}
