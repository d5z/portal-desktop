import { SegmentedTabs } from '../../shared/components/segmented-tabs';
import { useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { WorkGoal, WorkItem, WorkRule, WorkWakeupTrigger } from '../../../shared/work/domain';
import type { WorkProject } from '../../../shared/work/types';
import type { WorkModel } from '../models/work';
import { Dialog } from '../../shared/components/dialog';
import { IconButton } from '../../shared/components/icon-button';
import { WorkIcon } from '../../shared/icons/work-icon';
import { workDraftLink } from '../../shared/lib/navigation';
import { WorkPlan } from '../../shared/components/work-plan';
import { WorkExecutorMark } from '../sessions/executor-mark';
import styles from '../work.module.scss';

export const workRuleStatus: Record<WorkRule['status'], string> = { paused: '待启用', armed: '等待触发', starting: '正在启动', started: '已派发', failed: '启动失败' };
const dispatchTimes = [280, 2880, 4940];
const travelTime = 860;
const resetTime = 6880;
const cycleTime = 7700;
const settledPreviewTime = dispatchTimes[2] + travelTime + 200;

function playOrchestrationPreview(root: HTMLDivElement, status: HTMLSpanElement) {
  const nodes = [...root.querySelectorAll<HTMLElement>('[data-orchestration-step]')];
  const rings = nodes.map(node => node.querySelector<SVGCircleElement>('[data-flow-progress]')!);
  const choices = [...root.querySelectorAll<HTMLElement>('li[data-executor]')];
  const candidates = choices.filter(choice => choice.hasAttribute('data-flow-candidate'));
  const wires = [...root.querySelectorAll<SVGGElement>('[data-route]')].map(group => ({
    group, enabled: group.dataset.enabled === 'true', length: 0,
    track: group.querySelector<SVGPathElement>('[data-flow-track]')!,
    trail: group.querySelector<SVGPathElement>('[data-flow-trail]')!,
    gradient: group.querySelector<SVGLinearGradientElement>('linearGradient')!,
    packet: group.querySelector<SVGGElement>('[data-flow-packet]')!,
    ports: group.querySelectorAll<SVGCircleElement>('[data-flow-port]'),
  }));
  const coordinate = (element: SVGElement, a: string, x: number, b: string, y: number) => {
    element.setAttribute(a, `${x}`);
    element.setAttribute(b, `${y}`);
  };
  const paint = (time: number) => {
    const live = time < resetTime;
    const arrival = dispatchTimes.map((start, index) => wires[index].enabled && live && time >= start + travelTime);
    for (const [index, wire] of wires.entries()) {
      if (!wire.enabled) continue;
      const progress = (time - dispatchTimes[index]) / travelTime;
      const lit = Boolean(arrival[index]);
      if (wire.group.dataset.lit !== String(lit)) wire.group.dataset.lit = String(lit);
      if (progress <= 0 || progress >= 1 || !wire.length) {
        if (wire.packet.style.opacity !== '0') {
          wire.packet.style.opacity = '0';
          wire.trail.style.opacity = '0';
        }
        continue;
      }
      const eased = progress * progress * (3 - 2 * progress);
      const distance = eased * wire.length;
      const tailLength = Math.min(30, distance, wire.length * .56);
      const head = wire.track.getPointAtLength(distance);
      const tail = wire.track.getPointAtLength(distance - tailLength);
      const alpha = Math.min(1, progress / .09, (1 - progress) / .14);
      coordinate(wire.gradient, 'x1', tail.x, 'y1', tail.y);
      coordinate(wire.gradient, 'x2', head.x, 'y2', head.y);
      wire.trail.setAttribute('stroke-dasharray', `${tailLength} ${wire.length + 30}`);
      wire.trail.setAttribute('stroke-dashoffset', `${tailLength - distance}`);
      wire.trail.style.opacity = wire.packet.style.opacity = `${alpha}`;
      wire.packet.setAttribute('transform', `translate(${head.x} ${head.y})`);
    }
    const progress = [
      wires[0].enabled && live ? Math.min(1, time / (dispatchTimes[0] + travelTime)) : 0,
      arrival[0] ? Math.min(1, (time - dispatchTimes[0] - travelTime) / (dispatchTimes[1] - dispatchTimes[0] - travelTime)) : 0,
      arrival[1] ? Math.min(1, (time - dispatchTimes[1] - travelTime) / (dispatchTimes[2] - dispatchTimes[1] - travelTime)) : 0,
      arrival[2] ? 1 : 0,
    ];
    for (const [index, node] of nodes.entries()) {
      const amount = progress[index];
      const state = amount >= 1 ? 'done' : amount > 0 ? 'active' : 'idle';
      if (node.dataset.motionState !== state) node.dataset.motionState = state;
      // Retain the completed stroke while the ring fades out between cycles.
      if (live) {
        const remaining = `${Math.round((1 - amount) * 1000) / 10}`;
        if (rings[index].getAttribute('stroke-dashoffset') !== remaining) rings[index].setAttribute('stroke-dashoffset', remaining);
      }
    }
    const highlighted = arrival[0] && time < dispatchTimes[1] ? candidates[Math.floor(progress[1] * candidates.length)] : undefined;
    for (const choice of choices) {
      const current = String(choice === highlighted);
      if (choice.dataset.highlighted !== current) choice.dataset.highlighted = current;
    }
    let label = wires[0].enabled ? '准备派发' : '等待可用执行器';
    if (wires[0].enabled && live && time >= dispatchTimes[0]) {
      if (arrival[2]) label = '预览完成';
      else if (wires[2].enabled && time >= dispatchTimes[2]) label = '回流中';
      else if (arrival[1]) label = nodes[2].dataset.manual === 'true' ? '人工审核' : '审核中';
      else if (time >= dispatchTimes[1]) label = wires[1].enabled ? '送审中' : '等待可用审核执行器';
      else label = arrival[0] ? '执行中' : '派发中';
    }
    if (status.textContent !== label) status.textContent = label;
  };

  const layout = () => {
    const { left, top } = root.getBoundingClientRect();
    const bounds = nodes.map(node => node.getBoundingClientRect());
    const stacked = bounds[0].left === bounds[1].left;
    const centers = nodes.map((node, index) => {
      const box = stacked ? node.firstElementChild!.getBoundingClientRect() : bounds[index];
      return box.left - left + box.width / 2;
    });
    for (const [index, wire] of wires.entries()) {
      const from = bounds[index], next = bounds[index + 1];
      const horizontal = next.left > from.right;
      const x1 = horizontal ? from.right - left : centers[index];
      const y1 = horizontal ? from.top - top + from.height / 2 : from.bottom - top;
      const x2 = horizontal ? next.left - left : centers[index + 1];
      const y2 = horizontal ? next.top - top + next.height / 2 : next.top - top;
      const bend = horizontal ? (x1 + x2) / 2 : (y1 + y2) / 2;
      const control = horizontal ? `${bend} ${y1} ${bend} ${y2}` : `${x1} ${bend} ${x2} ${bend}`;
      const path = `M${x1} ${y1} C${control} ${x2} ${y2}`;
      wire.track.setAttribute('d', path);
      wire.trail.setAttribute('d', path);
      coordinate(wire.ports[0], 'cx', x1, 'cy', y1);
      coordinate(wire.ports[1], 'cx', x2, 'cy', y2);
      wire.length = wire.track.getTotalLength();
    }
    paint(reduced.matches ? settledPreviewTime : elapsed);
  };

  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let frame = 0, previous = 0, elapsed = 0, visible = true, paused = false;
  const tick = (now: number) => {
    if (previous) elapsed = (elapsed + Math.min(80, now - previous)) % cycleTime;
    previous = now;
    paint(elapsed);
    frame = requestAnimationFrame(tick);
  };
  const sync = () => {
    cancelAnimationFrame(frame);
    frame = previous = 0;
    const playing = !paused && visible && !document.hidden && !reduced.matches && wires[0].enabled;
    root.dataset.motionPaused = String(!playing);
    paint(reduced.matches ? settledPreviewTime : elapsed);
    if (playing) frame = requestAnimationFrame(tick);
  };
  const visibility = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; sync(); });
  const resize = new ResizeObserver(layout);
  resize.observe(root);
  for (const node of nodes) resize.observe(node);
  visibility.observe(root);
  document.addEventListener('visibilitychange', sync);
  reduced.addEventListener('change', sync);
  layout();
  sync();
  return {
    setPaused(value: boolean) {
      if (paused === value) return;
      paused = value;
      sync();
    },
    dispose() {
      cancelAnimationFrame(frame);
      visibility.disconnect();
      resize.disconnect();
      document.removeEventListener('visibilitychange', sync);
      reduced.removeEventListener('change', sync);
    },
  };
}

