import { useId, useRef, useState, type ReactNode } from 'react';
import { latestGoalObservations, type WorkGoal, type WorkGoalObservation, type WorkGoalMetric, type WorkResponsibility } from '../../../shared/work';
import type { WorkModel } from '../models/work';
import { localTaskDates } from '../models/work-task-view';
import { Icon } from '../../shared/icons/icon';
import { Dialog } from '../../shared/components/dialog';
import { IconButton } from '../../shared/components/icon-button';
import { WorkStageMark } from './work-stage-mark';
import { WorkRecordField, WorkRecordOwner } from './work-record-fields';
import { focusWorkPicker, workCompactTaskDate, workPickerKeys, workPropertyText } from './work-task-properties';
import styles from './work.module.scss';

const goalActions = {
  observe: { title: '记录进展', submit: '保存进展' },
  metric: { title: '衡量方式', submit: '保存衡量方式' },
  achieve: { title: '标记达成', submit: '确认达成' },
  cancel: { title: '取消目标', submit: '确认取消目标' },
};
const historyLabels: Record<string, string> = {
  title: '标题', outcome: '预期结果', acceptanceCriteria: '验收条件', assignee: '负责人',
  dueDate: '期限', metric: '衡量方式', status: '状态', archived: '归档', basis: '达成依据',
};
const goalStatusLabels = { active: '进行中', done: '已达成', cancelled: '已取消' };

