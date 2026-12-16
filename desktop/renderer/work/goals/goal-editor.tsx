import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { Dialog } from '../../shared/components/dialog';
import { useRef, useState, type FormEvent } from 'react';
import { WorkIcon } from '../../shared/icons/work-icon';
import type { WorkGoalFields } from '../../../shared/work/domain';
import { goalStateLabel } from '../models/goal-view';
import { WorkButton } from '../components/controls';
import type { WorkModel } from '../models/work';
import styles from '../work.module.scss';
import detail from './goal-details.module.scss';

export function WorkGoalEditor({ work }: { work: WorkModel }) {
  const editor = work.goalEditor;
  const visible =
    !!editor &&
    work.panel === 'goals' &&
    (!work.goalId || editor.id === work.goalId) &&
    !work.importing;
  const creating = !editor?.id;
  const title = creating ? t('newGoal') : t('editGoal');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const close = () => {
    work.goalEditor = undefined;
    work.changed();
    setError('');
  };
  const update = (fields: Partial<WorkGoalFields>) => {
    if (!editor) return;
    work.goalEditor = { ...editor, fields: { ...editor.fields, ...fields } };
    work.changed();
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!editor || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      await work.saveGoal(editor.id, editor.fields, editor.version);
      if (work.goalEditor === editor) close();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const fields = editor?.fields;
  const requirements = fields && (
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
      open={visible}
      busy={busy}
      onClose={close}
      className={`${styles.itemDialog} ${styles.standardDialog}`}
      aria-labelledby="work-goal-editor-title"
    >
      {fields && (
        <form
          className={`dialog-form ${styles.itemEditor}`}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229))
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
            {!creating && (
              <label>
                {commonText('status')}
                <select
                  value={fields.status}
                  onChange={(event) =>
                    update({ status: event.target.value as WorkGoalFields['status'] })
                  }
                >
                  <option value="active">{goalStateLabel().active}</option>
                  <option value="done">{goalStateLabel().done}</option>
                </select>
              </label>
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
      )}
    </Dialog>
  );
}
