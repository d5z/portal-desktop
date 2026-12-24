import { useContext, useEffect, useState } from 'react';
import { displayLocalPath } from '../../../shared/files/local';
import type { FileReview, WaitingPermission } from '../../../shared/security';
import type { FileStep, SceneTask } from '../../../shared/subagent/tasks';
import { t } from '../locales/common';
import { FileReviewContext, waitingTitle } from './file-review-context';
import styles from './task-file-review.module.scss';

function completed(step: FileStep) {
  return ['read', 'created', 'saved', 'copied'].includes(step.outcome);
}

export function TaskFileReview({
  task,
  api,
  placement = 'inline',
}: {
  task: Pick<SceneTask, 'id' | 'waitingApproval' | 'fileProgress'>;
  api?: FileReview;
  placement?: 'inline' | 'history' | 'composer';
}) {
  const work = useContext(FileReviewContext);
  const { waitingPermissions, reviewPermission, onWorkBlockersChanged } = api ?? work ?? {};
  const [item, setItem] = useState<WaitingPermission>();
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (
      placement === 'history' ||
      !task.waitingApproval ||
      !waitingPermissions ||
      !reviewPermission
    )
      return;
    let active = true;
    const onReturn = () => setRefresh((n) => n + 1);
    window.addEventListener('focus', onReturn);
    const unsubscribe = onWorkBlockersChanged?.(onReturn);
    waitingPermissions().then(
      (all) => {
        if (!active) return;
        const pending = all.filter((entry) => entry.task === task.id);
        if (pending.length && pending.every((entry) => entry.approved)) setNotice('');
        setItem(pending.find((entry) => entry.copy) ?? pending[0]);
        setFailed(!pending.length);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
      unsubscribe?.();
      window.removeEventListener('focus', onReturn);
    };
  }, [
    task.id,
    placement,
    task.waitingApproval,
    task.fileProgress?.length,
    waitingPermissions,
    onWorkBlockersChanged,
    reviewPermission,
    refresh,
  ]);

  async function decide(save: boolean) {
    if (!item || !reviewPermission || busy) return;
    setNotice('');
    setBusy(true);
    try {
      const result = await reviewPermission(
        item.id,
        item.revision,
        item.copy ? { number: item.copy.number, save } : undefined,
      );
      if (result?.delivery === 'saved')
        setNotice(t('deliverySaved', { path: displayLocalPath(result.target) }));
      else if (result?.delivery === 'cancelled') setNotice(t('deliveryCancelled'));
      else if (result?.delivery === 'conflict') setNotice(t('deliveryNameTaken'));
    } catch {
      setNotice(t('deliveryRecheck'));
    } finally {
      setItem(undefined);
      setBusy(false);
      setRefresh((n) => n + 1);
    }
  }
  const pending =
    placement !== 'history' && task.waitingApproval && item?.task === task.id ? item : undefined;
  const path = pending && displayLocalPath(pending.destination || pending.target);
  const steps = task.fileProgress ?? [];
  const showSteps =
    placement !== 'composer' &&
    steps.length > 0 &&
    (task.waitingApproval || steps.some((step) => !completed(step)));
  if (!notice && !pending && !(failed && task.waitingApproval) && !showSteps) return null;
  const labels = {
    read: t('fileStepRead'),
    created: t('fileStepCreated'),
    saved: t('fileStepSaved'),
    copied: t('fileStepCopied'),
    denied: t('fileStepDenied'),
    cancelled: t('fileStepCancelled'),
    blocked: t('fileStepBlocked'),
    unverified: t('fileStepUnverified'),
    unavailable: t('fileStepUnavailable'),
  } as const;
  return (
    <div className={placement === 'composer' ? styles.docked : styles.review}>
      {showSteps && (
        <>
          {steps.some(completed) && <strong>{t('partialResult')}</strong>}
          <ul className={styles.steps}>
            {steps.map((step) => (
              <li key={step.id}>
                {labels[step.outcome]} · <bdi>{step.name}</bdi>
              </li>
            ))}
          </ul>
        </>
      )}
      {notice && <div role="status">{notice}</div>}
      {failed && task.waitingApproval && placement !== 'history' ? (
        <button type="button" onClick={() => setRefresh((n) => n + 1)}>
          {t('refreshPermission')}
        </button>
      ) : pending?.copy ? (
        <>
          <strong>{t('deliveryExists', { path: displayLocalPath(pending.target) })}</strong>
          <span>{t('deliveryProposal', { path: displayLocalPath(pending.copy.target) })}</span>
          <div className={styles.actions}>
            <button type="button" disabled={busy} onClick={() => void decide(false)}>
              {t('cancelDelivery')}
            </button>
            <button
              type="button"
              className={styles.primary}
              disabled={busy}
              onClick={() => void decide(true)}
            >
              {t('saveNewCopy')}
            </button>
          </div>
        </>
      ) : pending ? (
        <>
          <span title={path}>
            {placement === 'composer' ? (
              <>
                <strong>{waitingTitle(pending)}</strong>
                {!(pending.missing && pending.missing > 1) && (
                  <bdi>{path?.split(/[\\/]/).pop() || path}</bdi>
                )}
              </>
            ) : pending.missing && pending.missing > 1 ? (
              t('fileStepsWaiting', { count: pending.missing })
            ) : (
              path
            )}
          </span>
          <button
            className={styles.primary}
            type="button"
            disabled={busy}
            onClick={() => void decide(true)}
          >
            {t(
              pending.replace
                ? 'confirmFileReplace'
                : pending.approved
                  ? 'continueFileTask'
                  : 'continueApproval',
            )}
          </button>
        </>
      ) : null}
    </div>
  );
}