export function WorkGoalFacts({ work, goal, remainingTasks, linkedCount, draft, plan, discuss, children }: {
  work: WorkModel;
  goal: WorkGoal;
  remainingTasks: number;
  linkedCount: number;
  draft: () => void;
  plan: () => void;
  discuss: () => void;
  children: ReactNode;
}) {
  const stateActions = useId();
  const [form, setForm] = useState<'edit' | 'observe' | 'metric' | 'achieve' | 'cancel'>();
  const [correcting, setCorrecting] = useState<WorkGoalObservation>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const observationId = useRef('');
  const editVersion = useRef(goal.version);
  const observations = latestGoalObservations(goal);
  const latest = observations[0];
  const metric = goal.metric;
  const hasProgress = Boolean(metric || goal.observations?.length);
  const current = metric && observations.find(row => row.metric?.name === metric.name && row.metric.unit === metric.unit && row.value !== undefined);
  const save = async (fields: object) => {
    try { await work.saveRecord('goals', goal.id, fields); }
    catch (error) { await work.refresh(); throw error; }
  };
  const perform = async (fields: object) => {
    if (busy) return;
    setError(''); setBusy(true);
    try {
      await save(fields);
      setForm(undefined); setCorrecting(undefined); observationId.current = '';
    }
    catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  };
  const observe = (row?: WorkGoalObservation) => {
    setCorrecting(row); setError(''); setForm('observe'); observationId.current = crypto.randomUUID();
  };
  const status = goal.archived ? '已归档' : goalStatusLabels[goal.status];
  const action = form && form !== 'edit' ? goalActions[form] : undefined;
  const owner = <WorkRecordOwner compact value={goal.assignee} save={value => save({ assignee: value, expectedFields: { assignee: goal.assignee ?? null } })} />;
  const deadline = <WorkRecordField label="期限" type="date" value={goal.dueDate}
    trigger={goal.dueDate ? <><Icon name="lucide-calendar-clock" width="14" height="14" /><time dateTime={goal.dueDate}>{goal.dueDate}</time></> : undefined}
    save={(value, original) => save({ dueDate: value, expectedFields: { dueDate: original } })} />;
  const startForm = (next: NonNullable<typeof form>) => {
    setError('');
    if (next === 'edit') editVersion.current = goal.version;
    setForm(next);
  };
  return <>
    <header className={styles.goalTitle}>
      <h2>{goal.title}</h2>
      <div className={styles.goalTools}>
        <IconButton className={styles.goalIconAction} label="和 Being 一起规划" onClick={draft}>
          <Icon name="lucide-message-circle" width="16" height="16" strokeWidth="1.55" />
        </IconButton>
        <IconButton className={styles.goalIconAction} label="更多目标操作" popoverTarget={stateActions} aria-haspopup="dialog">
          <Icon name="lucide-ellipsis" width="16" height="16" />
        </IconButton>
        <div id={stateActions} popover="auto" role="dialog" aria-label="更多目标操作" className={`${styles.taskPropertyPopover} ${styles.taskActionMenu} ${styles.goalMenu}`}
          onToggle={focusWorkPicker} onKeyDown={workPickerKeys} onClick={event => {
            if ((event.target as Element).closest('button:enabled[data-goal-action]')) event.currentTarget.hidePopover();
          }}>
          <button type="button" data-goal-action onClick={() => startForm('edit')}>编辑目标</button>
          {!goal.assignee && owner}
          {!goal.dueDate && deadline}
          <button type="button" data-goal-action onClick={() => startForm('metric')}>{metric ? '编辑衡量方式' : '添加衡量方式'}</button>
          <div className={styles.goalMenuGroup}>
            {goal.status === 'active' ? <>
              <button type="button" data-goal-action onClick={() => startForm('achieve')}>标记达成</button>
              <button type="button" data-goal-action onClick={() => startForm('cancel')}>取消目标</button>
            </> : <button type="button" data-goal-action disabled={busy} onClick={() => void perform({ action: 'reopen', expectedStatus: goal.status })}>重开目标</button>}
            <button type="button" data-goal-action disabled={busy} onClick={() => void perform({ action: goal.archived ? 'restore' : 'archive' })}>{goal.archived ? '恢复目标' : '归档目标'}</button>
          </div>
          <div className={styles.goalMenuGroup}>
            <button type="button" data-goal-action onClick={plan}>让 Being 编排</button>
            <button type="button" data-goal-action onClick={discuss}>与 Being 一起看</button>
          </div>
        </div>
      </div>
    </header>
    <div className={styles.goalMeta} aria-label="目标属性">
      <span><WorkStageMark stage={goal.archived || goal.status === 'cancelled' ? 'cancelled' : goal.status === 'done' ? 'done' : 'in_progress'} />{status}</span>
      {remainingTasks > 0 && <span>仍有 {remainingTasks} 项未完成任务</span>}
      {goal.assignee && owner}
      {goal.dueDate && deadline}
    </div>
    {children}
    <section aria-label="结果与进展" className={hasProgress ? styles.goalProgress : styles.goalProgressStart}>
      <header className={styles.goalSectionHeader}>
        {hasProgress && <h3>进展</h3>}
        <button type="button" className={styles.goalTextAction} title="记录进展" aria-label="记录进展" aria-description={!hasProgress ? '尚无进展记录' : undefined} onClick={() => observe()}>
          <Icon name="lucide-plus" width="14" height="14" />{hasProgress ? '记录' : '记录进展'}
        </button>
      </header>
      {metric && <dl className={styles.goalMeasure}>
        <dt>{metric.name}</dt>
        <dd>{current && <span><strong>{current.value}</strong> {metric.unit} <small>当前</small></span>}
          <span><strong>{metric.target}</strong> {metric.unit} <small>目标</small></span></dd>
      </dl>}
      {metric && current?.value !== undefined && current.value >= metric.target && goal.status === 'active' && <p>已达到目标值，可核对是否达成。</p>}
      {latest && <p className={styles.goalObservationLatest}><time dateTime={latest.date}>{workCompactTaskDate(latest.date)}</time>
        <span>{latest.note || [latest.value, latest.metric?.unit].join(' ')}</span></p>}
      {!!goal.observations?.length && <details className={styles.goalHistory}>
        <summary className={styles.detailDisclosure}>
          <Icon name="lucide-history" width="14" height="14" /><span>观察历史</span><Icon name="lucide-chevron-right" width="14" height="14" />
        </summary>
        <ul className={styles.goalHistoryRows}>{[...goal.observations].sort((a, b) => b.date.localeCompare(a.date) || b.at - a.at).map(row => <li key={row.id}>
          <div><time dateTime={row.date}>{workCompactTaskDate(row.date)}</time><small>{row.source}</small>
            {!observations.includes(row) && <small>已更正</small>}
          </div>
          <p>{row.value !== undefined && <strong>{row.value} {row.metric?.unit}{row.note && ' · '}</strong>}{row.note}</p>
          {observations.includes(row) && <IconButton className={styles.goalIconAction} label={`更正 ${row.date}`} onClick={() => observe(row)}>
            <Icon name="lucide-pencil" width="14" height="14" />
          </IconButton>}
        </li>)}</ul>
      </details>}
    </section>
    {action && <Dialog open busy={busy} onClose={() => setForm(undefined)} aria-label={action.title} className={styles.itemDialog}>
      <form className={`dialog-form ${styles.itemEditor}`} onKeyDown={event => {
        if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
      }} onSubmit={event => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        if (form === 'observe') {
          const value = values.get('value');
          void perform({ action: 'observe', observationId: observationId.current, date: values.get('date'),
            ...(value && { value: Number(value) }), note: values.get('note'), source: values.get('source') || '本人观察', corrects: correcting?.id });
        } else if (form === 'metric') {
          void perform({ metric: { name: values.get('name'), unit: values.get('unit'), target: Number(values.get('target')) }, expectedFields: { metric: metric ?? null } });
        } else {
          void perform({ action: form, basis: values.get('basis'), expectedStatus: goal.status });
        }
      }}>
        <header className="dialog-heading"><h2>{form === 'observe' && correcting ? '更正观察' : action.title}</h2></header>
        <div className={`dialog-body ${styles.itemEditorBody}`}>
          {form === 'observe' && <>
            <div className={styles.goalFieldPair}>
              <label>观察日期<input autoFocus={!correcting} name="date" type="date" defaultValue={correcting?.date || localTaskDates().today} required readOnly={!!correcting} /></label>
              {(correcting ? correcting.metric : metric) && <label>实际值<input autoFocus={!!correcting} name="value" type="number" step="any" defaultValue={correcting?.value} /></label>}
            </div>
            <label>观察说明<textarea autoFocus={!!correcting && !correcting.metric} name="note" rows={3} defaultValue={correcting?.note} /></label>
            <label>观察来源<input name="source" defaultValue={correcting?.source} placeholder="本人观察或原件链接" /></label>
          </>}
          {form === 'metric' && <>
            <label>衡量方式<input autoFocus name="name" defaultValue={metric?.name} required /></label>
            <div className={styles.goalFieldPair}>
              <label>目标值<input name="target" type="number" step="any" defaultValue={metric?.target} required /></label>
              <label>单位<input name="unit" defaultValue={metric?.unit} required /></label>
            </div>
          </>}
          {form === 'achieve' && <>
            <label>达成依据<textarea autoFocus name="basis" rows={3} required /></label>
            {linkedCount > 0 && <p className={styles.hint}>会保留现有的 {linkedCount} 项关联。</p>}
          </>}
          {form === 'cancel' && <p>
            目标将移到已取消列表。{linkedCount > 0 && `现有的 ${linkedCount} 项关联会保留。`}
          </p>}
          {error && <p className={styles.itemError} role="alert">{error}</p>}
        </div>
        <footer className="dialog-footer"><div className={styles.itemActions}>
          {form === 'metric' && metric && <button type="button" disabled={busy} onClick={() => void perform({ metric: null, expectedFields: { metric } })}>清除衡量方式</button>}
          <button type="button" disabled={busy} autoFocus={form === 'cancel'} onClick={() => setForm(undefined)}>{form === 'cancel' ? '返回' : '取消'}</button>
          <button type="submit" disabled={busy} className={form === 'cancel' ? styles.secondaryButton : styles.primaryButton}>{action.submit}</button>
        </div></footer>
      </form>
    </Dialog>}
    {goal.status === 'done' && !goal.recordHistory?.some(row => row.field === 'basis') && <p className={styles.hint}>未记录达成依据</p>}
    {!!goal.recordHistory?.length && <details className={styles.goalHistory}>
      <summary className={styles.detailDisclosure}>
        <Icon name="lucide-history" width="14" height="14" /><span>目标动态</span><Icon name="lucide-chevron-right" width="14" height="14" />
      </summary>
      <ul className={styles.goalHistoryRows}>{[...goal.recordHistory].reverse().map((row, index) => {
        const timestamp = new Date(row.at);
        const recordedMetric = row.field === 'metric' ? row.after as WorkGoalMetric | null : null;
        const value = row.after == null ? '已清除' : recordedMetric ? `${recordedMetric.name} · 目标 ${recordedMetric.target} ${recordedMetric.unit}`
          : row.field === 'assignee' ? workPropertyText('assignee', row.after as WorkResponsibility)
          : row.field === 'status' ? goalStatusLabels[row.after as WorkGoal['status']]
          : row.field === 'archived' ? row.after ? '已归档' : '已恢复'
          : Array.isArray(row.after) ? row.after.join(' · ') : String(row.after);
        return <li key={index}>
          <div><strong>{historyLabels[row.field] || row.field}</strong>
            <small>{row.actor === 'being' ? 'Being' : '本人'}</small>
            <time dateTime={timestamp.toISOString()}>{timestamp.toLocaleDateString()}</time>
          </div>
          <p>{value}</p>
        </li>;
      })}</ul>
    </details>}
    {!form && error && <p className={styles.itemError} role="alert">{error}</p>}
    {form === 'edit' && <Dialog open busy={busy} onClose={() => setForm(undefined)} aria-label="编辑目标" className={styles.itemDialog}>
      <form className={`dialog-form ${styles.itemEditor}`} onKeyDown={event => {
        if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
      }} onSubmit={event => {
        event.preventDefault();
        if (busy) return;
        const fields = new FormData(event.currentTarget);
        const title = String(fields.get('title')).trim();
        if (!title) return;
        setBusy(true); setError('');
        void work.saveGoal(goal.id, {
          title, outcome: String(fields.get('outcome')), acceptanceCriteria: String(fields.get('criteria')).split('\n'), status: goal.status,
        }, editVersion.current).then(() => setForm(undefined))
          .catch(error => setError(error.message)).finally(() => setBusy(false));
      }}>
        <header className="dialog-heading"><h2>编辑目标</h2></header>
        <div className={`dialog-body ${styles.itemEditorBody}`}>
          <label>标题<input name="title" autoFocus required maxLength={200} defaultValue={goal.title} /></label>
          <label>预期结果<textarea name="outcome" rows={3} defaultValue={goal.outcome} /></label>
          <label>验收条件<textarea name="criteria" rows={3} placeholder="每行一项" defaultValue={goal.acceptanceCriteria.join('\n')} /></label>
          {error && <p role="alert" className={styles.itemError}>{error}</p>}
        </div>
        <footer className="dialog-footer"><div className={styles.itemActions}>
          <button type="button" disabled={busy} onClick={() => setForm(undefined)}>取消</button>
          <button type="submit" disabled={busy} className={styles.primaryButton}>保存修改</button>
        </div></footer>
      </form>
    </Dialog>}
  </>;
}
