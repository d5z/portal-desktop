import { useState } from 'react';
import type { WorkItem, WorkPlanFields, WorkPlanVersion } from '../../../shared/work/domain';
import { WorkIcon } from '../../shared/icons/work-icon';
import { ChatMessageMarkdown } from '../../shared/components/markdown';
import type { PlaceTarget } from '../../shared/lib/navigation';
import type { TaskRequirementsDraft, WorkModel } from '../models/work';
import { hasWorkRequirements, workRequirementReading } from '../models/requirements';
import { WorkCriteriaList } from './criteria';
import documentStyles from '../components/item-details.module.scss';
import styles from './task-requirements.module.scss';

export function WorkTaskRequirements({ item, work, input, onPlace, criteriaShown }: {
  item: WorkItem; work: WorkModel; input?: { version?: number }; criteriaShown?: boolean; onPlace: (target: PlaceTarget) => void;
}) {
  const draft = work.taskRequirementsDrafts.get(item.id);
  const history = item.planHistory || [];
  const version = history.at(-1)?.version || 1;
  const hasRequirements = hasWorkRequirements(item);
  if (!hasRequirements && !draft) return null;
  const reading = <RequirementReading plan={item} description={item.description} onPlace={onPlace} />;
  const edit = !draft && <button className={styles.textButton} type="button" onClick={() => work.editTaskRequirements(item)}>
    <WorkIcon name="edit" width="14" height="14" />编辑要求
  </button>;
  if (criteriaShown && !draft && !input) return <section className={styles.section} aria-label="任务要求" data-task-content="requirements">
    <details className={documentStyles.sectionToggle} {...work.disclosure('current-requirements')}>
      <summary data-current-requirements>现行要求 v{version}<WorkIcon name="chevron-right" width="14" height="14" /></summary>
      {reading}
      {edit}
    </details>
  </section>;
  return <section className={styles.section} aria-label="任务要求" data-task-content="requirements">
    <header className={styles.heading}>
      <h3 data-current-requirements tabIndex={-1}>{draft ? (hasRequirements ? '编辑要求' : '添加要求') : '现行要求'}{hasRequirements && <small>v{version}</small>}</h3>
      {edit}
    </header>
    {input && <p className={styles.context}>
      {input.version ? `本次执行输入 v${input.version}` : '本次执行的输入版本未记录'}
      {draft && '。保存会更新现行要求，已提交的执行输入保留。'}
    </p>}
    {draft ? <RequirementEditor item={item} work={work} draft={draft} />
      : reading}
  </section>;
}

export function WorkTaskRequirementHistory({ item, onPlace }: {
  item: WorkItem; onPlace: (target: PlaceTarget) => void;
}) {
  const history = item.planHistory || [];
  return history.length > 1 ? <RequirementHistory key={item.id} item={item} history={history} onPlace={onPlace} /> : null;
}

export function RequirementReading({ plan, description, onPlace }: {
  plan: WorkPlanFields; description: string; onPlace: (target: PlaceTarget) => void;
}) {
  const { goal, requirements, excerpt } = workRequirementReading(plan, description);
  const hasNarrative = goal || requirements || excerpt;
  return <div className={styles.reading}>
    {goal && <section aria-label="预期结果"><h4>预期结果</h4>
      <ChatMessageMarkdown content={goal} className={documentStyles.documentText} onPlace={onPlace} />
    </section>}
    {requirements && <div>{goal && <h4>要求正文</h4>}
      <ChatMessageMarkdown content={requirements} className={documentStyles.documentText} onPlace={onPlace} />
    </div>}
    {excerpt && (goal || requirements ? <details className={styles.excerpt}>
      <summary>已确认方案摘录</summary>
      <ChatMessageMarkdown content={excerpt} className={documentStyles.documentText} onPlace={onPlace} />
    </details> : <section aria-label="已确认方案摘录"><h4>已确认方案摘录</h4>
      <ChatMessageMarkdown content={excerpt} className={documentStyles.documentText} onPlace={onPlace} />
    </section>)}
    {plan.confirmedExcerpt && !excerpt && <p className={styles.context}>已确认方案摘录见{hasNarrative ? '上文' : '任务说明'}</p>}
    {!hasNarrative && !plan.confirmedExcerpt && (plan.goal || plan.specification) && <p className={styles.context}>要求正文见任务说明</p>}
    {!!plan.acceptanceCriteria?.length && <section aria-label="验收条件"><h4>验收条件</h4>
      <WorkCriteriaList label="验收条件" values={plan.acceptanceCriteria} />
    </section>}
  </div>;
}

