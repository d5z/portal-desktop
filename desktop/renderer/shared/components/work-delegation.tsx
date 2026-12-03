import { thingsCopy } from '../lib/things-copy';
import { useEffect, useRef, useState } from 'react';
import type { WorkDelegation } from '../../../shared/work-collaboration';
import { IconButton } from './icon-button';
import { Icon } from '../icons/icon';
import { ChatMessageMarkdown } from './markdown';
import { workDraftLink, type PlaceTarget } from '../lib/navigation';

export async function requestDelegation<T>(origin: string, endpoint: string, suffix: string, input?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(origin + '/api/work/delegations' + suffix, {
    method: input ? 'POST' : 'GET', signal,
    headers: { 'X-Being-Endpoint': endpoint, ...(input && { 'Content-Type': 'application/json' }) },
    body: input && JSON.stringify(input),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '暂时无法读取交办记录。');
  return result;
}

const labels = { accepted: '已接下', starting: '正在确认启动', running: '正在做', unconfirmed: '启动待确认',
  blocked: '等待处理', delivered: '已交回', failed: '未继续', returned: '已接回' };

type DelegationProps = {
  record: WorkDelegation; endpoint: string; origin: string; inline?: boolean; runControls?: boolean; focusDecision?: boolean; openSource?: (source: WorkDelegation['source']) => void;
  openPlace?: (target: PlaceTarget) => void; onDraft?: (text: string) => void; onUpdate: (record: WorkDelegation) => void;
};

function DelegationReceipt({ record, endpoint, origin, inline, runControls, focusDecision, openSource, openPlace, onDraft, onUpdate }: DelegationProps) {
  const [selected, setSelected] = useState('');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { setSelected(''); setEditing(false); }, [record.decision?.id, record.decision?.version, record.decision?.answers.length]);
  const decision = record.decision?.superseded ? undefined : record.decision;
  const answered = decision?.answers.at(-1);
  const deferred = decision?.deferred && (!decision.deferUntil || decision.deferUntil > Date.now());
  const run = record.attempt;
  const stop = record.control?.events.filter(event => event.runId === run?.runId && event.action === 'stop').at(-1);
  const supplement = record.control?.events.filter(event => event.runId === run?.runId && event.action === 'steer').at(-1);
  const running = run?.nativeState === 'running' || run?.nativeState === 'queued';
  const runLabel = run?.nativeState === 'cancelled' ? '已停止' : stop?.state === 'submitted' || stop?.state === 'unconfirmed'
    ? '停止待确认' : run?.nativeState === 'queued' ? '排队中' : labels[record.status];
  const action = async (name: string, answer?: string, additional?: object) => {
    setBusy(true); setError('');
    try {
      const next = await requestDelegation<WorkDelegation>(origin, endpoint, '/' + record.id +
        (origin === 'beings://chat' ? '?scene=' + encodeURIComponent(record.source.sceneId) : ''), {
        action: name, runId: record.attempt?.runId, attemptId: record.attempt?.id, revision: record.control?.revision ?? 0, questionId: decision?.id, version: decision?.version, answer, expected: answered?.answer, ...additional,
      });
      setEditing(false); setSelected(''); onUpdate(next);
    } catch (error) {
      const suffix = '/' + record.id + (origin === 'beings://chat' ? '?scene=' + encodeURIComponent(record.source.sceneId) : '');
      const latest = await requestDelegation<WorkDelegation>(origin, endpoint, suffix).catch(() => undefined);
      if (latest) onUpdate(latest);
      setError((error as Error).message);
    }
    finally { setBusy(false); }
  };
  const schedule = record.schedule;
  const registration = record.scheduleReceipt?.registrations.find(row => row.version === schedule?.version);
  const scheduled = schedule && !schedule.cancelled && registration?.state === 'registered';
  const proposal = record.scheduleProposal;
  const previousRegistration = record.scheduleReceipt?.registrations.filter(row => row.version !== schedule?.version).at(-1);
  const latestPeriod = record.scheduleReceipt?.periods.filter(row => row.version === schedule?.version).at(-1);
  const due = schedule ? new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short', timeZone: schedule.timeZone }).format(schedule.at) : '';
  const controls = (running || record.status === 'unconfirmed' || run?.notAcceptedAt || record.status !== 'returned' && record.status !== 'delivered') &&
      <details><summary className={runControls ? 'work-receipt-line' : undefined}>{runControls ? '本轮控制' : '执行控制'}</summary>
      <div className="work-receipt-actions">
        {run?.sessionId && running &&
          <button type="button" disabled={busy} onClick={() => void action(record.control?.owner === 'user' ? 'release' : 'take')}>
            {record.control?.owner === 'user' ? '交还会话' : '接手会话'}</button>}
        {running && !runControls && <button type="button" disabled={busy || stop?.state === 'submitted' || stop?.state === 'unconfirmed'}
          onClick={() => void action('stop')}>停止这次运行</button>}
        {(record.status === 'unconfirmed' || stop?.state === 'unconfirmed') &&
          <button type="button" disabled={busy} onClick={() => void action('recover')}>核对原运行</button>}
        {!!run?.notAcceptedAt && !record.pausedAt && !record.authorization.withdrawnAt &&
          <button type="button" disabled={busy} onClick={() => void action('retry')}>补投原请求</button>}
        {record.status === 'failed' && !!run?.settledResultId && record.authorization.effect === 'draft' &&
          !record.pausedAt && !record.authorization.withdrawnAt && record.control?.owner !== 'user' &&
          <button type="button" disabled={busy} onClick={() => void action('retry')}>用原要求再试一次</button>}
        {record.status !== 'returned' && record.status !== 'delivered' && <>
          <button type="button" disabled={busy} onClick={() => void action(record.pausedAt ? 'resume' : 'pause')}>
            {record.pausedAt ? '恢复后续安排' : '暂停后续安排'}</button>
          <button type="button" disabled={busy} onClick={() => void action('return')}>接回后续工作</button>
        </>}
      </div>
      {runControls && <small>{record.control?.owner === 'user' ? '你已接手此会话' : 'Being 负责此会话'}</small>}
    </details>;
  const header = <><strong>{record.step.outcome}</strong><small>{runLabel}</small></>;
  const decisionField = decision && <fieldset className="work-receipt-decision" disabled={busy || !!record.authorization.withdrawnAt}>
      <legend>{decision.question}</legend>
      <p>{decision.basis}</p>
      {answered && <p>你的答复 · {answered.answer}</p>}
      {deferred && !answered && <p>已暂缓{decision.deferUntil ? ' · ' + new Date(decision.deferUntil).toLocaleString() + ' 再查看' : ''}</p>}
      {(!answered || editing) && <>
        {decision.options.map((option, index) => <label key={index}>
          <input type="radio" name={`decision-${record.id}-${decision.version}`} checked={selected === option.label}
            onChange={() => setSelected(option.label)} />
          <span>{option.label}{decision.suggested === index && <small> · Being 建议</small>}<small className="work-decision-impact">{option.impact}</small></span>
        </label>)}
        {decision.options.length ? <details className="work-receipt-disclosure">
          <summary>写其他答复</summary>
          <input type="text" aria-label="其他答复" value={decision.options.some(option => option.label === selected) ? '' : selected}
            onChange={event => setSelected(event.target.value)} />
        </details> : <input type="text" aria-label="其他答复" placeholder="写下你的答复" value={selected}
          onChange={event => setSelected(event.target.value)} />}
        <div className="work-receipt-actions">
          <button type="button" className="work-receipt-primary" disabled={!selected.trim()} onClick={() => void action(answered ? 'correct' : 'answer', selected.trim())}>保存答复</button>
          {!answered && !deferred && <button type="button" onClick={() => void action('defer')}>稍后决定</button>}
          {deferred && <button type="button" onClick={() => void action('restore-question')}>恢复待答</button>}
        </div>
      </>}
      {answered && !editing && <button type="button" onClick={() => setEditing(true)}>更正答复</button>}
      {!answered && !deferred && <details><summary>设定下次查看时间</summary><form onSubmit={event => {
        event.preventDefault(); const time = new FormData(event.currentTarget).get('at');
        void action('defer', undefined, { until: new Date(String(time)).getTime() });
      }}><label>下次查看 <input type="datetime-local" name="at" required /></label><button type="submit">保存暂缓时间</button></form></details>}
    </fieldset>;
  if (focusDecision) return <section className="work-collaboration-receipt" aria-label="Being 的交办记录">
    {decisionField || <p>原问题已更新，请返回待判断查看。</p>}
    {record.next.detail && record.next.detail !== decision?.question && <p role="status">{record.next.detail}</p>}
    {openSource && <button type="button" onClick={() => openSource(record.source)}>
      <Icon name="lucide-message-circle" width="15" height="15" />查看原消息
    </button>}
    {error && <p role="alert">{error}</p>}
  </section>;
  const content = <>
    {record.next.detail && record.next.detail !== decision?.question && record.next.detail !== record.step.outcome && <p>{record.next.detail}</p>}
    {supplement?.state === 'submitted' && <p>补充已送达，是否采用待核对。</p>}
    {(supplement?.state === 'sending' || supplement?.state === 'unconfirmed') && <p>补充送达待确认。</p>}
    {supplement?.state === 'rejected' && <p>这次补充未送达。</p>}
    {record.delivery && <details><summary>查看交付{record.delivery.missing.length ? '与缺项' : ''}</summary>
      <ChatMessageMarkdown content={record.delivery.text} onPlace={openPlace} />
      {!!record.delivery.missing.length && <ul>{record.delivery.missing.map((missing, index) => <li key={index}>{missing}</li>)}</ul>}
    </details>}
    {decisionField}
    <div className="work-receipt-actions">
      {openSource && <IconButton label="查看原消息" onClick={() => openSource(record.source)}><Icon name="lucide-message-circle" width="15" height="15" /></IconButton>}
      {origin === 'beings://chat' && record.taskId && openPlace &&
        <IconButton label="查看原任务" onClick={() => openPlace({ view: 'work', id: record.taskId })}><Icon name="lucide-list-todo" width="15" height="15" /></IconButton>}
      {record.attempt?.runId && openPlace &&
        <IconButton label="查看实际运行" onClick={() => openPlace({ view: 'work', id: record.attempt!.runId })}><Icon name="chat-external-link" width="15" height="15" /></IconButton>}
      {onDraft && (record.taskId || record.attempt?.runId) && !record.authorization.withdrawnAt && record.control?.owner !== 'user' && record.status !== 'returned' &&
        <button type="button" onClick={() => onDraft(record.taskId ? workDraftLink(record.step.outcome, record.taskId) + ' '
          : workDraftLink(record.step.outcome, record.attempt!.runId!) + ' ')}>补充要求</button>}
    </div>
    {(record.pastDecisions?.length || record.decision?.superseded) ? <details><summary>原问题与答复历史</summary>
      <ul>{[...(record.pastDecisions || []), ...(record.decision?.superseded ? [record.decision] : [])].map(row => <li key={row.version}>
        {row.question} · {row.basis}{row.answers.map(answer => <p key={answer.at}>{answer.answer}</p>)}
      </li>)}</ul>
    </details> : null}
    {(schedule || proposal || origin === 'beings://desktop' && record.status !== 'returned') && <details>
      <summary>{scheduled ? `已安排 · ${due}` : schedule || proposal ? '安排与等待' : '安排后续'}</summary>
      {proposal && !record.authorization.withdrawnAt && <div>
        <p>Being 提议 · {new Date(proposal.schedule.at).toLocaleString(undefined, { timeZone: proposal.schedule.timeZone })}
          {' · '}{proposal.schedule.kind === 'reminder' ? '提醒' : proposal.schedule.kind === 'review' ? '复核' : '继续执行'}</p>
        {proposal.schedule.condition && <p>{proposal.schedule.condition.kind === 'decision' ? '等待这项决定'
          : proposal.schedule.condition.kind === 'task' ? '等待关联工作的实际结论' : '等待指定版本的资料'}</p>}
        {proposal.schedule.intervalMs && <p>定期办理 · {new Date(proposal.schedule.until!).toLocaleString(undefined, { timeZone: proposal.schedule.timeZone })} 结束</p>}
        <button type="button" disabled={busy} onClick={() => void action('confirm-schedule', undefined,
          { version: schedule?.version || 0, proposalId: proposal.id })}>确认这个安排</button>
      </div>}
      {schedule && <div>
        <p>{due} · {schedule.kind === 'reminder' ? '提醒' : schedule.kind === 'review' ? '复核' : '继续执行'}</p>
        <p role="status">{registration?.state === 'registered' ? '宿主已登记' : registration?.state === 'cancelled' ? '宿主已确认撤销'
          : schedule.cancelled ? '撤销待确认' : '登记待确认'}</p>
        {!registration && previousRegistration && <p>原登记仍可查。当前步骤已暂缓按原安排开始。</p>}
        {registration?.state === 'registered' && !record.scheduleMaySurviveExit && <p>退出客户端后需要另有在线宿主才能继续。</p>}
        {schedule.condition && <p>{schedule.condition.kind === 'decision'
          ? decision?.id !== schedule.condition.questionId || decision.version !== schedule.condition.version || decision.superseded
            ? '所需的决定版本已变化' : answered ? '已收到这项决定' : '等待这项决定'
          : schedule.condition.kind === 'task' ? '条件：关联工作的实际结论' : '条件：指定版本的资料'}</p>}
        {record.scheduleError && <p role="status">{record.scheduleError}</p>}
        {latestPeriod && <p>最近一期 · {latestPeriod.reason ||
          (latestPeriod.state === 'ended' ? '执行端已结束' : latestPeriod.state === 'started' ? '已由宿主启动' : '正在核对本期')}</p>}
        {record.scheduleReceipt?.periods.length ? <details><summary>查看各期记录</summary>
          <ul>{record.scheduleReceipt.periods.map(period => <li key={period.version + ':' + period.period}>
            {new Date(period.at).toLocaleString()} · {period.reason || (period.state === 'ended' ? '已结束' : period.state === 'started' ? '已启动' : '待核对')}
            {period.runId && openPlace && <button type="button" onClick={() => openPlace({ view: 'work', id: period.runId })}>查看这一轮</button>}
          </li>)}</ul>
        </details> : null}
        <div className="work-receipt-actions">
          {!registration && <button type="button" disabled={busy} onClick={() => void action('register-schedule', undefined, { version: schedule.version })}>核对登记</button>}
          {!schedule.cancelled && <button type="button" disabled={busy} onClick={() => void action('cancel-schedule', undefined, { version: schedule.version })}>撤销安排</button>}
        </div>
      </div>}
      {origin === 'beings://desktop' && !record.authorization.withdrawnAt && <form className="work-schedule-form" onSubmit={event => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        const at = new Date(String(values.get('time'))).getTime();
        const interval = Number(values.get('interval')) * 60_000;
        const until = new Date(String(values.get('until'))).getTime();
        const condition = values.get('decision') && decision ? { kind: 'decision', questionId: decision.id, version: decision.version }
          : schedule?.condition?.kind !== 'decision' ? schedule?.condition : undefined;
        void action('schedule', undefined, { kind: String(values.get('kind')), at, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          version: schedule?.version ?? 0, ...(interval && { intervalMs: interval, until }), ...(condition && { condition }) });
      }}>
        <label>届时怎么做<select name="kind" defaultValue={schedule?.kind || 'review'} disabled={busy}>
          <option value="review">复核</option><option value="reminder">提醒</option>
          {record.authorization.effect === 'draft' && <option value="run">继续执行</option>}
        </select></label>
        <label>时间<input type="datetime-local" name="time" required disabled={busy} /></label>
        {decision && <label><input type="checkbox" name="decision" defaultChecked={schedule?.condition?.kind === 'decision'} disabled={busy} />等这项决定</label>}
        <details><summary>按周期复核或继续</summary>
          <label>间隔（分钟）<input type="number" name="interval" min="1" disabled={busy} /></label>
          <label>结束时间<input type="datetime-local" name="until" disabled={busy} /></label>
        </details>
        <button type="submit" disabled={busy}>{schedule ? '保存改期' : '请求登记'}</button>
      </form>}
    </details>}
    {record.previousAttempts?.length && openPlace ? <details><summary>以前的运行</summary>
      {record.previousAttempts.map(attempt => attempt.runId && <button type="button" key={attempt.id}
        onClick={() => openPlace({ view: 'work', id: attempt.runId })}>{new Date(attempt.at).toLocaleString()} · 查看这一轮</button>)}
    </details> : null}
    {controls}
    {error && <p role="alert">{error}</p>}
  </>;
  if (runControls) return <div className="work-collaboration-receipt work-session-controls">
    {controls}
    {error && <p role="alert">{error}</p>}
  </div>;
  return inline && !decision && !proposal ? <details className="work-collaboration-receipt" aria-label="Being 的交办记录">
    <summary className="work-receipt-line">{header}</summary>
    {content}
  </details> : <section className="work-collaboration-receipt" data-work-card={Boolean(decision || proposal) || undefined} aria-label="Being 的交办记录">
    <header className="work-receipt-line">{header}</header>
    {content}
  </section>;
}

