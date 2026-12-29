import { PlanEditor } from '../plan/editor';
import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { Dialog } from '../../shared/components/dialog';
import { useRef, useState, type FormEvent } from 'react';
import { WorkIcon } from '../../shared/icons/work-icon';
import type { WorkGoalFields } from '../../../shared/work/domain';
import { WorkButton } from '../components/controls';
import type { WorkModel } from '../models/work';
import styles from '../work.module.scss';
import detail from './goal-details.module.scss';

export function WorkGoalEditor({ work, sceneId }: { work: WorkModel; sceneId: string }) {
  const editor = work.goalEditor;
  const [planning, setPlanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  if (
    !editor ||
    (editor.id &&
      (work.panel !== 'goals' || (work.goalId && editor.id !== work.goalId) || work.importing))
  )
    return null;
  const { fields, plan } = editor;
  const creating = !editor.id;
  const title = creating ? t('newGoal') : t('editGoal');
  const close = () => {
    work.goalEditor = undefined;
    work.changed();
    setError('');
  };
  const update = (fields: Partial<WorkGoalFields>) => {
    work.goalEditor = { ...editor, fields: { ...editor.fields, ...fields } };
    work.changed();
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      await work.saveGoal(editor.id, editor.fields, editor.version, editor.plan);
      if (work.goalEditor === editor) close();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  if (planning)
    return (
      <PlanEditor
        work={work}
        targetId={editor.id}
        title={fields.title || title}
        sceneId={sceneId}
        initial={plan}
        onClose={() => setPlanning(false)}
        onDone={(plan) => {
          work.goalEditor = { ...editor, plan };
          work.changed();
          setError('');
          setPlanning(false);
        }}
      />
    );
  const requirements = (
    <>
      <label>
        {t('expectedResult')}
        <textarea
          className={styles.textField}
          aria-label={t('expectedResult')}
          rows={3}
          placeholder={t('describeWhatYoullDeliver')}
          value={fields.outcome}
          onChange={(event) => update({ outcome: event.target.value })}
        />
      </label>
      <label>
        {t('acceptanceCriteria')}
        <textarea
          className={styles.textField}
          aria-label={t('acceptanceCriteria')}
          rows={3}
          placeholder={t('goalCriteriaPlaceholder')}
          value={fields.acceptanceCriteria.join('\n')}
          onChange={(event) => update({ acceptanceCriteria: event.target.value.split('\n') })}
        />
      </label>
    </>
  );
  return (
    <Dialog
      open
      dismissOnBackdrop={!plan}
      busy={busy}
      onClose={close}
      className={`${styles.itemDialog} ${styles.standardDialog}`}
      aria-labelledby="work-goal-editor-title"
    >
      <form
        className={`dialog-form ${styles.itemEditor}`}
        onKeyDown={(event) => {
          if (
            event.key === 'Enter' &&
            (event.nativeEvent.isComposing ||
              event.keyCode === 229 ||
              (plan && event.target instanceof HTMLInputElement))
          )
            event.preventDefault();
        }}
        onSubmit={save}
      >
        <header className="dialog-heading">
          <h2 id="work-goal-editor-title">{title}</h2>
        </header>
        <div className={`dialog-body ${styles.itemEditorBody}`} inert={busy}>
          <label>
            {creating ? t('goalName') : t('title')}
            <input
              className={styles.textField}
              autoFocus
              required
              maxLength={200}
              placeholder={t('goalNameExample')}
              value={fields.title}
              onChange={(event) => update({ title: event.target.value })}
            />
          </label>
          {creating ? (
            <details className={detail.optionalRequirements}>
              <summary>
                <WorkIcon name="chevron-right" width="14" height="14" />
                <span>{t('expectedResultAndAcceptanceCriteria')}</span>
                <small>{t('optional')}</small>
              </summary>
              <div>{requirements}</div>
            </details>
          ) : (
            requirements
          )}
          {(creating || work.goals.find((row) => row.id === editor.id)?.status === 'active') && (
            <div className={detail.planRow}>
              <WorkButton variant="secondary" icon="workflow" onClick={() => setPlanning(true)}>
                {t('taskPlanEditor')}
              </WorkButton>
              {plan && <span>{t('stepChanges', { count: plan.steps.length })}</span>}
            </div>
          )}
          {plan?.steps.some(
            (step) =>
              step.cancel || step.wakeup?.enabled || (step.handoff && step.handoff !== 'project'),
          ) && (
            <p className={styles.hint} role="status">
              {t('stepConfirm')}
            </p>
          )}
        </div>
        {error && (
          <p role="alert" className={styles.itemError}>
            {error}
          </p>
        )}
        <footer className="dialog-footer">
          <div className={styles.itemActions}>
            <WorkButton variant="secondary" disabled={busy} onClick={close}>
              {commonText('cancel')}
            </WorkButton>
            <WorkButton
              type="submit"
              variant="primary"
              icon={creating ? 'add' : 'edit'}
              pending={busy}
              disabled={!fields.title.trim()}
              disabledReason={t('enterAGoalName')}
            >
              {creating ? t('createGoal') : t('saveChanges')}
            </WorkButton>
          </div>
        </footer>
      </form>
    </Dialog>
  );
}