function OrchestrationFlow({ executor, choices, executorAvailable, reviewer, reviewerName, reviewerAvailable, callback, callbackAvailable, onChoose, onEdit }: {
  onChoose: (id: string) => void; onEdit: (node: 'executor' | 'reviewer' | 'return') => void;
  executor: string; choices: { id: string; name: string }[]; executorAvailable: boolean;
  reviewer: string; reviewerName?: string; reviewerAvailable: boolean; callback: boolean; callbackAvailable: boolean;
}) {
  const diagram = useRef<HTMLDivElement>(null);
  const status = useRef<HTMLSpanElement>(null);
  const gradientPrefix = useId();
  const [paused, setPaused] = useState(false);
  const canRun = executor ? executorAvailable : choices.length > 0;
  const reviewEnabled = canRun && reviewerAvailable;
  const portalReturn = reviewEnabled && !!reviewer && callback && callbackAvailable;
  const routes = [canRun, reviewEnabled, reviewEnabled];
  const previewKey = JSON.stringify([executor, reviewer, routes, portalReturn, choices.map(choice => choice.id)]);
  const playback = useRef<ReturnType<typeof playOrchestrationPreview>>(null);
  useLayoutEffect(() => {
    const preview = playOrchestrationPreview(diagram.current!, status.current!);
    playback.current = preview;
    return preview.dispose;
  }, [previewKey]);
  useLayoutEffect(() => {
    playback.current?.setPaused(paused);
  }, [paused, previewKey]);
  const node = (step: 'source' | 'executor' | 'reviewer' | 'return', title: string, description: string, icon: ReactNode, enabled: boolean, options?: ReactNode) => <div className={styles.orchestrationNode} data-orchestration-step={step} data-enabled={enabled} data-manual={step === 'reviewer' && !reviewer || undefined}>
    <span className={styles.orchestrationMark} aria-hidden="true">{icon}
      <svg className={styles.orchestrationRing} viewBox="0 0 36 36" aria-hidden="true">
        <circle cx="18" cy="18" r="16" /><circle cx="18" cy="18" r="16" pathLength="100" strokeDashoffset="100" data-flow-progress="" />
      </svg>
    </span>
    {step === 'source' ? <span className={styles.orchestrationLabel}><strong>{title}</strong><small>{description}</small></span>
      : <button type="button" className={styles.orchestrationLabel} aria-label={`编辑${title}节点`} onClick={() => onEdit(step)}><strong>{title}</strong><small>{description}</small></button>}
    {options}
  </div>;
  return <div className={styles.orchestrationPreview} role="group" aria-label="执行顺序">
    <div className={styles.orchestrationPreviewHeader}>
      <h3>编排画布</h3>
      <div className={styles.orchestrationPlayback}>
        <span className={styles.orchestrationStatus} ref={status} aria-hidden="true" data-flow-status="" />
        <IconButton type="button" label={paused ? '继续播放编排预览' : '暂停编排预览'} className={styles.orchestrationReplay} disabled={!canRun} onClick={() => setPaused(value => !value)}>
          <WorkIcon name={paused ? 'play' : 'pause'} width="14" height="14" />
        </IconButton>
      </div>
    </div>
    <div className={styles.orchestrationFlow} ref={diagram}>
      <div className={styles.orchestrationSide}>
        {node('source', '来源对话', '派发项目任务', <WorkIcon name="conversation" width="16" height="16" />, true)}
      </div>
      <div className={styles.orchestrationAgents}>
        {node('executor', '执行', executor ? executorAvailable ? '项目默认执行器' : '当前执行器不可用' : '由 Being 选择',
          <WorkIcon name="play" width="16" height="16" />, canRun,
          choices.length > 0 && <ul className={styles.orchestrationChoices} role="list" aria-label="可用执行器">
            {choices.map(choice => <li key={choice.id} data-executor={choice.id} data-flow-candidate={!executor || choice.id === executor ? '' : undefined} aria-current={choice.id === executor || undefined}>
              <button type="button" aria-label={`选择 ${choice.name} 执行`} aria-pressed={choice.id === executor} onClick={() => onChoose(choice.id)}>
                <WorkExecutorMark executor={choice.id} />{choice.name}</button>
            </li>)}
          </ul>)}
        {node('reviewer', '审核', reviewerAvailable ? reviewerName || '手动审核' : '当前审核执行器不可用', reviewer ? <WorkExecutorMark executor={reviewer} />
          : <WorkIcon name="task" width="16" height="16" />, reviewEnabled)}
      </div>
      <div className={styles.orchestrationSide}>
        {node('return', portalReturn ? 'Portal 回执' : '工作结果', portalReturn ? '回到来源对话' : '在事项查看交付',
          <WorkIcon name={portalReturn ? 'mail' : 'task'} width="16" height="16" />, reviewEnabled)}
      </div>
      <svg className={styles.orchestrationWires} aria-hidden="true">
        {routes.map((enabled, index) => {
          const gradient = `${gradientPrefix}-wire-${index}`;
          return <g key={index} data-route={index} data-enabled={enabled}>
            <defs><linearGradient id={gradient} gradientUnits="userSpaceOnUse">
              <stop offset="0" stopColor="var(--flow-ink)" stopOpacity="0" />
              <stop offset="1" stopColor="var(--flow-ink)" />
            </linearGradient></defs>
            <path data-flow-track="" className={styles.orchestrationTrack} />
            <path data-flow-trail="" className={styles.orchestrationTrail} stroke={`url(#${gradient})`} />
            <circle data-flow-port="" r="2.2" /><circle data-flow-port="" r="2.2" />
            <g data-flow-packet="" className={styles.orchestrationPacket}><circle r="7" /><circle r="2.8" /></g>
          </g>;
        })}
      </svg>
    </div>
  </div>;
}

