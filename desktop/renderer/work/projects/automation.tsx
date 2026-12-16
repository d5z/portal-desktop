import { localized } from '../../../shared/i18n';
import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { useState, type FormEvent } from 'react';
import {
  workDependencyIds,
  type WorkGoal,
  type WorkItem,
  type WorkRule,
} from '../../../shared/work/domain';
import type { WorkProject } from '../../../shared/work/types';
import type { WorkModel } from '../models/work';
import type { WorkAutomationDraft } from '../models/items';
import { Dialog } from '../../shared/components/dialog';
import { WorkIcon } from '../../shared/icons/work-icon';
import { WorkButton, WorkIconButton } from '../components/controls';
import { workDraftLink } from '../../shared/lib/navigation';
import { useExecutorModels } from '../hooks/use-executor-models';
import { WorkPlan } from '../../shared/components/work-plan';
import styles from '../work.module.scss';

export const workRuleStatus = localized((): Record<WorkRule['status'], string> => ({
  paused: t('inactive'),
  armed: t('waitingForTrigger'),
  starting: t('starting'),
  started: t('dispatched'),
  failed: t('failedToStart'),
}));

export function WorkOrchestration({
  work,
  target,
  initialProjectId,
  close,
  notify,
  reportError,
  prepare,
}: {
  prepare: (message: string, project?: WorkProject) => Promise<void>;
  work: WorkModel;
  target?: WorkItem | WorkGoal;
  initialProjectId: string;
  close: () => void;
  notify: (message: string) => void;
  reportError: (error: unknown) => void;
}) {
  const item = target && 'stage' in target ? target : undefined;
  const projects = target
    ? work.projects.filter((project) =>
        item ? project.id === item.projectId : project.goalId === target.id,
      )
    : work.projects;
  const { groups } = useExecutorModels(work.endpoint, target ? 'internal' : '');
  const [projectId, setProjectId] = useState(initialProjectId);
  const [saving, setSaving] = useState(false);
  const project = projects.find((row) => row.id === projectId) || projects[0];
  const projectField = project && (
    <label>
      {t('project')}
      <select
        aria-label={t('project')}
        value={project.id}
        disabled={saving}
        onChange={(event) => setProjectId(event.target.value)}
      >
        {projects.map((row) => (
          <option key={row.id} value={row.id}>
            {row.name}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <Dialog
      open
      busy={saving}
      onClose={close}
      className={`${styles.itemDialog} ${styles.orchestrationDialog}`}
      aria-labelledby="work-orchestration-title"
    >
      <div className={`dialog-form ${styles.itemEditor}`}>
        <header className="dialog-heading">
          <h2 id="work-orchestration-title">
            {target ? t('editExecutionPlan') : t('projectRunSettings')}
          </h2>
          {target && <WorkIconButton icon="close" label={commonText('close')} onClick={close} />}
        </header>
        {target ? (
          <WorkPlan
            key={project?.id || item?.id}
            manual
            projectField={projectField}
            subagentModels={groups}
            available={work.executorChoices
              .filter((agent) => agent.available && agent.canExecute !== false)
              .map((agent) => agent.id)}
            plan={{
              kind: item ? 'task' : 'goal',
              title: target.title,
              summary: 'outcome' in target ? target.outcome : '',
              criteria: target.acceptanceCriteria,
              questions: [],
              steps: item
                ? [
                    {
                      title: item.title,
                      instruction: item.specification || item.description,
                      executor: item.executor,
                      modelSelection:
                        item.executor === 'internal'
                          ? (item.modelSelection ?? undefined)
                          : undefined,
                      after: [],
                    },
                  ]
                : [],
            }}
            scope={() => workDraftLink(target.title, target.id, { kind: 'plan' })}
            prepare={(message) => prepare(message, project).then(close)}
          />
        ) : (
          <>
            <div className={`dialog-body ${styles.itemEditorBody}`}>
              {projectField}
              {project ? (
                <WorkProjectAutomation
                  key={project.id}
                  project={project}
                  work={work}
                  saving={saving}
                  setSaving={setSaving}
                  notify={notify}
                  reportError={reportError}
                />
              ) : (
                <p className={styles.hint}>{t('createProjectFirst')}</p>
              )}
            </div>
            <footer className={`dialog-footer ${styles.orchestrationFooter}`}>
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={saving}
                onClick={close}
              >
                {project ? commonText('close') : t('backToWork')}
              </button>
              {project && (
                <button
                  type="submit"
                  form="work-orchestration-form"
                  className={styles.primaryButton}
                  disabled={saving}
                >
                  {saving ? t('savingSettings') : t('saveSettings')}
                </button>
              )}
            </footer>
          </>
        )}
      </div>
    </Dialog>
  );
}

function WorkProjectAutomation({
  project,
  work,
  saving,
  setSaving,
  notify,
  reportError,
}: {
  project: WorkProject;
  work: WorkModel;
  saving: boolean;
  setSaving: (value: boolean) => void;
  notify: (message: string) => void;
  reportError: (error: unknown) => void;
}) {
  const [executor, setExecutor] = useState(project.rules?.executor || '');
  const [workerInstruction, setWorkerInstruction] = useState(project.rules?.instruction || '');
  const [reviewer, setReviewer] = useState(project.rules?.handoff?.executor || '');
  const [instruction, setInstruction] = useState(project.rules?.handoff?.instruction || '');
  const [callback, setCallback] = useState(!!project.rules?.portalCallback);
  const choices = work.executorChoices;
  const executorAvailable = !executor || choices.some((agent) => agent.id === executor);
  const reviewerAvailable =
    !reviewer || reviewer === 'being' || choices.some((agent) => agent.id === reviewer);
  const callbackAvailable = !!work.snapshot?.portalWorkflowCallbacks;
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    if (!executorAvailable || !reviewerAvailable)
      return reportError(t('selectAnAvailableExecutor'));
    if (callback && !callbackAvailable) return reportError(t('workflowCallbacksUnsupported'));
    setSaving(true);
    try {
      const rules = {
        executor,
        instruction: workerInstruction.trim(),
        handoff: reviewer
          ? { executor: reviewer, instruction: instruction.trim() || t('reviewInstruction') }
          : null,
        portalCallback: reviewer === 'being' || callback,
      };
      await work.workRequest(`projects/${project.id}`, 'PATCH', rules, 'subagent');
      await work.refresh({ changed: true });
      notify(t('projectRunSettingsSaved'));
    } catch (error) {
      reportError(error);
    } finally {
      setSaving(false);
    }
  };
  return (
    <form
      id="work-orchestration-form"
      aria-label={t('projectRunSettings')}
      className={styles.orchestrationForm}
      onSubmit={save}
    >
      <div className={styles.orchestrationFlow} role="group" aria-label={t('runOrder')}>
        <span>
          {executor
            ? choices.find((agent) => agent.id === executor)?.name || t('missingExecutor')
            : t('letBeingChooseTheExecutor')}
        </span>
        <WorkIcon name="chevron-right" width="14" height="14" />
        <span>
          {!reviewer
            ? t('manualAcceptanceOption')
            : reviewer === 'being'
              ? t('automaticAcceptanceByBeing')
              : t('reviewBy', {
                  value:
                    choices.find((agent) => agent.id === reviewer)?.name || commonText('executor'),
                })}
        </span>
        <WorkIcon name="chevron-right" width="14" height="14" />
        <span>{callback ? t('returnToTheSourceConversation') : t('viewResultsInWork')}</span>
      </div>
      <div className={styles.orchestrationSelectors}>
        <div>
          <label>
            {t('defaultExecutor')}
            <select
              name="executor"
              aria-label={t('defaultExecutor')}
              value={executorAvailable ? executor : '__unavailable'}
              disabled={saving}
              onChange={(event) => setExecutor(event.target.value)}
            >
              {!executorAvailable && (
                <option value="__unavailable" disabled hidden>
                  {t('currentExecutorUnavailable')}
                </option>
              )}
              <option value="">{t('letBeingChooseForEachTask')}</option>
              {choices.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t('projectInstructions')}
            <textarea
              rows={2}
              maxLength={1000}
              disabled={saving}
              value={workerInstruction}
              placeholder={t('projectInstructionPlaceholder')}
              onChange={(event) => setWorkerInstruction(event.target.value)}
            />
          </label>
        </div>
        <div>
          <label>
            {t('defaultReviewer')}
            <select
              name="reviewer"
              aria-label={t('defaultReviewer')}
              value={reviewerAvailable ? reviewer : '__unavailable'}
              disabled={saving}
              onChange={(event) => {
                setReviewer(event.target.value);
                if (event.target.value === 'being') setCallback(true);
                if (!event.target.value) setCallback(false);
              }}
            >
              {!reviewerAvailable && (
                <option value="__unavailable" disabled hidden>
                  {t('currentReviewerUnavailable')}
                </option>
              )}
              <option value="">{t('manualReview')}</option>
              <option value="being" disabled={!callbackAvailable}>
                {t('automaticAcceptanceByBeing')}
              </option>
              {choices.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name}
                </option>
              ))}
            </select>
          </label>
          {reviewer && (
            <label>
              {t('reviewInstructions')}
              <textarea
                value={instruction}
                required={reviewer !== 'being'}
                maxLength={1000}
                rows={2}
                disabled={saving}
                placeholder={t('reviewInstructionPlaceholder')}
                onChange={(event) => setInstruction(event.target.value)}
              />
            </label>
          )}
        </div>
      </div>
      <div className={styles.orchestrationCallback}>
        <label className={styles.orchestrationToggle}>
          <input
            name="return"
            type="checkbox"
            aria-describedby="work-orchestration-callback"
            checked={callback}
            disabled={
              saving || reviewer === 'being' || !reviewer || (!callbackAvailable && !callback)
            }
            onChange={(event) => setCallback(event.target.checked)}
          />
          {t('sendWorkflowReceipt')}
        </label>
        <p id="work-orchestration-callback" className={styles.hint}>
          {!callbackAvailable
            ? t('workflowCallbacksUnsupported')
            : reviewer === 'being'
              ? t('beingReviewHint')
              : t('workflowReceiptHint')}
        </p>
      </div>
    </form>
  );
}

