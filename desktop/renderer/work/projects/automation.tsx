import { useState, type FormEvent } from 'react';
import { workDependencyIds, type WorkGoal, type WorkItem, type WorkRule } from '../../../shared/work/domain';
import type { WorkProject } from '../../../shared/work/types';
import type { WorkAutomationDraft, WorkModel } from '../models/work';
import { Dialog } from '../../shared/components/dialog';
import { WorkIcon } from '../../shared/icons/work-icon';
import { workDraftLink } from '../../shared/lib/navigation';
import { WorkPlan } from '../../shared/components/work-plan';
import styles from '../work.module.scss';

export const workRuleStatus: Record<WorkRule['status'], string> = { paused: '待启用', armed: '等待触发', starting: '正在启动', started: '已派发', failed: '启动失败' };

export function WorkOrchestration({ work, target, initialProjectId, close, notify, reportError, prepare }: {
  prepare: (message: string, project?: WorkProject) => Promise<void>;
  work: WorkModel; target?: WorkItem | WorkGoal; initialProjectId: string; close: () => void;
  notify: (message: string) => void; reportError: (error: unknown) => void;
}) {
  const item = target && 'stage' in target ? target : undefined;
  const projects = target ? work.projects.filter(project => item ? project.id === item.projectId : project.goalId === target.id) : work.projects;
  const [projectId, setProjectId] = useState(initialProjectId);
  const [saving, setSaving] = useState(false);
  const project = projects.find(row => row.id === projectId) || projects[0];
  return <Dialog open busy={saving} onClose={close} className={`${styles.itemDialog} ${styles.orchestrationDialog}`} aria-labelledby="work-orchestration-title">
    <div className={`dialog-form ${styles.itemEditor}`}>
      <header className="dialog-heading"><h2 id="work-orchestration-title">{target ? '编辑执行计划' : '项目执行设置'}</h2></header>
      <div className={`dialog-body ${styles.itemEditorBody}`}>
        {target && <strong className={styles.canvasTarget}>{target.title}</strong>}
        {project && <label>项目<select aria-label="项目" value={project.id} disabled={saving} onChange={event => setProjectId(event.target.value)}>
            {projects.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select></label>}
        {target ? <WorkPlan key={project?.id || item?.id} manual available={work.executorChoices.filter(agent => agent.available && agent.canExecute !== false).map(agent => agent.id)}
            plan={{ kind: item ? 'task' : 'goal', title: target.title,
              summary: 'outcome' in target ? target.outcome : '', criteria: target.acceptanceCriteria, questions: [],
              steps: item ? [{ title: item.title, instruction: item.specification || item.description, executor: item.executor, after: [] }] : [] }}
            scope={() => workDraftLink(target.title, target.id, { kind: 'plan' })}
            prepare={message => prepare(message, project).then(close)} />
          : project ? <WorkProjectAutomation key={project.id} project={project} work={work} saving={saving} setSaving={setSaving}
          notify={notify} reportError={reportError} />
          : <p className={styles.hint}>创建项目后，就可以设置默认执行方式。</p>}
      </div>
      <footer className={`dialog-footer ${styles.orchestrationFooter}`}>
        <button type="button" className={styles.secondaryButton} disabled={saving} onClick={close}>{project || item ? '关闭' : '返回事项'}</button>
        {project && !target && <button type="submit" form="work-orchestration-form" className={styles.primaryButton} disabled={saving}>{saving ? '保存中…' : '保存设置'}</button>}
      </footer>
    </div>
  </Dialog>;
}

function WorkProjectAutomation({ project, work, saving, setSaving, notify, reportError }: {
  project: WorkProject; work: WorkModel; saving: boolean; setSaving: (value: boolean) => void;
  notify: (message: string) => void; reportError: (error: unknown) => void;
}) {
  const [executor, setExecutor] = useState(project.rules?.executor || '');
  const [workerInstruction, setWorkerInstruction] = useState(project.rules?.instruction || '');
  const [reviewer, setReviewer] = useState(project.rules?.handoff?.executor || '');
  const [instruction, setInstruction] = useState(project.rules?.handoff?.instruction || '');
  const [callback, setCallback] = useState(!!project.rules?.portalCallback);
  const choices = work.executorChoices;
  const executorAvailable = !executor || choices.some(agent => agent.id === executor);
  const reviewerAvailable = !reviewer || reviewer === 'being' || choices.some(agent => agent.id === reviewer);
  const callbackAvailable = !!work.snapshot?.portalWorkflowCallbacks;
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    if (!executorAvailable || !reviewerAvailable) return reportError('请选择当前可用的执行器。');
    if (callback && !callbackAvailable) return reportError('当前 Portal 版本暂不支持编排回执。');
    setSaving(true);
    try {
      const rules = { executor, instruction: workerInstruction.trim(),
        handoff: reviewer ? { executor: reviewer, instruction: instruction.trim() || '按任务的必选标准核验实际交付。' } : null,
        portalCallback: reviewer === 'being' || callback };
      await work.workRequest(`projects/${project.id}`, 'PATCH', rules, 'subagent');
      await work.refresh({ changed: true });
      notify('已保存项目执行设置');
    } catch (error) { reportError(error); }
    finally { setSaving(false); }
  };
  return <form id="work-orchestration-form" aria-label="项目执行设置" className={styles.orchestrationForm} onSubmit={save}>
    <div className={styles.orchestrationFlow} role="group" aria-label="执行顺序">
      <span>{executor ? choices.find(agent => agent.id === executor)?.name || '执行器不可用' : '由 Being 选择执行器'}</span>
      <WorkIcon name="chevron-right" width="14" height="14" />
      <span>{!reviewer ? '人工验收' : reviewer === 'being' ? 'Being 自动验收' : (choices.find(agent => agent.id === reviewer)?.name || '执行器') + ' 复核'}</span>
      <WorkIcon name="chevron-right" width="14" height="14" />
      <span>{callback ? '回到来源对话' : '在事项查看结果'}</span>
    </div>
    <div className={styles.orchestrationSelectors}>
      <div>
        <label>默认执行器<select name="executor" aria-label="默认执行器" value={executorAvailable ? executor : '__unavailable'} disabled={saving} onChange={event => setExecutor(event.target.value)}>
          {!executorAvailable && <option value="__unavailable" disabled hidden>当前执行器不可用</option>}
          <option value="">由 Being 按任务选择</option>
          {choices.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
        </select></label>
        <label>执行指令<textarea rows={2} maxLength={1000} disabled={saving} value={workerInstruction} placeholder="每次执行项目任务时需要遵循的要求" onChange={event => setWorkerInstruction(event.target.value)} /></label>
      </div>
      <div>
        <label>默认审核执行器<select name="reviewer" aria-label="默认审核执行器" value={reviewerAvailable ? reviewer : '__unavailable'} disabled={saving} onChange={event => {
          setReviewer(event.target.value);
          if (event.target.value === 'being') setCallback(true);
          if (!event.target.value) setCallback(false);
        }}>
          {!reviewerAvailable && <option value="__unavailable" disabled hidden>当前审核执行器不可用</option>}
          <option value="">人工审核</option>
          <option value="being" disabled={!callbackAvailable}>Being 自动验收</option>
          {choices.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
        </select></label>
        {reviewer && <label>审核指令<textarea value={instruction} required={reviewer !== 'being'} maxLength={1000} rows={2} disabled={saving}
          placeholder="按验收标准检查交付，列出问题和审核结论" onChange={event => setInstruction(event.target.value)} /></label>}
      </div>
    </div>
    <div className={styles.orchestrationCallback}>
      <label className={styles.orchestrationToggle}><input name="return" type="checkbox" aria-describedby="work-orchestration-callback" checked={callback} disabled={saving || reviewer === 'being' || !reviewer || (!callbackAvailable && !callback)}
        onChange={event => setCallback(event.target.checked)} />编排结束后发送 Portal 回执</label>
      <p id="work-orchestration-callback" className={styles.hint}>{!callbackAvailable ? '当前 Portal 版本暂不支持编排回执。' : reviewer === 'being' ? '执行器交付后，Portal 会通知 Being 核验本次结果。' : '启用后，新启动的任务会在审核结束后合并回执到来源对话。结案由你确认。'}</p>
    </div>
  </form>;
}

export function WorkAutomation({ item, work, sceneId, kind }: {
  item: WorkItem; work: WorkModel; sceneId: string; kind: 'handoff' | 'wakeup';
}) {
  const rule = item[kind];
  const inheritedReview = kind === 'handoff' && !item.projectHandoffDisabled
    ? work.projects.find(project => project.id === item.projectId)?.rules?.handoff : undefined;
  const draftKey = item.id + ':' + kind;
  const edits = work.automationDrafts.get(draftKey);
  const savedDependencies = workDependencyIds(item);
  const dependsOn = edits?.dependsOn ?? savedDependencies;
  const savedTrigger = item.wakeup?.kind;
  const trigger = edits?.trigger ?? (savedTrigger === 'task_done' ? 'dependencies' : savedTrigger)
    ?? (dependsOn.length ? 'dependencies' : 'children_done');
  const date = item.wakeup?.kind === 'at' ? new Date(item.wakeup.at) : undefined;
  const executor = edits?.executor ?? rule?.executor ?? (kind === 'handoff' ? inheritedReview?.executor || '' : item.executor);
  const instruction = edits?.instruction ?? rule?.instruction ?? inheritedReview?.instruction ?? '';
  const requireHumanAcceptance = edits?.requireHumanAcceptance ?? item.handoff?.requireHumanAcceptance;
  const at = edits?.at ?? (date ? new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : '');
  const update = (changes: WorkAutomationDraft) => {
    work.automationDrafts.set(draftKey, { ...edits, ...changes });
    work.changed();
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const choices = work.executorChoices;
  const executorAvailable = !executor || (kind === 'handoff' && executor === 'being') || choices.some(agent => agent.id === executor);
  const workflowActive = kind === 'handoff' && item.workflow && !item.workflow.callback;

  const save = async (action: 'enable' | 'pause' | 'remove' | 'dependencies') => {
    setError('');
    setBusy(true);
    const fields = { executor, instruction: instruction.trim() || '按任务的必选标准核验实际交付。' };
    const value = kind === 'handoff' ? { ...fields, ...(executor !== 'being' && requireHumanAcceptance && { requireHumanAcceptance }) } : {
      ...fields, kind: trigger, ...(action === 'pause' && { enabled: false }),
      ...(trigger === 'at' ? { at: Date.parse(at) } : {}),
    };
    try {
      await work.workRequest(`items/${item.id}/automation`, 'POST', {
        scene_id: sceneId,
        ...(kind === 'wakeup' && action !== 'remove' && (dependenciesChanged || savedTrigger === 'task_done') && { dependsOn }),
        ...(action !== 'dependencies' ? { [kind]: action === 'remove' ? null : value }
          : !dependsOn.length && item.wakeup?.kind === 'dependencies' ? { wakeup: null } : {}),
      });
      await work.refresh({ changed: true });
      if (edits && work.automationDrafts.get(draftKey) === edits) {
        const remaining = action === 'dependencies' ? { ...edits } : {};
        delete remaining.dependsOn;
        if (Object.keys(remaining).length) work.automationDrafts.set(draftKey, remaining);
        else work.automationDrafts.delete(draftKey);
        work.changed();
      }
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (kind === 'handoff') { void save(executor ? 'enable' : 'remove'); return; }
    const button = (event.nativeEvent as SubmitEvent).submitter;
    void save(button instanceof HTMLButtonElement && button.value === 'enable' ? 'enable' : 'pause');
  };
  const title = kind === 'handoff' ? '交付后审核' : '自动启动';
  const candidates = work.snapshot?.items?.filter(row => row.id !== item.id && row.projectId === item.projectId) || [];
  const dependenciesChanged = dependsOn.length !== savedDependencies.length || dependsOn.some(id => !savedDependencies.includes(id));
  const locked = busy || !sceneId || !!workflowActive || rule?.status === 'starting';
  const cannotSave = locked || (kind === 'wakeup' && (!executor || (trigger === 'dependencies' && !dependsOn.length))) || !executorAvailable;
  return <details className={styles.automationRule} {...work.disclosure('automation:' + kind)}>
    <summary><strong>{title}</strong><span>{rule ? workRuleStatus[rule.status] : inheritedReview ? '使用项目默认' : '未启用'}</span>
      <WorkIcon name="chevron-right" width="14" height="14" />
    </summary>
    {rule?.error && <p role="status" className={styles.itemError}>{rule.error}</p>}
    {rule?.runId && <button type="button" onClick={() => work.select(rule.runId!)}>打开本次运行</button>}
    <form onSubmit={submit} aria-label={title} data-work-rule={kind}>
      <p>{kind === 'handoff' ? '任务进入待审核时，会按此设置安排核验。' : '待办或阻塞的任务在满足条件时自动启动一次。'}</p>
      {kind === 'wakeup' && (candidates.length > 0 || dependsOn.length > 0) && <details className={styles.prerequisites}>
        <summary>前置任务<small>{dependsOn.length ? '已选 ' + dependsOn.length + ' 项' : '无'}</small></summary>
        <p>首次执行前须全部验收。{savedTrigger === 'task_done' ? '移除旧版规则会同时解除该前置任务。' : '移除自动启动规则后仍然有效。'}</p>
        <div role="group" aria-label="前置任务">
          {[...candidates, ...dependsOn.filter(id => !candidates.some(row => row.id === id)).map(id => ({ id, title: '已移除的任务' }))].map(row =>
            <label key={row.id}><input type="checkbox" disabled={locked} checked={dependsOn.includes(row.id)}
              onChange={event => update({ dependsOn: event.target.checked ? [...dependsOn, row.id] : dependsOn.filter(id => id !== row.id) })} />{row.title}</label>)}
        </div>
        <button type="button" disabled={locked || !dependenciesChanged} onClick={() => void save('dependencies')}>{dependenciesChanged ? '保存前置任务' : '前置任务已保存'}</button>
      </details>}
      {kind === 'wakeup' && <label>触发条件
        <select aria-label="触发条件" value={trigger} onChange={event => update({ trigger: event.target.value as WorkAutomationDraft['trigger'] })}>
          <option value="children_done">全部子任务完成</option>
          <option value="dependencies">前置任务全部验收</option>
          <option value="at">到达指定时间</option>
        </select>
      </label>}
      {kind === 'wakeup' && trigger === 'at' && <label>启动时间
        <input required type="datetime-local" value={at} onChange={event => update({ at: event.target.value })} />
      </label>}
      <label>执行器
        <select aria-label={title + '执行器'} value={executorAvailable ? executor : '__unavailable'} onChange={event => update({ executor: event.target.value })}>
          {!executorAvailable && <option value="__unavailable" disabled hidden>当前执行器不可用</option>}
          <option value="">{kind === 'handoff' ? '关闭自动审核' : '选择执行器'}</option>
          {kind === 'handoff' && <option value="being" disabled={!work.snapshot?.portalWorkflowCallbacks}>Being 核验交付</option>}
          {choices.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
        </select>
      </label>
      {kind === 'handoff' && executor && executor !== 'being' && <label>
        <input type="checkbox" checked={!!requireHumanAcceptance} onChange={event => update({ requireHumanAcceptance: event.target.checked })} />
        复核后由我验收
      </label>}
      <label>本轮指令<textarea required={kind === 'wakeup' || (!!executor && executor !== 'being')} maxLength={1000} rows={3} value={instruction} onChange={event => update({ instruction: event.target.value })} /></label>
      {error && <p role="alert" className={styles.itemError}>{error}</p>}
      <div className={styles.itemActions}>
        {kind === 'wakeup' && <button type="submit" value="pause" disabled={cannotSave}>保存为待启用</button>}
        <button type="submit" value="enable" className={styles.primaryButton} disabled={cannotSave}>{kind === 'handoff' ? '保存审核设置' : '启用一次'}</button>
        {(rule || inheritedReview) &&
          <button type="button" disabled={locked} onClick={() => void save('remove')}>{rule ? '移除规则' : '跳过项目默认审核'}</button>}
      </div>
    </form>
  </details>;
}
