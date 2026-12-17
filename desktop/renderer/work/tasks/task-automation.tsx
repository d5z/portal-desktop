import { localized } from '../../../shared/i18n';
import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { useState, type FormEvent } from 'react';
import { workDependencyIds, type WorkItem, type WorkRule } from '../../../shared/work/domain';
import { editableTrigger } from '../../../shared/work/plan';
import type { WorkModel } from '../models/work';
import type { WorkAutomationDraft } from '../models/items';
import { WorkIcon } from '../../shared/icons/work-icon';
import { WorkButton } from '../components/controls';
import styles from '../work.module.scss';

const workRuleStatus = localized((): Record<WorkRule['status'], string> => ({
  paused: t('inactive'),
  armed: t('waitingForTrigger'),
  starting: t('starting'),
  started: t('dispatched'),
  failed: t('failedToStart'),
}));

export function TaskAutomation({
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
  const savedTrigger = item.wakeup && editableTrigger(item.wakeup);
  const trigger =
    edits?.trigger ?? savedTrigger?.kind ?? (dependsOn.length ? 'dependencies' : 'children_done');
  const date = savedTrigger?.kind === 'at' ? new Date(savedTrigger.at) : undefined;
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
            ...(trigger === 'at'
              ? { at: edits?.at === undefined && date ? date.getTime() : Date.parse(at) }
              : {}),
          };
    try {
      await work.workRequest(`items/${item.id}/automation`, 'POST', {
        scene_id: sceneId,
        ...(kind === 'wakeup' &&
          action !== 'remove' &&
          (dependenciesChanged || item.wakeup?.kind === 'task_done') && { dependsOn }),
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
              {item.wakeup?.kind === 'task_done'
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
              <option value="ready">{t('stepReady')}</option>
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
