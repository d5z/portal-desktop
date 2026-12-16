import { ModelSelect } from '../model-select';
import { Icon } from '../../icons/icon';
import { t } from '../../locales/common';
import styles from '../work-plan.module.scss';
import type { Step, Criterion } from '../../lib/work-plan-message';
import { workModelGroup } from '../../../../shared/work/domain';
import type { WorkModelGroup } from '../../../../shared/work/types';

export type PlanStep = Step & { included: boolean };
export type RowEditor =
  | { kind: 'step'; index: number; value: Step }
  | { kind: 'criterion'; index: number; value: Criterion };

export function planModelIssue(step: Step, groups?: WorkModelGroup[]) {
  const selection = step.modelSelection;
  if (step.executor !== 'internal' || !selection) return;
  if (groups && selection.provider && workModelGroup(groups, selection)) return;
  return t(groups ? 'reselectPlanModel' : 'unverifiedPlanModel', {
    title: step.title,
    model: selection.model,
  });
}

export function PlanRowEditor({
  editor,
  setEditor,
  steps,
  setSteps,
  criteria,
  setCriteria,
  names,
  available,
  subagentModels,
  manual,
}: {
  editor: RowEditor;
  setEditor: (next?: RowEditor) => void;
  steps: PlanStep[];
  setSteps: (steps: PlanStep[]) => void;
  criteria: Criterion[];
  setCriteria: (criteria: Criterion[]) => void;
  names: Record<string, string>;
  available?: string[];
  subagentModels?: WorkModelGroup[];
  manual: boolean;
}) {
  const issue = editor.kind === 'step' && planModelIssue(editor.value, subagentModels);
  const canSave =
    !issue &&
    !!editor.value.title.trim() &&
    (editor.kind !== 'step' || !!editor.value.instruction.trim());
  const saveRow = () => {
    if (!canSave) return;
    if (editor.kind === 'step') {
      const next = [...steps];
      next[editor.index] = {
        ...editor.value,
        title: editor.value.title.trim(),
        instruction: editor.value.instruction.trim(),
        included: next[editor.index]?.included ?? true,
      };
      setSteps(next);
    } else {
      const next = [...criteria];
      next[editor.index] = { ...editor.value, title: editor.value.title.trim() };
      setCriteria(next);
    }
    setEditor(undefined);
  };
  return (
    <form
      className={manual ? undefined : styles.inlineEditor}
      aria-label={editor.kind === 'step' ? t('editInitialTask') : t('editAcceptanceCriteria')}
      onKeyDown={(e) => {
        if (!manual && e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          setEditor(undefined);
        }
      }}
      onSubmit={(e) => {
        e.preventDefault();
        saveRow();
      }}
    >
      {manual && (
        <header className={styles.modalHead}>
          <strong>
            {editor.kind === 'step' ? t('editInitialTask') : t('editAcceptanceCriteria')}
          </strong>
          <button type="button" aria-label={t('closeEditor')} onClick={() => setEditor(undefined)}>
            <Icon name="chat-close" width="16" height="16" />
          </button>
        </header>
      )}
      <div className={styles.planBody}>
        {editor.kind === 'step' ? (
          <>
            <label>
              {t('taskName')}
              <input
                aria-label={t('taskName')}
                autoFocus
                required
                value={editor.value.title}
                onChange={(e) =>
                  setEditor({ ...editor, value: { ...editor.value, title: e.target.value } })
                }
              />
            </label>
            <label>
              {t('deliveryRequirements')}
              <textarea
                aria-label={t('deliveryRequirements')}
                rows={3}
                required
                value={editor.value.instruction}
                onChange={(e) =>
                  setEditor({ ...editor, value: { ...editor.value, instruction: e.target.value } })
                }
              />
            </label>
            <label>
              {t('executor')}
              <select
                aria-label={t('executor')}
                value={editor.value.executor}
                onChange={(e) =>
                  setEditor({
                    ...editor,
                    value: { ...editor.value, executor: e.target.value, modelSelection: undefined },
                  })
                }
              >
                {Object.entries(names)
                  .filter(
                    ([id]) =>
                      !id || !available || available.includes(id) || editor.value.executor === id,
                  )
                  .map(([id, name]) => (
                    <option value={id} key={id}>
                      {name}
                    </option>
                  ))}
              </select>
            </label>
            {editor.value.executor === 'internal' &&
            (subagentModels?.length || editor.value.modelSelection) ? (
              <label>
                {t('planModel')}
                <ModelSelect
                  groups={subagentModels}
                  value={editor.value.modelSelection}
                  label={t('planModel')}
                  defaultLabel={t('planDefaultModel')}
                  onChange={(modelSelection) =>
                    setEditor({
                      ...editor,
                      value: { ...editor.value, modelSelection: modelSelection ?? undefined },
                    })
                  }
                />
              </label>
            ) : null}
            {issue && (
              <small className={styles.modelIssue} role="status">
                {issue}
              </small>
            )}
            {editor.index > 0 && (
              <div className={styles.prerequisites} role="group" aria-label={t('prerequisites')}>
                <small>{t('startAfterAllSelectedPrerequisitesAre')}</small>
                {steps.slice(0, editor.index).map((s, i) => (
                  <label key={i} className={styles.check}>
                    <input
                      type="checkbox"
                      checked={editor.value.after.includes(i + 1)}
                      onChange={(e) => {
                        const selected = editor.value.after;
                        const after = e.target.checked
                          ? [...selected, i + 1].sort((a, b) => a - b)
                          : selected.filter((n) => n !== i + 1);
                        setEditor({ ...editor, value: { ...editor.value, after } });
                      }}
                    />
                    {i + 1}. {s.title}
                  </label>
                ))}
              </div>
            )}
          </>
        ) : (
          <>
            <label>
              {t('criterionTitle')}
              <input
                aria-label={t('criterionTitle')}
                autoFocus
                required
                value={editor.value.title}
                onChange={(e) =>
                  setEditor({ ...editor, value: { ...editor.value, title: e.target.value } })
                }
              />
            </label>
            <label>
              {t('additionalNotes')}
              <textarea
                aria-label={t('additionalNotes')}
                rows={2}
                value={editor.value.detail || ''}
                onChange={(e) =>
                  setEditor({ ...editor, value: { ...editor.value, detail: e.target.value } })
                }
              />
            </label>
            <label>
              {t('verificationMethod')}
              <select
                aria-label={t('verificationMethod')}
                value={editor.value.method || 'agent'}
                onChange={(e) =>
                  setEditor({
                    ...editor,
                    value: { ...editor.value, method: e.target.value as Criterion['method'] },
                  })
                }
              >
                <option value="agent">{t('verifyDeliveryEvidence')}</option>
                <option value="human">{t('manualConfirmation')}</option>
              </select>
            </label>
            <label>
              {t('passCondition')}
              <textarea
                aria-label={t('passCondition')}
                rows={3}
                value={editor.value.evidence || ''}
                placeholder={t('whatResultOrEvidenceCountsAs')}
                onChange={(e) =>
                  setEditor({ ...editor, value: { ...editor.value, evidence: e.target.value } })
                }
              />
            </label>
            <label className={styles.check}>
              <input
                type="checkbox"
                checked={editor.value.required !== false}
                onChange={(e) =>
                  setEditor({ ...editor, value: { ...editor.value, required: e.target.checked } })
                }
              />
              {t('requiredCriterion')}
            </label>
          </>
        )}
      </div>
      <footer>
        {(editor.kind === 'step'
          ? editor.index < steps.length
          : editor.index < criteria.length) && (
          <button
            type="button"
            className={styles.removeRow}
            onClick={() => {
              if (editor.kind === 'criterion')
                setCriteria(criteria.filter((_, i) => i !== editor.index));
              else
                setSteps(
                  steps
                    .filter((_, i) => i !== editor.index)
                    .map((s) => ({
                      ...s,
                      after: s.after
                        .filter((n) => n !== editor.index + 1)
                        .map((n) => (n > editor.index + 1 ? n - 1 : n)),
                    })),
                );
              setEditor(undefined);
            }}
          >
            {t('deleteItem')}
          </button>
        )}
        <button type="button" onClick={() => setEditor(undefined)}>
          {t('cancel')}
        </button>
        <button type="button" onClick={saveRow} disabled={!canSave}>
          {t('save')}
        </button>
      </footer>
    </form>
  );
}
