import { useState, useRef } from 'react';
import { workStages, workItemSignal, workGoalTasks } from '../../../shared/work/domain';
import { editableStep, type PlanStep, type GoalPlan } from '../../../shared/work/plan';
import { Dialog } from '../../shared/components/dialog';
import { WorkGraph } from '../../shared/components/work-graph';
import { t as common } from '../../shared/locales/common';
import { t } from '../../locales/work';
import type { WorkModel } from '../models/work';
import { WorkButton } from '../components/controls';
import { stepGraph, readStep, planRows } from './graph';
import { PlanTemplates } from './templates';
import { StepFields } from './step-fields';
import styles from './editor.module.scss';

export function PlanEditor({
  work,
  goalId,
  title,
  sceneId,
  initial,
  onDone,
  onClose,
}: {
  work: WorkModel;
  goalId: string;
  title: string;
  sceneId: string;
  initial?: GoalPlan;
  onDone: (plan?: GoalPlan) => void;
  onClose: () => void;
}) {
  const items = work.snapshot?.items || [];
  const members = goalId ? workGoalTasks(items, goalId, work.projects) : [];
  const rows = planRows(items, members);
  const [projectId, setProject] = useState(
    () =>
      initial?.projectId ??
      members[0]?.projectId ??
      (goalId && work.projects.find((p) => p.goalId === goalId)?.id) ??
      '',
  );
  const project = work.projects.find((p) => p.id === projectId);
  const [initialDrafts] = useState<Record<string, PlanStep>>(() =>
    Object.fromEntries((initial?.steps ?? []).map((step) => [step.id, step])),
  );
  const [drafts, setDrafts] = useState(initialDrafts);
  const [selected, setSelected] = useState('');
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
  const parents = new Map(steps.map((step) => [step.id, saved.get(step.id)?.parentId ?? '']));
  const graph = stepGraph(steps, parents);
  const current = byId.get(selected) ?? steps[0];
  const original = current && saved.get(current.id);
  const editable = new Set(members.filter(editableStep).map((item) => item.id));
  const locked = (id: string) => saved.has(id) && !editable.has(id);
  const conflicts = updates.filter(
    (step) => step.expectedUpdatedAt !== saved.get(step.id)?.updatedAt || locked(step.id),
  );
  const stale = !!conflicts.length;
  const dirty = updates.length > 0;
  const cancelled = updates.filter((step) => step.cancel);
  const available = source.filter((item) => !visible.has(item.id));
  const message = stale ? t('stepChanged') : graph.cycle ? t('stepCycle') : error;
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
  function add() {
    const id = 'work_' + crypto.randomUUID();
    change({
      id,
      title: '',
      role: '',
      description: '',
      specification: '',
      acceptanceCriteria: [],
      executor: project?.rules?.executor || '',
      dependsOn: [],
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
    if (
      stepGraph(
        steps.map((step) => (step.id === to.id ? next : step)),
        parents,
      ).cycle
    ) {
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
  function finish() {
    if (stale || graph.cycle) {
      setDiscard(false);
      return;
    }
    const invalid = steps.find(
      (step) =>
        drafts[step.id] &&
        (!step.title.trim() ||
          (step.wakeup && (!step.wakeup.executor || !step.wakeup.instruction.trim()))),
    );
    if (invalid) {
      setSelected(invalid.id);
      setError(t('stepRequired'));
      return;
    }
    onDone(
      dirty ? { projectId, scene_id: initial?.scene_id ?? sceneId, steps: updates } : undefined,
    );
  }
  return (
    <Dialog
      open
      className={styles.editor}
      aria-label={t('taskPlanEditor')}
      dismissOnBackdrop={false}
      onClose={close}
    >
      <header>
        <strong>{t('taskPlanEditor')}</strong>
        <span title={title}>{title}</span>
        <select
          aria-label={t('project')}
          value={projectId}
          disabled={dirty}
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
      <div className={styles.body} inert={discard}>
        <div className={styles.canvas}>
          <div className={styles.tools}>
            <WorkButton icon="add" compact variant="secondary" onClick={add}>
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
              steps={steps}
              edges={graph.edges}
              append={(rows) => {
                setDrafts({
                  ...drafts,
                  ...Object.fromEntries(rows.map((step) => [step.id, step])),
                });
                setSelected(rows[0].id);
                setError('');
              }}
            />
          </div>
          <p>{t('stepHelp')}</p>
          {steps.length ? (
            <WorkGraph
              columns={graph.columns}
              edges={graph.edges}
              label={t('runOrder')}
              relation="dependency"
              renderNode={(id) => {
                const step = byId.get(id)!;
                return (
                  <button
                    type="button"
                    className={styles.node}
                    draggable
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
            {locked(current.id) && <p>{t('stepLocked')}</p>}
            <fieldset disabled={locked(current.id)}>
              <StepFields
                step={current}
                work={work}
                project={project}
                others={[
                  ...steps.filter((step) => step.id !== current.id),
                  ...current.dependsOn
                    .filter((id) => !byId.has(id))
                    .map((id) => ({ id, title: items.find((row) => row.id === id)?.title || id })),
                ]}
                patch={(patch) => change({ ...current, ...patch })}
                link={(id) => link(id, current, true)}
              />
              {!locked(current.id) && (
                <WorkButton
                  variant="destructive"
                  onClick={() => {
                    if (
                      graph.edges.some(([id]) => id === current.id) ||
                      steps.some((step) => parents.get(step.id) === current.id)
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
              <span>{t('stepChanges', { count: updates.length })}</span>
            )}
            {stale && (
              <WorkButton
                onClick={() => {
                  const next = { ...drafts };
                  for (const row of conflicts) delete next[row.id];
                  setDrafts(next);
                  setError('');
                  void work.refresh({ changed: true });
                }}
              >
                {t('stepDiscardConflicts')}
              </WorkButton>
            )}
            <WorkButton variant="primary" disabled={stale || graph.cycle} onClick={finish}>
              {t('finishPlan')}
            </WorkButton>
          </>
        )}
      </footer>
    </Dialog>
  );
}