export function WorkAutomation({
  item,
  work,
  sceneId,
  kind,
}: {
  item: WorkItem;
  work: WorkModel;
  sceneId: string;
  kind: 'handoff' | 'wakeup';
}) {
  const rule = item[kind];
  const inheritedReview =
    kind === 'handoff' && !item.projectHandoffDisabled
      ? work.projects.find((project) => project.id === item.projectId)?.rules?.handoff
      : undefined;
  const draftKey = item.id + ':' + kind;
  const edits = work.items.automationDrafts.get(draftKey);
  const savedDependencies = workDependencyIds(item);
  const dependsOn = edits?.dependsOn ?? savedDependencies;
  const savedTrigger = item.wakeup?.kind;
  const trigger =
    edits?.trigger ??
    (savedTrigger === 'task_done' ? 'dependencies' : savedTrigger) ??
    (dependsOn.length ? 'dependencies' : 'children_done');
  const date = item.wakeup?.kind === 'at' ? new Date(item.wakeup.at) : undefined;
  const executor =
    edits?.executor ??
    rule?.executor ??
    (kind === 'handoff' ? inheritedReview?.executor || '' : item.executor);
  const instruction = edits?.instruction ?? rule?.instruction ?? inheritedReview?.instruction ?? '';
  const requireHumanAcceptance =
    edits?.requireHumanAcceptance ?? item.handoff?.requireHumanAcceptance;
  const at =
    edits?.at ??
    (date
      ? new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
      : '');
  const update = (changes: WorkAutomationDraft) => {
    work.items.automationDrafts.set(draftKey, { ...edits, ...changes });
    work.changed();
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const choices = work.executorChoices;
  const executorAvailable =
    !executor ||
    (kind === 'handoff' && executor === 'being') ||
    choices.some((agent) => agent.id === executor);
  const workflowActive = kind === 'handoff' && item.workflow && !item.workflow.callback;

  const save = async (action: 'enable' | 'pause' | 'remove' | 'dependencies') => {
    setError('');
    setBusy(true);
    const fields = { executor, instruction: instruction.trim() || t('reviewInstruction') };
    const value =
      kind === 'handoff'
        ? {
            ...fields,
            ...(executor !== 'being' && requireHumanAcceptance && { requireHumanAcceptance }),
          }
        : {
            ...fields,
            kind: trigger,
            ...(action === 'pause' && { enabled: false }),
            ...(trigger === 'at' ? { at: Date.parse(at) } : {}),
          };
    try {
      await work.workRequest(`items/${item.id}/automation`, 'POST', {
        scene_id: sceneId,
        ...(kind === 'wakeup' &&
          action !== 'remove' &&
          (dependenciesChanged || savedTrigger === 'task_done') && { dependsOn }),
        ...(action !== 'dependencies'
          ? { [kind]: action === 'remove' ? null : value }
          : !dependsOn.length && item.wakeup?.kind === 'dependencies'
            ? { wakeup: null }
            : {}),
      });
      await work.refresh({ changed: true });
      if (edits && work.items.automationDrafts.get(draftKey) === edits) {
        const remaining = action === 'dependencies' ? { ...edits } : {};
        delete remaining.dependsOn;
        if (Object.keys(remaining).length) work.items.automationDrafts.set(draftKey, remaining);
        else work.items.automationDrafts.delete(draftKey);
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
    if (kind === 'handoff') {
      void save(executor ? 'enable' : 'remove');
      return;
    }
    const button = (event.nativeEvent as SubmitEvent).submitter;
    void save(
      button instanceof HTMLButtonElement && button.value === 'enable' ? 'enable' : 'pause',
    );
  };
  const title = kind === 'handoff' ? t('reviewAfterDelivery') : t('automaticStart');
  const candidates =
    work.snapshot?.items?.filter((row) => row.id !== item.id && row.projectId === item.projectId) ||
    [];
  const dependenciesChanged =
    dependsOn.length !== savedDependencies.length ||
    dependsOn.some((id) => !savedDependencies.includes(id));
  const locked = busy || !sceneId || !!workflowActive || rule?.status === 'starting';
  const cannotSave =
    locked ||
    (kind === 'wakeup' && (!executor || (trigger === 'dependencies' && !dependsOn.length))) ||
    !executorAvailable;
  return (
    <details className={styles.automationRule} {...work.disclosure('automation:' + kind)}>
      <summary>
        <strong>{title}</strong>
        <span>
          {rule
            ? workRuleStatus()[rule.status]
            : inheritedReview
              ? t('useProjectDefault')
              : commonText('disabled')}
        </span>
        <WorkIcon name="chevron-right" width="14" height="14" />
      </summary>
      {rule?.error && (
        <p role="status" className={styles.itemError}>
          {rule.error}
        </p>
      )}
      {rule?.runId && (
        <WorkButton compact icon="open" onClick={() => work.select(rule.runId!)}>
          {t('openThisRun')}
        </WorkButton>
      )}
      <form onSubmit={submit} aria-label={title} data-work-rule={kind}>
        <p>{kind === 'handoff' ? t('handoffHint') : t('wakeupHint')}</p>
        {kind === 'wakeup' && (candidates.length > 0 || dependsOn.length > 0) && (
          <details className={styles.prerequisites}>
            <summary>
              {t('prerequisites')}
              <small>
                {dependsOn.length
                  ? t('prerequisitesSelected', { length: dependsOn.length })
                  : t('none')}
              </small>
              <WorkIcon name="chevron-right" width="14" height="14" />
            </summary>
            <p>
              {t('prerequisitesRequired')}
              {savedTrigger === 'task_done'
                ? t('legacyPrerequisiteHint')
                : t('retainedPrerequisitesHint')}
            </p>
            <div role="group" aria-label={t('prerequisites')}>
              {[
                ...candidates,
                ...dependsOn
                  .filter((id) => !candidates.some((row) => row.id === id))
                  .map((id) => ({ id, title: t('removedTask') })),
              ].map((row) => (
                <label key={row.id}>
                  <input
                    type="checkbox"
                    disabled={locked}
                    checked={dependsOn.includes(row.id)}
                    onChange={(event) =>
                      update({
                        dependsOn: event.target.checked
                          ? [...dependsOn, row.id]
                          : dependsOn.filter((id) => id !== row.id),
                      })
                    }
                  />
                  {row.title}
                </label>
              ))}
            </div>
            <WorkButton
              compact
              variant="secondary"
              disabled={locked || !dependenciesChanged}
              onClick={() => void save('dependencies')}
            >
              {dependenciesChanged ? t('savePrerequisites') : t('prerequisitesSaved')}
            </WorkButton>
          </details>
        )}
        {kind === 'wakeup' && (
          <label>
            {t('trigger')}
            <select
              aria-label={t('trigger')}
              value={trigger}
              onChange={(event) =>
                update({ trigger: event.target.value as WorkAutomationDraft['trigger'] })
              }
            >
              <option value="children_done">{t('allSubtasksComplete')}</option>
              <option value="dependencies">{t('allPrerequisitesAccepted')}</option>
              <option value="at">{t('atASpecificTime')}</option>
            </select>
          </label>
        )}
        {kind === 'wakeup' && trigger === 'at' && (
          <label>
            {t('startTime')}
            <input
              required
              type="datetime-local"
              value={at}
              onChange={(event) => update({ at: event.target.value })}
            />
          </label>
        )}
        <label>
          {commonText('executor')}
          <select
            aria-label={t('automationExecutor', { title })}
            value={executorAvailable ? executor : '__unavailable'}
            onChange={(event) => update({ executor: event.target.value })}
          >
            {!executorAvailable && (
              <option value="__unavailable" disabled hidden>
                {t('currentExecutorUnavailable')}
              </option>
            )}
            <option value="">
              {kind === 'handoff' ? t('turnOffAutomaticReview') : t('chooseExecutor')}
            </option>
            {kind === 'handoff' && (
              <option value="being" disabled={!work.snapshot?.portalWorkflowCallbacks}>
                {t('beingVerifiesTheDelivery')}
              </option>
            )}
            {choices.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
          </select>
        </label>
        {kind === 'handoff' && executor && executor !== 'being' && (
          <label>
            <input
              type="checkbox"
              checked={!!requireHumanAcceptance}
              onChange={(event) => update({ requireHumanAcceptance: event.target.checked })}
            />
            {t('illAcceptAfterReview')}
          </label>
        )}
        <label>
          {t('instructionsForThisTurn')}
          <textarea
            required={kind === 'wakeup' || (!!executor && executor !== 'being')}
            maxLength={1000}
            rows={3}
            value={instruction}
            onChange={(event) => update({ instruction: event.target.value })}
          />
        </label>
        {error && (
          <p role="alert" className={styles.itemError}>
            {error}
          </p>
        )}
        <div className={styles.itemActions}>
          {(rule || inheritedReview) && (
            <WorkButton disabled={locked} onClick={() => void save('remove')}>
              {rule ? t('removeRule') : t('skipDefaultProjectReview')}
            </WorkButton>
          )}
          {kind === 'wakeup' && (
            <WorkButton variant="secondary" type="submit" value="pause" disabled={cannotSave}>
              {t('saveAsInactive')}
            </WorkButton>
          )}
          <WorkButton type="submit" value="enable" variant="primary" disabled={cannotSave}>
            {kind === 'handoff' ? t('saveReviewSettings') : t('enableOnce')}
          </WorkButton>
        </div>
      </form>
    </details>
  );
}
