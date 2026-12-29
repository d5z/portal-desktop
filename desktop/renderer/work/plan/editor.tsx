import { useState, useRef } from 'react';
import {
  workStages,
  workItemSignal,
  workGoalTasks,
  type WorkGoal,
  type WorkItem,
} from '../../../shared/work/domain';
import {
  editableStep,
  taskPlanMembers,
  type PlanStep,
  type GoalPlan,
} from '../../../shared/work/plan';
import { workItemId } from '../../../shared/work/location';
import { SegmentedTabs } from '../../shared/components/segmented-tabs';
import { Dialog } from '../../shared/components/dialog';
import { WorkGraph } from '../../shared/components/work-graph';
import { t as common } from '../../shared/locales/common';
import { t } from '../../locales/work';
import type { WorkModel } from '../models/work';
import { WorkButton } from '../components/controls';
import { stepGraph, readStep, planRows, parentSteps, type PlanView } from './graph';
import { PlanTemplates } from './templates';
import { StepFields } from './step-fields';
import styles from './editor.module.scss';

export function PlanButton({
  target,
  work,
  sceneId,
  disabled,
}: {
  target: WorkItem | WorkGoal;
  work: WorkModel;
  sceneId: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const closed =
    'stage' in target
      ? target.stage === 'done' || target.stage === 'cancelled'
      : target.status !== 'active';
  if (closed && !open) return null;
  return (
    <>
      <WorkButton
        compact
        variant="secondary"
        icon="workflow"
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        {t('taskPlanEditor')}
      </WorkButton>
      {open && (
        <PlanEditor
          work={work}
          targetId={target.id}
          title={target.title}
          sceneId={sceneId}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

export function PlanEditor({
  work,
  targetId,
  title,
  sceneId,
  initial,
  onDone,
  onClose,
}: {
  work: WorkModel;
  targetId: string;
  title: string;
  sceneId: string;
  initial?: GoalPlan;
  onDone?: (plan?: GoalPlan) => void;
  onClose: () => void;
}) {
  const items = work.snapshot?.items || [];
  const rootId = workItemId.test(targetId) ? targetId : '';
  const root = rootId ? items.find((item) => item.id === rootId) : undefined;
  const goal = work.goals.find((row) => row.id === targetId);
  const revision = root?.updatedAt ?? goal?.version;
  const [baseline, setBaseline] = useState(revision);
  const [sourceScene] = useState(initial?.scene_id ?? sceneId);
  const [view, setView] = useState<PlanView>('order');
  const [saving, setSaving] = useState(false);
  const members = rootId
    ? taskPlanMembers(items, rootId)
    : targetId
      ? workGoalTasks(items, targetId, work.projects)
      : [];
  const rows = planRows(items, members, rootId);
  const [projectId, setProject] = useState(
    () =>
      initial?.projectId ??
      root?.projectId ??
      members[0]?.projectId ??
      (targetId && work.projects.find((p) => p.goalId === targetId)?.id) ??
      '',
  );
  const project = work.projects.find((p) => p.id === projectId);
  const [initialDrafts] = useState<Record<string, PlanStep>>(() =>
    Object.fromEntries((initial?.steps ?? []).map((step) => [step.id, step])),
  );
  const [drafts, setDrafts] = useState(initialDrafts);
  const [selected, setSelected] = useState(rootId);
  const [error, setError] = useState('');
  const [discard, setDiscard] = useState(false);
  const drag = useRef('');
  const [extra, setExtra] = useState<string[]>([]);
  const source = items.filter((row) => row.projectId === projectId && row.stage !== 'cancelled');
  const saved = new Map(source.map((item) => [item.id, item]));
  const updates = Object.values(drafts);
  const visible = new Set([
    ...rows.map((row) => row.id),
    ...extra,
    ...Object.keys(drafts),
    ...updates.flatMap((row) => row.dependsOn),
  ]);
  const steps = [
    ...source
      .filter((item) => visible.has(item.id))
      .map((item) => drafts[item.id] ?? readStep(item)),
    ...updates.filter((row) => !saved.has(row.id)),
  ].filter((row) => !row.cancel);
  const byId = new Map(steps.map((row) => [row.id, row]));
  const graph = stepGraph(steps);
  const drawing = view === 'order' ? graph : stepGraph(steps, view);
  const current = byId.get(selected) ?? steps[0];
  const original = current && saved.get(current.id);
  const memberIds = new Set(members.map((item) => item.id));
  const inScope = (id: string) => !saved.has(id) || memberIds.has(id);
  const locked = (id: string) => {
    const item = saved.get(id);
    return !!item && (!memberIds.has(id) || !editableStep(item));
  };
  const potentialParents = steps.filter(
    (step) => inScope(step.id) && saved.get(step.id)?.stage !== 'done',
  );
  const siblingParent =
    potentialParents.find((step) => step.id === current?.parentId)?.id ?? rootId;
  const parentChoices =
    current && !original
      ? [
          ...(rootId ? [] : [{ id: '', title: t('noParentTask') }]),
          ...parentSteps(potentialParents, current.id),
        ]
      : undefined;
  const unavailable = rootId
    ? !root || root.stage === 'done' || root.stage === 'cancelled' || projectId !== root.projectId
    : !!targetId && goal?.status !== 'active';
  const conflicts = updates.filter(
    (step) => step.expectedUpdatedAt !== saved.get(step.id)?.updatedAt || locked(step.id),
  );
  const stale = !!conflicts.length || (!onDone && baseline !== revision);
  const dirty = updates.length > 0;
  const cancelled = updates.filter((step) => step.cancel);
  const available = source.filter((item) => !visible.has(item.id));
  const missingParent = updates.find(
    (step) =>
      step.expectedUpdatedAt === undefined &&
      step.parentId &&
      !potentialParents.some((p) => p.id === step.parentId),
  );
  const cancelledChild = items.find(
    (item) =>
      item.projectId === projectId &&
      (item.stage === 'cancelled' || drafts[item.id]?.cancel) &&
      drafts[item.parentId]?.wakeup?.kind === 'children_done' &&
      !drafts[item.parentId].cancel,
  );
  const message = unavailable
    ? t('planUnavailable')
    : stale
      ? t('stepChanged')
      : graph.cycle
        ? t('stepCycle')
        : missingParent
          ? t('planMissingParent')
          : cancelledChild
            ? t('planCancelledChild', {
                parent: drafts[cancelledChild.parentId].title,
                child: cancelledChild.title,
              })
            : error;
  const blocked = unavailable || stale || graph.cycle || !!missingParent || !!cancelledChild;
  const automatic = updates.some(
    (step) => step.cancel || step.wakeup?.enabled || (step.handoff && step.handoff !== 'project'),
  );
  const change = (step: PlanStep) => {
    setError('');
    setDiscard(false);
    setDrafts({ ...drafts, [step.id]: step });
  };
  function removeDraft(id: string) {
    const next = { ...drafts };
    delete next[id];
    setDrafts(next);
    setDiscard(false);
    setError('');
  }
  function add(parentId = rootId, dependsOn: string[] = []) {
    const id = 'work_' + crypto.randomUUID();
    change({
      id,
      parentId,
      title: '',
      role: '',
      description: '',
      specification: '',
      acceptanceCriteria: [],
      executor: project?.rules?.executor || '',
      dependsOn,
      wakeup: null,
      handoff: 'project',
    });
    setSelected(id);
  }
  function link(from: string, to: PlanStep, toggle = false) {
    if ((!byId.has(from) && !toggle) || from === to.id || locked(to.id)) return;
    const has = to.dependsOn.includes(from);
    if (has && !toggle) return;
    const dependsOn = has ? to.dependsOn.filter((id) => id !== from) : [...to.dependsOn, from];
    const next = { ...to, dependsOn };
    if (!dependsOn.length && next.wakeup?.kind === 'dependencies') next.wakeup = null;
    if (!has && stepGraph(steps.map((step) => (step.id === to.id ? next : step))).cycle) {
      setError(t('stepCycle'));
      return;
    }
    change(next);
    setSelected(to.id);
  }
  function close() {
    if (discard) setDiscard(false);
    else if (drafts !== initialDrafts) setDiscard(true);
    else onClose();
  }
  function status(step: PlanStep) {
    const item = saved.get(step.id);
    if (item && !editableStep(item))
      return workItemSignal(item, items)?.label || workStages[item.stage];
    if (step.wakeup)
      return !step.wakeup.enabled
        ? t('stepPaused')
        : step.wakeup.kind === 'ready'
          ? t('stepReady')
          : step.wakeup.kind === 'at'
            ? t('stepTimed')
            : step.wakeup.kind === 'children_done'
              ? t('allSubtasksComplete')
              : t('stepAfter');
    return t('stepManual');
  }
  async function finish() {
    if (blocked || saving) return;
    const invalid = steps.find(
      (step) =>
        drafts[step.id] &&
        (!step.title.trim() ||
          (step.wakeup && (!step.wakeup.executor || !step.wakeup.instruction.trim())) ||
          (step.handoff && step.handoff !== 'project' && !step.handoff.instruction.trim())),
    );
    if (invalid) {
      setSelected(invalid.id);
      setError(t('stepRequired'));
      return;
    }
    const plan = { projectId, scene_id: sourceScene, steps: updates };
    if (onDone) {
      onDone(dirty ? plan : undefined);
      return;
    }
    if (!dirty) return;
    setSaving(true);
    setError('');
    try {
      await work.savePlan({
        ...plan,
        targetId,
        ...(rootId ? { expectedUpdatedAt: baseline } : { goal: { expectedVersion: baseline } }),
      });
      onClose();
    } catch (failure) {
      setError((failure as Error).message);
      void work.refresh({ changed: true });
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog
      open
      busy={saving}
      className={styles.editor}
      aria-label={t('taskPlanEditor')}
      dismissOnBackdrop={false}
      onClose={close}
    >
      <header inert={saving || discard}>
        <strong>{t('taskPlanEditor')}</strong>
        <span title={title}>{title}</span>
        <select
          aria-label={t('project')}
          value={projectId}
          disabled={!!rootId || dirty}
          onChange={(e) => {
            setProject(e.target.value);
            setExtra([]);
            setError('');
          }}
        >
          <option value="">{t('noProject')}</option>
          {work.projects.map((row) => (
            <option key={row.id} value={row.id}>
              {row.name}
            </option>
          ))}
        </select>
        <WorkButton onClick={close}>{common('close')}</WorkButton>
      </header>
      <div className={styles.body} inert={discard || saving}>
        <div className={styles.canvas}>
          <div className={styles.tools}>
            <SegmentedTabs<PlanView>
              choice
              label={t('planView')}
              value={view}
              onChange={setView}
              options={[
                { value: 'order', label: t('runOrder') },
                { value: 'hierarchy', label: t('planHierarchy') },
              ]}
            />
            <WorkButton icon="add" compact variant="secondary" onClick={() => add()}>
              {t('stepAdd')}
            </WorkButton>
            {!!available.length && (
              <select
                aria-label={t('stepInclude')}
                value=""
                onChange={(e) => {
                  setExtra([...extra, e.target.value]);
                  setSelected(e.target.value);
                }}
              >
                <option value="" disabled>
                  {t('stepInclude')}
                </option>
                {available.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.title}
                  </option>
                ))}
              </select>
            )}
            <PlanTemplates
              endpoint={work.endpoint}
              steps={steps.filter((step) => step.id !== rootId && inScope(step.id))}
              edges={graph.edges}
              append={(rows) => {
                setDrafts({
                  ...drafts,
                  ...Object.fromEntries(
                    rows.map((step) => [step.id, { ...step, parentId: step.parentId || rootId }]),
                  ),
                });
                setSelected(rows[0].id);
                setError('');
              }}
            />
          </div>
          <p>{view === 'hierarchy' ? t('planHierarchyHelp') : t('stepHelp')}</p>
          {steps.length ? (
            <WorkGraph
              columns={drawing.columns}
              edges={drawing.edges}
              selected={current.id}
              directed={view === 'order'}
              label={view === 'order' ? t('runOrder') : t('planHierarchy')}
              relation={view === 'order' ? 'dependency' : 'parent'}
              renderNode={(id) => {
                const step = byId.get(id)!;
                return (
                  <button
                    type="button"
                    className={styles.node}
                    draggable={view === 'order'}
                    title={step.title}
                    data-reference={!inScope(id) || undefined}
                    aria-pressed={id === current?.id}
                    onClick={() => setSelected(id)}
                    onDragStart={(e) => {
                      drag.current = id;
                      e.dataTransfer.setData('text/plain', step.title);
                      e.dataTransfer.effectAllowed = 'link';
                    }}
                    onDragEnd={() => (drag.current = '')}
                    onDragOver={(e) => {
                      if (drag.current && drag.current !== id && !locked(id)) {
                        e.preventDefault();
                        e.dataTransfer.dropEffect = 'link';
                      }
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      link(drag.current, step);
                      drag.current = '';
                    }}
                  >
                    <small>
                      {id === rootId
                        ? t('planRoot') + ' · '
                        : !inScope(id)
                          ? t('planReference') + ' · '
                          : ''}
                      {drafts[id] && '● '}
                      {status(step)}
                    </small>
                    <strong>{step.title || t('newTask')}</strong>
                    <span>
                      {[
                        step.role,
                        work.agents.find((a) => a.id === step.executor)?.name ||
                          step.executor ||
                          t('defaultExecutor'),
                        step.modelSelection?.model,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </button>
                );
              }}
            />
          ) : (
            <div className={styles.empty}>{t('stepEmpty')}</div>
          )}
          {cancelled.map((step) => (
            <WorkButton key={step.id} onClick={() => removeDraft(step.id)}>
              {t('stepUndo', { title: step.title })}
            </WorkButton>
          ))}
        </div>
        {current && (
          <div className={styles.fields} key={current.id}>
            <div className={styles.tools}>
              <strong>{status(current)}</strong>
              {drafts[current.id] && original && (
                <WorkButton compact onClick={() => removeDraft(current.id)}>
                  {t('discardChanges')}
                </WorkButton>
              )}
            </div>
            {current.id !== rootId && inScope(current.id) && (
              <div className={styles.branches}>
                <WorkButton
                  compact
                  variant="secondary"
                  icon="move"
                  onClick={() => add(siblingParent, [current.id])}
                >
                  {t('stepNext')}
                </WorkButton>
                <WorkButton
                  compact
                  variant="secondary"
                  icon="layers"
                  onClick={() => add(siblingParent, [...graph.incoming.get(current.id)!])}
                >
                  {t('stepParallel')}
                </WorkButton>
                {original?.stage !== 'done' && (
                  <WorkButton
                    compact
                    variant="secondary"
                    icon="related"
                    onClick={() => add(current.id)}
                  >
                    {t('stepChild')}
                  </WorkButton>
                )}
              </div>
            )}
            {locked(current.id) && (
              <p>{inScope(current.id) ? t('stepLocked') : t('stepReference')}</p>
            )}
            <fieldset disabled={locked(current.id)}>
              <StepFields
                step={current}
                work={work}
                project={project}
                parentChoices={parentChoices}
                others={[
                  ...steps.filter((step) => step.id !== current.id),
                  ...current.dependsOn
                    .filter((id) => !byId.has(id))
                    .map((id) => ({ id, title: items.find((row) => row.id === id)?.title || id })),
                ]}
                patch={(patch) => change({ ...current, ...patch })}
                link={(id) => link(id, current, true)}
              />
              {current.id !== rootId && !locked(current.id) && (
                <WorkButton
                  variant="destructive"
                  onClick={() => {
                    if (
                      steps.some(
                        (step) =>
                          step.parentId === current.id ||
                          step.dependsOn.includes(current.id) ||
                          (original &&
                            original.parentId === step.id &&
                            step.wakeup?.kind === 'children_done'),
                      )
                    ) {
                      setError(t('stepInUse'));
                      return;
                    }
                    if (original) change({ ...current, cancel: true });
                    else removeDraft(current.id);
                  }}
                >
                  {original ? t('cancelTask') : t('stepRemove')}
                </WorkButton>
              )}
            </fieldset>
          </div>
        )}
      </div>
      <footer>
        {discard ? (
          <>
            <span>{t('stepDiscard')}</span>
            <WorkButton onClick={() => setDiscard(false)}>{common('cancel')}</WorkButton>
            <WorkButton variant="primary" onClick={onClose}>
              {t('discardChanges')}
            </WorkButton>
          </>
        ) : (
          <>
            {message ? (
              <span role="alert">{message}</span>
            ) : (
              <span>
                {t('stepChanges', { count: updates.length })}
                {!onDone && automatic && <small>{t('planApplyWarning')}</small>}
              </span>
            )}
            {stale && !unavailable && (
              <WorkButton
                onClick={() => {
                  const next = { ...drafts };
                  for (const row of conflicts) delete next[row.id];
                  setBaseline(revision);
                  setDrafts(next);
                  setError('');
                  void work.refresh({ changed: true });
                }}
              >
                {t('stepDiscardConflicts')}
              </WorkButton>
            )}
            <WorkButton
              variant="primary"
              pending={saving}
              disabled={blocked || (!onDone && !dirty)}
              onClick={finish}
            >
              {onDone ? t('finishPlan') : t('savePlan')}
            </WorkButton>
          </>
        )}
      </footer>
    </Dialog>
  );
}