export function WorkOrchestration({ work, target, initialProjectId, close, notify, reportError, prepare }: {
  prepare: (message: string, project?: WorkProject) => Promise<void>;
  work: WorkModel; target?: WorkItem | WorkGoal; initialProjectId: string; close: () => void;
  notify: (message: string) => void; reportError: (error: unknown) => void;
}) {
  const [custom, setCustom] = useState(!!target);
  const item = target && 'stage' in target ? target : undefined;
  const projects = target ? work.projects.filter(project => item ? project.id === item.projectId : project.goalId === target.id) : work.projects;
  const [projectId, setProjectId] = useState(initialProjectId);
  const [saving, setSaving] = useState(false);
  const project = projects.find(row => row.id === projectId) || projects[0];
  return <Dialog open busy={saving} onClose={close} className={`${styles.itemDialog} ${styles.orchestrationDialog}`} aria-labelledby="work-orchestration-title">
    <div className={`dialog-form ${styles.itemEditor}`}>
      <header className="dialog-heading"><h2 id="work-orchestration-title">任务编排</h2></header>
      <div className={`dialog-body ${styles.itemEditorBody}`}>
        {target && <strong className={styles.canvasTarget}>{target.title}</strong>}
        {project && <label>项目<select aria-label="项目" value={project.id} disabled={saving} onChange={event => setProjectId(event.target.value)}>
            {projects.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select></label>}
        {project && !target && <SegmentedTabs choice label="编排模式" value={custom ? 'custom' : 'rules'}
          options={[{ value: 'rules', label: <span>项目规则</span> }, { value: 'custom', label: <span>自定义任务</span> }]}
          onChange={value => setCustom(value === 'custom')} />}
        {project || item ? <div hidden={!custom}><WorkPlan key={project?.id || item?.id} manual available={work.executorChoices.filter(agent => agent.available && agent.canExecute !== false).map(agent => agent.id)}
            plan={{ kind: target && !item ? 'goal' : 'task', title: target?.title || '',
              summary: target && 'outcome' in target ? target.outcome : '', criteria: target?.acceptanceCriteria, questions: [],
              steps: item ? [{ title: item.title, instruction: item.specification || item.description, executor: item.executor, after: [] }] : [] }}
            scope={target && (() => workDraftLink(target.title, target.id, { kind: 'plan' }))}
            prepare={message => prepare(message, project).then(close)} /></div>
          : <p className={styles.hint}>{target ? '请先在这个目标下添加或关联项目。' : '创建项目后，就可以配置任务编排。'}</p>}
        {project && !target && <div hidden={custom}><WorkProjectAutomation key={project.id} project={project} work={work} saving={saving} setSaving={setSaving}
          notify={notify} reportError={reportError} /></div>}
      </div>
      <footer className={`dialog-footer ${styles.orchestrationFooter}`}>
        <button type="button" className={styles.secondaryButton} disabled={saving} onClick={close}>{project || item ? '关闭' : '返回事项'}</button>
        {project && !custom && <button type="submit" form="work-orchestration-form" className={styles.primaryButton} disabled={saving}>{saving ? '保存中…' : '保存编排'}</button>}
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
  const inspector = useRef<HTMLFormElement>(null);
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
      notify('已保存项目编排');
    } catch (error) { reportError(error); }
    finally { setSaving(false); }
  };
  return <form ref={inspector} id="work-orchestration-form" aria-label="项目任务编排" className={styles.orchestrationForm} onSubmit={save}>
    <OrchestrationFlow executor={executor} choices={choices.filter(agent => agent.available && agent.canExecute !== false)} executorAvailable={executorAvailable}
      reviewer={reviewer} reviewerName={reviewer === 'being' ? 'Being 自动验收' : work.agents.find(agent => agent.id === reviewer)?.name} reviewerAvailable={reviewerAvailable}
      callback={callback} callbackAvailable={callbackAvailable} onChoose={setExecutor} onEdit={node => {
        const control = inspector.current?.elements.namedItem(node) as HTMLInputElement;
        (control.disabled ? inspector.current?.querySelector<HTMLElement>('[name="reviewer"]') : control)?.focus();
      }} />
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
  const [edits, setEdits] = useState(() => work.automationDrafts.get(draftKey));
  const date = item.wakeup?.kind === 'at' ? new Date(item.wakeup.at) : undefined;
  const fields = edits ?? {
    executor: rule?.executor || (kind === 'handoff' ? inheritedReview?.executor || '' : item.executor),
    instruction: rule?.instruction ?? inheritedReview?.instruction ?? '',
    requireHumanAcceptance: item.handoff?.requireHumanAcceptance,
    trigger: item.wakeup?.kind || 'children_done',
    dependency: item.wakeup?.kind === 'task_done' ? item.wakeup.itemId : '',
    at: date ? new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : '',
  };
  const { executor, instruction, trigger, dependency, at, requireHumanAcceptance } = fields;
  const update = (changes: Partial<typeof fields>) => {
    const next = { ...fields, ...changes };
    work.automationDrafts.set(draftKey, next);
    setEdits(next);
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const choices = work.executorChoices;
  const executorAvailable = !executor || (kind === 'handoff' && executor === 'being') || choices.some(agent => agent.id === executor);
  const workflowActive = kind === 'handoff' && item.workflow && !item.workflow.callback;

  const save = async (action: 'enable' | 'pause' | 'remove') => {
    setError('');
    setBusy(true);
    const fields = { executor, instruction: instruction.trim() || '按任务的必选标准核验实际交付。' };
    const value = kind === 'handoff' ? { ...fields, ...(executor !== 'being' && requireHumanAcceptance && { requireHumanAcceptance }) } : {
      ...fields, kind: trigger, ...(action === 'pause' && { enabled: false }),
      ...(trigger === 'at' ? { at: Date.parse(at) } : trigger === 'task_done' ? { itemId: dependency } : {}),
    };
    try {
      await work.workRequest(`items/${item.id}/automation`, 'POST', { scene_id: sceneId, [kind]: action === 'remove' ? null : value });
      await work.refresh({ changed: true });
      if (work.automationDrafts.get(draftKey) === edits) {
        work.automationDrafts.delete(draftKey);
        setEdits(undefined);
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
  const title = kind === 'handoff' ? '自动审核' : '自动唤醒';
  const locked = busy || !sceneId || !!workflowActive || rule?.status === 'starting';
  const cannotSave = locked || (kind === 'wakeup' && !executor) || !executorAvailable;
  return <details className={styles.automationRule} {...work.disclosure('automation:' + kind)}>
    <summary><strong>{title}</strong><span>{rule ? workRuleStatus[rule.status] : inheritedReview ? '使用项目默认' : '未启用'}</span>
      <WorkIcon name="chevron-right" width="14" height="14" />
    </summary>
    {rule?.error && <p role="status" className={styles.itemError}>{rule.error}</p>}
    {rule?.runId && <button type="button" onClick={() => work.select(rule.runId!)}>打开本次运行</button>}
    <form onSubmit={submit} aria-label={title} data-work-rule={kind}>
      <p>{kind === 'handoff' ? '任务进入待审核时，会按此设置安排核验。' : '待办或阻塞的任务在满足条件时自动启动一次。'}</p>
      {kind === 'wakeup' && <label>触发条件
        <select aria-label="触发条件" value={trigger} onChange={event => update({ trigger: event.target.value as WorkWakeupTrigger['kind'] })}>
          <option value="children_done">全部子任务完成</option>
          <option value="task_done">指定任务完成</option>
          <option value="at">到达指定时间</option>
        </select>
      </label>}
      {kind === 'wakeup' && trigger === 'task_done' && <label>等待任务
        <select required aria-label="等待任务" value={dependency} onChange={event => update({ dependency: event.target.value })}>
          <option value="">选择同项目任务</option>
          {work.snapshot?.items?.filter(row => row.id !== item.id && row.projectId === item.projectId).map(row => <option key={row.id} value={row.id}>{row.title}</option>)}
        </select>
      </label>}
      {kind === 'wakeup' && trigger === 'at' && <label>唤醒时间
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
        <button type="submit" value="enable" className={styles.primaryButton} disabled={cannotSave}>{kind === 'handoff' ? '保存自动审核' : '启用一次'}</button>
        {(rule || inheritedReview) &&
          <button type="button" disabled={locked} onClick={() => void save('remove')}>{rule ? '移除规则' : '跳过项目默认审核'}</button>}
      </div>
    </form>
  </details>;
}
