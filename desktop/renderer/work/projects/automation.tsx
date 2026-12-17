import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { useState, type FormEvent } from 'react';
import type { WorkProject } from '../../../shared/work/types';
import type { WorkModel } from '../models/work';
import { Dialog } from '../../shared/components/dialog';
import { WorkIcon } from '../../shared/icons/work-icon';
import styles from '../work.module.scss';

export function ProjectRunSettings({
  work,
  project,
  close,
  notify,
  reportError,
}: {
  work: WorkModel;
  project: WorkProject;
  close: () => void;
  notify: (message: string) => void;
  reportError: (error: unknown) => void;
}) {
  const [saving, setSaving] = useState(false);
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
    <Dialog
      open
      busy={saving}
      onClose={close}
      className={`${styles.itemDialog} ${styles.orchestrationDialog}`}
      aria-labelledby="work-project-settings-title"
    >
      <form className={`dialog-form ${styles.itemEditor}`} onSubmit={save}>
        <header className="dialog-heading">
          <h2 id="work-project-settings-title">{t('projectRunSettings')}</h2>
        </header>
        <div className={`dialog-body ${styles.itemEditorBody}`}>
          <strong className={styles.hint}>{project.name}</strong>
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
                        choices.find((agent) => agent.id === reviewer)?.name ||
                        commonText('executor'),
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
          {reviewer && (
            <div className={styles.orchestrationCallback}>
              <label className={styles.orchestrationToggle}>
                <input
                  name="return"
                  type="checkbox"
                  aria-describedby="work-orchestration-callback"
                  checked={callback}
                  disabled={saving || reviewer === 'being' || (!callbackAvailable && !callback)}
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
          )}
        </div>
        <footer className={`dialog-footer ${styles.orchestrationFooter}`}>
          <button
            type="button"
            className={styles.secondaryButton}
            disabled={saving}
            onClick={close}
          >
            {commonText('close')}
          </button>
          <button type="submit" className={styles.primaryButton} disabled={saving}>
            {saving ? t('savingSettings') : t('saveSettings')}
          </button>
        </footer>
      </form>
    </Dialog>
  );
}