function RequirementEditor({ item, work, draft }: {
  item: WorkItem; work: WorkModel; draft: TaskRequirementsDraft;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const next = {
    goal: draft.goal.trim(), specification: draft.specification.trim(),
    acceptanceCriteria: draft.acceptanceCriteria.map(criterion => criterion.trim()).filter(Boolean),
  };
  const changes = Object.fromEntries(Object.entries(next).filter(([field, value]) =>
    JSON.stringify(value) !== JSON.stringify(item[field as keyof typeof next] ?? (field === 'acceptanceCriteria' ? [] : ''))));
  function update(fields: Partial<typeof draft>) {
    work.taskRequirementsDrafts.set(item.id, { ...draft, ...fields });
    work.changed();
  }
  function close() {
    work.taskRequirementsDrafts.delete(item.id);
    work.changed();
  }
  async function save() {
    if (saving || !Object.keys(changes).length) return;
    const endpoint = work.endpoint;
    setSaving(true);
    setError('');
    try {
      await work.workRequest('items/' + item.id, 'PATCH', { ...changes, expectedVersion: draft.version });
      if (work.endpoint === endpoint) await work.refresh({ changed: true });
      if (work.endpoint === endpoint) close();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setSaving(false);
    }
  }
  return <form className={styles.editor} aria-label="编辑任务要求" onSubmit={event => { event.preventDefault(); void save(); }}>
    <label>要求正文<textarea aria-label="要求正文" autoFocus rows={4} value={draft.specification} readOnly={saving}
      onChange={event => update({ specification: event.target.value })} /></label>
    <label>预期结果<textarea aria-label="预期结果" rows={2} value={draft.goal} readOnly={saving}
      onChange={event => update({ goal: event.target.value })} /></label>
    {!!draft.acceptanceCriteria.length && <fieldset className={styles.conditionEditor}><legend>验收条件</legend>
      {draft.acceptanceCriteria.map((criterion, index) => <div key={index} className={styles.condition}>
        <textarea aria-label={`验收条件 ${index + 1}`} rows={2} value={criterion} readOnly={saving}
          onChange={event => update({ acceptanceCriteria: draft.acceptanceCriteria.map((value, position) => index === position ? event.target.value : value) })} />
        <button type="button" disabled={saving} aria-label={`移除验收条件 ${index + 1}`}
          onClick={() => update({ acceptanceCriteria: draft.acceptanceCriteria.filter((_, position) => position !== index) })}>
          <WorkIcon name="close" width="14" height="14" />
        </button>
      </div>)}
    </fieldset>}
    <button className={styles.textButton} type="button" disabled={saving || draft.acceptanceCriteria.length >= 20}
      onClick={() => update({ acceptanceCriteria: [...draft.acceptanceCriteria, ''] })}>
      <WorkIcon name="add" width="14" height="14" />添加验收条件
    </button>
    {error && <p role="alert" className={styles.error}>{error}</p>}
    <div className={styles.actions}>
      <button type="button" disabled={saving} onClick={close}>取消</button>
      <button type="submit" disabled={saving || !Object.keys(changes).length}>{saving ? '正在保存…' : '保存要求'}</button>
    </div>
  </form>;
}

function RequirementHistory({ item, history, onPlace }: {
  item: WorkItem; history: readonly WorkPlanVersion[]; onPlace: (target: PlaceTarget) => void;
}) {
  const [selected, setSelected] = useState<number>();
  const current = history.at(-1)!;
  return <section className={styles.history} aria-label="要求版本记录">
    <h4>要求版本记录</h4>
    <ol>
      {history.slice().reverse().map(version => <li key={version.version}>
        {version === current ? <div className={styles.version} data-requirement-version={version.version} tabIndex={-1}>
          <VersionMeta version={version} /><small aria-current="true">现行</small>
        </div> : <button className={styles.version} data-requirement-version={version.version} type="button" aria-expanded={selected === version.version}
            onClick={() => setSelected(selected === version.version ? undefined : version.version)}>
            <VersionMeta version={version} /><WorkIcon name={selected === version.version ? 'chevron-down' : 'chevron-right'} width="12" height="12" />
          </button>}
        {selected === version.version && version !== current && <section className={styles.snapshot} aria-label={`历史版本 v${version.version}`}>
          <h4>{version.title}</h4>
          {version.description && <ChatMessageMarkdown content={version.description} className={documentStyles.documentText} onPlace={onPlace} />}
          <RequirementReading plan={version} description={version.description} onPlace={onPlace} />
          <VersionComparison version={version} current={item} currentVersion={current.version} />
        </section>}
      </li>)}
    </ol>
  </section>;
}

function VersionMeta({ version }: { version: WorkPlanVersion }) {
  const at = new Date(version.at);
  return <><b>v{version.version}</b><span>{version.source === 'being' ? 'Being' : version.source === 'user' ? '用户' : '来源未记录'}</span>
    <time dateTime={at.toISOString()}>{at.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</time></>;
}

function VersionComparison({ version, current, currentVersion }: { version: WorkPlanVersion; current: WorkItem; currentVersion: number }) {
  const fields = [
    { label: '标题', before: version.title, after: current.title },
    { label: '任务说明', before: version.description, after: current.description },
    { label: '预期结果', before: version.goal, after: current.goal },
    { label: '要求正文', before: version.specification, after: current.specification },
    { label: '已确认方案摘录', before: version.confirmedExcerpt?.text, after: current.confirmedExcerpt?.text },
    { label: '验收条件', before: version.acceptanceCriteria || [], after: current.acceptanceCriteria || [] },
  ].filter(({ before, after }) => JSON.stringify(before || '') !== JSON.stringify(after || ''));
  const content = (value?: string | string[]) => Array.isArray(value) && value.length
    ? <ol>{value.map((condition, index) => <li key={index}>{condition}</li>)}</ol>
    : typeof value === 'string' && value || '未填写';
  return <details className={styles.comparison}>
    <summary>与现行版本对照</summary>
    {fields.length ? fields.map(({ label, before, after }) => <section key={label} aria-label={label}>
      <h4>{label}</h4>
      <dl>
        <div><dt>历史 v{version.version}</dt><dd>{content(before)}</dd></div>
        <div><dt>现行 v{currentVersion}</dt><dd>{content(after)}</dd></div>
      </dl>
    </section>) : <p className={styles.context}>显示的内容相同</p>}
  </details>;
}
