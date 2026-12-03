import { useRef, useState } from 'react';
import { latestGoalObservations, type WorkGoal, type WorkGoalObservation } from '../../../shared/work';
import type { WorkModel } from '../models/work';
import { localTaskDates } from '../models/work-task-view';
import { WorkRecordField, WorkRecordOwner } from './work-record-fields';
import styles from './work.module.scss';

export function WorkGoalFacts({ work, goal, linked }: { work: WorkModel; goal: WorkGoal; linked: { id: string; kind: 'projects' | 'items'; name: string }[] }) {
  const [form, setForm] = useState<'observe' | 'metric' | 'achieve' | 'cancel'>();
  const [correcting, setCorrecting] = useState<WorkGoalObservation>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [removals, setRemovals] = useState<string[]>([]);
  const observationId = useRef('');
  const observations = latestGoalObservations(goal);
  const latest = observations[0];
  const metric = goal.metric;
  const current = metric && observations.find(row => row.metric?.name === metric.name && row.metric.unit === metric.unit && row.value !== undefined);
  const save = async (fields: object) => {
    try { await work.saveRecord('goals', goal.id, fields); }
    catch (error) { await work.refresh(); throw error; }
  };
  const saveWithLinks = async (fields: object) => {
    await save(fields);
    const selected = linked.filter(row => removals.includes(row.id));
    const failed: string[] = [];
    for (const row of selected) {
      try { await work.workRequest(`${row.kind}/${row.id}/goals`, 'PATCH', { targetId: goal.id, add: false }); }
      catch { failed.push(row.name); }
    }
    if (selected.length) await work.refresh();
    if (failed.length) throw new Error('目标已保存。以下关联未解除，请在关联工作中重试：' + failed.join('、'));
    setRemovals([]);
  };
  const relationshipChoices = linked.length ? <fieldset>
    <legend>直接关联默认保留</legend>
    {linked.map(row => <label key={row.id}><input type="checkbox" checked={removals.includes(row.id)} onChange={event =>
      setRemovals(previous => event.target.checked ? [...previous, row.id] : previous.filter(id => id !== row.id))} />解除关联 · {row.name}</label>)}
  </fieldset> : undefined;
  const perform = async (fields: object) => {
    if (busy) return;
    setError(''); setBusy(true);
    try {
      if (form === 'cancel') await saveWithLinks(fields);
      else await save(fields);
      setForm(undefined); setCorrecting(undefined); observationId.current = '';
    }
    catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  };
  const observe = (row?: WorkGoalObservation) => {
    setCorrecting(row); setError(''); setForm('observe'); observationId.current = crypto.randomUUID();
  };
  return <div className={styles.recordDetail} aria-label="目标结果与属性">
    <div>
      <section aria-label="结果与进展">
        <h3>结果与进展</h3>
        <WorkRecordField label="目标标题" value={goal.title} showValue={false} save={(value, original) => save({ title: value, expectedFields: { title: original } })} />
        <WorkRecordField label="预期结果" value={goal.outcome} type="area" showValue={false} whileEditing={relationshipChoices} onEdit={() => setRemovals([])}
          save={(value, original) => saveWithLinks({ outcome: value, expectedFields: { outcome: original } })} />
        <WorkRecordField label="判定条件" value={goal.acceptanceCriteria.join('\n')} type="area" showValue={false} save={(value, original) => save({
          acceptanceCriteria: value.split('\n'), expectedFields: { acceptanceCriteria: original ? original.split('\n') : [] },
        })} />
        {metric && <p>{metric.name} · 目标 {metric.target} {metric.unit}{current && ` · 当前 ${current.value} ${metric.unit}`}</p>}
        {metric && current?.value !== undefined && current.value >= metric.target && goal.status === 'active' && <p>已达到目标值，可核对是否达成。</p>}
        {latest ? <p>最近观察 · <time dateTime={latest.date}>{latest.date}</time> · {latest.note || [latest.value, latest.metric?.unit].join(' ')}</p>
          : <p>尚无进展记录</p>}
        <div className={styles.propertyActions}>
          <button type="button" onClick={() => observe()}>记录进展</button>
          <button type="button" onClick={() => { setForm('metric'); setError(''); }}>{metric ? '编辑衡量方式' : '添加衡量方式'}</button>
        </div>
        {!!goal.observations?.length && <details><summary>观察历史</summary>
          <ul>{[...goal.observations].sort((a, b) => b.date.localeCompare(a.date) || b.at - a.at).map(row => <li key={row.id}>
            <time dateTime={row.date}>{row.date}</time>{row.value !== undefined && ` · ${row.value} ${row.metric?.unit || ''}`}
            {row.note && ` · ${row.note}`} · {row.source}
            {observations.includes(row) ? <button type="button" onClick={() => observe(row)}>更正 {row.date}</button> : '（已更正）'}
          </li>)}</ul>
        </details>}
      </section>
      {form === 'observe' && <form key={correcting?.id || 'new-observation'} aria-label="记录进展" onSubmit={event => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const value = fields.get('value');
        void perform({ action: 'observe', observationId: observationId.current, date: fields.get('date'),
          ...(value && { value: Number(value) }), note: fields.get('note'), source: fields.get('source') || '本人观察', corrects: correcting?.id });
      }}>
        <label>观察日期<input name="date" type="date" defaultValue={correcting?.date || localTaskDates().today} required readOnly={!!correcting} /></label>
        {(correcting ? correcting.metric : metric) && <label>实际值<input name="value" type="number" step="any" defaultValue={correcting?.value} /></label>}
        <label>观察说明<textarea name="note" defaultValue={correcting?.note} /></label>
        <label>观察来源<input name="source" defaultValue={correcting?.source} placeholder="本人观察或原件链接" /></label>
        <div className={styles.propertyActions}><button disabled={busy} type="submit">保存进展</button>
          <button type="button" onClick={() => setForm(undefined)}>取消</button></div>
      </form>}
      {form === 'metric' && <form aria-label="衡量方式" onSubmit={event => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        void perform({ metric: { name: values.get('name'), unit: values.get('unit'), target: Number(values.get('target')) }, expectedFields: { metric: metric ?? null } });
      }}>
        <label>衡量方式<input name="name" defaultValue={metric?.name} required /></label>
        <label>目标值<input name="target" type="number" step="any" defaultValue={metric?.target} required /></label>
        <label>单位<input name="unit" defaultValue={metric?.unit} required /></label>
        <div className={styles.propertyActions}><button type="submit" disabled={busy}>保存衡量方式</button>
          {metric && <button type="button" disabled={busy} onClick={() => void perform({ metric: null, expectedFields: { metric } })}>清除衡量方式</button>}
          <button type="button" onClick={() => setForm(undefined)}>取消</button></div>
      </form>}
      {error && <p className={styles.itemError} role="alert">{error}</p>}
    </div>
    <aside className={styles.recordProperties} aria-label="Goal Properties">
      <h3>Properties</h3>
      <WorkRecordOwner value={goal.assignee} save={value => save({ assignee: value, expectedFields: { assignee: goal.assignee ?? null } })} />
      <WorkRecordField label="期限" type="date" value={goal.dueDate} save={(value, original) => save({ dueDate: value, expectedFields: { dueDate: original } })} />
      {goal.status === 'active' ? <>
        <button type="button" onClick={() => setForm('achieve')}>标记达成</button>
        <button type="button" onClick={() => { setRemovals([]); setForm('cancel'); }}>取消目标</button>
      </> : <button type="button" disabled={busy} onClick={() => void perform({ action: 'reopen', expectedStatus: goal.status })}>重开目标</button>}
      {goal.status === 'done' && !goal.recordHistory?.some(row => row.field === 'basis') && <p>达成依据 · 历史未记录</p>}
      <button type="button" disabled={busy} onClick={() => void perform({ action: goal.archived ? 'restore' : 'archive' })}>{goal.archived ? '恢复目标' : '归档目标'}</button>
      {(form === 'achieve' || form === 'cancel') && <form onSubmit={event => {
        event.preventDefault();
        void perform({ action: form, basis: new FormData(event.currentTarget).get('basis'), expectedStatus: goal.status });
      }}>
        {form === 'achieve' && <label>达成依据<textarea name="basis" required /></label>}
        {form === 'cancel' ? relationshipChoices : !!linked.length && <p>保留关联 · {linked.map(row => row.name).join('、')}</p>}
        <button type="submit" disabled={busy}>{form === 'achieve' ? '确认达成' : '确认取消目标'}</button>
        <button type="button" onClick={() => setForm(undefined)}>返回</button>
      </form>}
      {!!goal.recordHistory?.length && <details><summary>目标动态</summary>
        <ul>{[...goal.recordHistory].reverse().map((row, index) => <li key={index}>
          {row.field === 'basis' ? '达成依据' : row.field} · {typeof row.after === 'object' ? JSON.stringify(row.after) : String(row.after ?? '')}
        </li>)}</ul>
      </details>}
    </aside>
  </div>;
}
