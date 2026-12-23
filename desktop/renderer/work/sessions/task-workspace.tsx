import { useState } from 'react';
import type { TaskWorkspaceChoice } from '../../../shared/security';
import type { SceneTask } from '../../../shared/subagent/tasks';
import { t as appText } from '../../locales/app';
import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { WorkButton } from '../components/controls';
import type { WorkModel } from '../models/work';
import styles from './task-workspace.module.scss';

export function TaskWorkspace({
  task,
  work,
  pick,
  disabled,
}: {
  task: SceneTask;
  work: WorkModel;
  pick: (id: string) => Promise<TaskWorkspaceChoice | null>;
  disabled: boolean;
}) {
  const [choice, setChoice] = useState<TaskWorkspaceChoice>();
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [picking, setPicking] = useState(false);
  const busy = disabled || picking || work.sending || !!work.awaitingStop;
  const paused = task.status === 'interrupted';

  async function choose() {
    setPicking(true);
    setError('');
    try {
      setChoice((await pick(task.id)) ?? undefined);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setPicking(false);
    }
  }

  async function submit() {
    setError('');
    try {
      await work.runs.moveWorkspace(task, choice && { key: choice.key, message: message.trim() });
    } catch (cause) {
      setChoice(undefined);
      setError((cause as Error).message);
    }
  }

  return (
    <div className={styles.move}>
      {!paused ? (
        <>
          <span>{t('pauseForMoveHint')}</span>
          <WorkButton compact variant="secondary" disabled={busy} onClick={() => void submit()}>
            {t('pauseForMove')}
          </WorkButton>
        </>
      ) : choice ? (
        <>
          <dl>
            <dt>{t('moveTarget')}</dt>
            <dd>
              <bdi>{choice.path}</bdi>
            </dd>
            <dt>{appText('workspaceAccess')}</dt>
            <dd>
              {choice.rule === 'edit'
                ? appText('workspaceEdit')
                : choice.rule === 'read'
                  ? appText('workspaceRead')
                  : choice.rule === 'deny_edit'
                    ? appText('workspaceEditDenied')
                    : appText('workspaceUnassigned')}
            </dd>
          </dl>
          <span>{t('moveImpact')}</span>
          <label>
            {t('moveInstructions')}
            <textarea
              rows={3}
              disabled={busy}
              value={message}
              onChange={(event) => setMessage(event.currentTarget.value)}
            />
          </label>
          <div className={styles.actions}>
            <WorkButton compact disabled={busy} onClick={() => setChoice(undefined)}>
              {commonText('cancel')}
            </WorkButton>
            <WorkButton
              compact
              variant="primary"
              disabled={busy || !message.trim()}
              onClick={() => void submit()}
            >
              {t('moveContinue')}
            </WorkButton>
          </div>
        </>
      ) : (
        <WorkButton compact variant="secondary" disabled={busy} onClick={() => void choose()}>
          {t('moveChoose')}
        </WorkButton>
      )}
      {error && <span role="alert">{error}</span>}
    </div>
  );
}