export function WorkDelegations({ endpoint, sceneId, messageSeq, taskId, delegationId, controlRunId, focusDecision, openPlace, openSource, onDraft, onUpdated }: {
  endpoint: string; sceneId?: string; messageSeq?: number; taskId?: string; delegationId?: string; controlRunId?: string; focusDecision?: boolean; onUpdated?: () => void;
  openPlace?: DelegationProps['openPlace']; openSource?: DelegationProps['openSource']; onDraft?: DelegationProps['onDraft'];
}) {
  const origin = sceneId ? 'beings://chat' : 'beings://desktop';
  const params = new URLSearchParams();
  if (sceneId) params.set('scene', sceneId);
  if (taskId) params.set('task', taskId);
  if (messageSeq) { params.set('seq', String(messageSeq)); params.set('receipt', '1'); }
  const suffix = (delegationId ? '/' + encodeURIComponent(delegationId) : '') + (params.size ? '?' + params : '');
  type Delivery = { taskId: string; versionId: string; name: string; number: number; adopted: boolean };
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [readError, setReadError] = useState('');
  const [rows, setRows] = useState<WorkDelegation[]>([]);
  const readRevision = useRef(0);
  const [records, setRecords] = useState<{ id: string; title: string; note?: string }[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    setRows([]); setRecords([]); setDeliveries([]); setReadError('');
    const read = async () => {
      const revision = ++readRevision.current;
      try {
        const response = await requestDelegation<WorkDelegation | WorkDelegation[] | { rows: WorkDelegation[]; records: { id: string; title: string; note?: string }[]; deliveries?: Delivery[] }>(
          origin, endpoint, suffix, undefined, controller.signal);
        const values = Array.isArray(response) ? response : 'rows' in response ? response.rows : [response];
        if (controller.signal.aborted || revision !== readRevision.current) return;
        setRows(values);
        setReadError('');
        if (!Array.isArray(response) && 'records' in response) { setRecords(response.records); setDeliveries(response.deliveries || []); }
        if (values.some(row => ['starting', 'running', 'unconfirmed', 'blocked'].includes(row.status) || !!row.schedule && !row.schedule.cancelled) || ++attempts < 3)
          timer = setTimeout(() => void read(), 3500);
      } catch (failure) {
        if (!controller.signal.aborted && revision === readRevision.current && delegationId) setReadError((failure as Error).message);
      }
    };
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void read(), 70);
    };
    void read();
    window.addEventListener('beings:work-changed', refresh);
    return () => { controller.abort(); clearTimeout(timer); window.removeEventListener('beings:work-changed', refresh); };
  }, [origin, suffix, endpoint, delegationId]);
  if (readError) return <p role="status">{readError}</p>;
  if (!rows.length && !records.length && !deliveries.length) return null;
  const runningCount = rows.filter(row => row.attempt?.nativeState === 'running').length;
  return <div className="work-delegations">
    {taskId && rows.length > 1 && runningCount > 0 && <p className="work-receipt-count">{runningCount} 项正在做</p>}
    {!!records.length && openPlace && <div className={messageSeq ? 'work-record-receipts' : 'work-collaboration-receipt'} aria-label={thingsCopy.linkedRecords}>
      {records.map(record => <div className="work-receipt-actions" key={record.id}>
        {(record.note || messageSeq) && <span>{record.note || '已关联'}</span>}
        <button type="button" onClick={() => openPlace({ view: 'work', id: record.id })}>{record.title}</button>
      </div>)}
    </div>}
    {!!deliveries.length && openPlace && <div className="work-record-receipts" aria-label="已交回的成果">
      {deliveries.map(row => <div key={row.versionId} className="work-receipt-line">
        <button type="button" onClick={() => openPlace({ view: 'work', id: row.taskId, deliveryVersion: row.versionId })}>
          {row.name} v{row.number} · {row.adopted ? '当前采用' : '候选'}
        </button>
      </div>)}
    </div>}
    {rows.filter(record => !controlRunId || record.attempt?.runId === controlRunId).map(record => <DelegationReceipt key={record.id} record={record} endpoint={endpoint}
      origin={origin} inline={Boolean(messageSeq)} runControls={Boolean(controlRunId)} focusDecision={focusDecision} openSource={openSource} openPlace={openPlace} onDraft={onDraft}
      onUpdate={next => {
        readRevision.current++;
        setRows(current => current.map(row => row.id === next.id ? next : row));
        window.dispatchEvent(new Event('beings:work-changed'));
        onUpdated?.();
      }} />)}
  </div>;
}
