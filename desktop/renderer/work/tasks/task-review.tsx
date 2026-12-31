import { t } from '../../locales/work';
import { useMemo, useState, type ReactNode } from 'react';
import {
  beingReviewState,
  workInputs,
  workInputConfirmation,
  workAcceptedDelivery,
  workAcceptanceNotice,
  type WorkItem,
  type WorkExecutionVersion,
} from '../../../shared/work/domain';
import type { WorkModel } from '../models/work';
import { WorkIcon } from '../../shared/icons/work-icon';
import { WorkButton } from '../components/controls';
import { LocalFileAction } from '../../shared/components/local-file-link';
import { ChatMessageMarkdown } from '../../shared/components/markdown';
import { serializeComposerMarkdown } from '../../shared/components/markdown/composer';
import { deliveryText } from '../hooks/use-delivery-summary';
import type { PlaceTarget } from '../../shared/lib/navigation';
import { WorkDeliveryChecks, WorkDeliveryRow } from './task-delivery';
import { TaskDirectoryRow } from './task-directory';
import { RequirementReading } from './task-requirements';
import type { WorkTaskOperation } from './types';
import styles from '../work.module.scss';
import reviewStyles from './task-review.module.scss';
import detailStyles from '../components/item-details.module.scss';

export function WorkTaskReview({
  work,
  item,
  run,
  currentDelivery,
  accepted,
  pending,
  canRetryArchive,
  copyDirectory,
  automaticReview,
  latestSummary,
  summaryNotice,
  onPlace,
  draftRework,
  discuss,
  busy,
  perform,
}: WorkTaskOperation & {
  work: WorkModel;
  item: WorkItem;
  run: WorkExecutionVersion;
  currentDelivery?: WorkExecutionVersion;
  accepted: boolean;
  pending: boolean;
  canRetryArchive: boolean;
  copyDirectory: (directory: string) => void;
  automaticReview: boolean;
  latestSummary: string;
  summaryNotice?: string;
  onPlace: (target: PlaceTarget) => void;
  draftRework: (threadId: string) => void;
  discuss: ReactNode;
}) {
  const deliveryThread = work.threads.find((thread) =>
    thread.tasks.some((task) => task.id === run.taskId),
  );
  const items = work.snapshot?.items ?? [];
  const beingReview = beingReviewState(item, items);
  const inputs = workInputs(item, run.taskId, items);
  const inputConfirmation = pending ? workInputConfirmation(item, run.taskId, items) : undefined;
  const [confirmed, setConfirmed] = useState<string>();
  const impact = pending && workAcceptanceNotice(item.id, items);
  const currentPlan = item.planHistory?.at(-1);
  const decision =
    inputConfirmation &&
    JSON.stringify([item.id, run.resultId, currentPlan?.version, inputConfirmation]);
  const changedPlan =
    pending && currentPlan && currentPlan.version !== (run.planVersion ?? 1)
      ? currentPlan
      : undefined;
  const resultLead = useMemo(() => {
    const first = deliveryText(latestSummary, run.files, 'lead');
    return first.length > 160 ? first.slice(0, 160) + '…' : first;
  }, [latestSummary, run]);
  const acceptDelivery = pending && (
    <WorkButton
      variant="primary"
      icon="check"
      aria-label={
        !changedPlan && run.deliveryVersion
          ? t('acceptVDeliveryversion', { deliveryVersion: run.deliveryVersion })
          : undefined
      }
      disabled={
        busy ||
        (!!decision && confirmed !== decision) ||
        run.reviews?.some((check) => check.verdict !== 'pass')
      }
      disabledReason={decision && confirmed !== decision ? t('confirmOriginalInputs') : undefined}
      onClick={() =>
        void perform(() =>
          work.acceptDelivery(
            item.id,
            run.resultId,
            currentPlan?.version ?? 1,
            changedPlan ? (run.planVersion ?? 1) : undefined,
            confirmed === decision ? inputConfirmation : undefined,
          ),
        )
      }
    >
      {changedPlan && run.deliveryVersion
        ? t('acceptAfterReview', {
            version: changedPlan.version,
            deliveryVersion: run.deliveryVersion,
          })
        : t('acceptDelivery')}
    </WorkButton>
  );

  return (
    <section
      className={styles.itemPlan}
      aria-label={run.status === 'done' ? t('results') : t('runResult')}
      data-task-content="results"
    >
      {run !== currentDelivery && (
        <header>
          <small>{t('previousVersionReadOnly')}</small>
          {currentDelivery && (
            <WorkButton onClick={() => work.openDelivery(item.id, currentDelivery.resultId)}>
              {t('viewLatestDelivery')}
            </WorkButton>
          )}
        </header>
      )}
      <div className={styles.latestDelivery}>
        {run.deliveryError && (
          <section
            className={detailStyles.taskDecision}
            data-archive-failure=""
            aria-label={t('archiveFailed')}
          >
            <h3>{t('archiveFailed')}</h3>
            <p role="status">
              <WorkIcon name="error" width="14" height="14" />
              {run.deliveryError}
            </p>
            {canRetryArchive && <p>{t('retryArchiveHint')}</p>}
          </section>
        )}
        {run.deliveryDirectory && (
          <dl className={styles.routeFacts}>
            <TaskDirectoryRow
              delivery
              label={t('deliveryDirectory')}
              directory={run.deliveryDirectory}
              copyLabel={t('copyDeliveryDirectory')}
              copyDirectory={copyDirectory}
            />
          </dl>
        )}
        <WorkDeliveryRow
          current
          historical={run !== currentDelivery}
          lead={resultLead}
          run={run}
          accepted={accepted}
          review={run.taskId === item.workflow?.reviewTaskId}
          open={deliveryThread && (() => work.select(run.taskId, run.resultId))}
        >
          {summaryNotice && (
            <p role="status" className={styles.hint}>
              {summaryNotice}
            </p>
          )}
          {latestSummary && latestSummary !== resultLead && (
            <details
              className={`${styles.deliverySummary} ${detailStyles.fullResult}`}
              key={run.resultId}
              {...work.disclosure('summary:' + run.resultId)}
            >
              <summary className={styles.detailDisclosure}>
                {t('fullResult')}
                <WorkIcon name="chevron-right" width="14" height="14" />
              </summary>
              <LocalFileAction.Provider value={undefined}>
                <ChatMessageMarkdown
                  content={latestSummary}
                  className={styles.resultBody}
                  onPlace={onPlace}
                />
              </LocalFileAction.Provider>
            </details>
          )}
        </WorkDeliveryRow>
        {!!inputs.length && (
          <section aria-label={t('usedDeliveries')} className={reviewStyles.inputs}>
            <h4>{t('usedDeliveries')}</h4>
            {inputs.map((input) => {
              const upstream = items.find((row) => row.id === input.itemId);
              const current = workAcceptedDelivery(upstream);
              const version = input.title + ' · v' + input.deliveryVersion;
              return (
                <div key={input.itemId} className={reviewStyles.versions}>
                  {upstream ? (
                    <WorkButton
                      compact
                      onClick={() => work.openDelivery(input.itemId, input.resultId)}
                    >
                      {version}
                    </WorkButton>
                  ) : (
                    <span>{version}</span>
                  )}
                  {input.changed &&
                    (current?.deliveryVersion ? (
                      <WorkButton
                        compact
                        onClick={() => work.openDelivery(input.itemId, current.resultId)}
                      >
                        {t('currentInputVersion', {
                          version: current.deliveryVersion,
                          plan: upstream?.acceptedPlanVersion ?? current.planVersion ?? 1,
                        })}
                      </WorkButton>
                    ) : (
                      <span>{t('inputNoLongerAccepted')}</span>
                    ))}
                </div>
              );
            })}
            {inputs.some((input) => input.changed) && (
              <p role="status" className={styles.hint}>
                {t('upstreamChanged')}
              </p>
            )}
            {decision && (
              <label className={reviewStyles.confirm}>
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={confirmed === decision}
                  onChange={(event) => setConfirmed(event.target.checked ? decision : undefined)}
                />
                {t('confirmOriginalInputs')}
              </label>
            )}
          </section>
        )}
        {changedPlan && (
          <section aria-label={t('currentAcceptanceRequirements')}>
            <h4>
              {t('reviewCurrentRequirements', {
                value: run.planVersion ?? 1,
                version: changedPlan.version,
              })}
            </h4>
            <strong>{changedPlan.title}</strong>
            {changedPlan.description && (
              <p className={styles.itemDescription}>{changedPlan.description}</p>
            )}
            <RequirementReading
              plan={changedPlan}
              description={changedPlan.description}
              onPlace={onPlace}
            />
          </section>
        )}
        {impact && <p className={styles.hint}>{impact}</p>}
        {beingReview === 'due' && pending && (
          <p className={styles.hint} role="status">
            {t('reviewFollowUpDue')}
          </p>
        )}
        {automaticReview && !decision && run === currentDelivery && (
          <p className={styles.hint} role="status">
            {beingReview === 'sent'
              ? t('waitingForBeingToStart')
              : beingReview === 'pending'
                ? t('verificationRequestPending')
                : t('automaticReviewHint')}
          </p>
        )}
        <WorkDeliveryChecks
          key={run.resultId}
          item={item}
          run={run}
          summary={latestSummary}
          work={work}
          editable={pending}
          discuss={pending && !automaticReview && discuss}
          draftRework={
            (pending || canRetryArchive) && deliveryThread?.tasks.at(-1)?.status === 'done'
              ? (message, checks) => {
                  work.runs.appendReworkDraft(
                    deliveryThread.id,
                    message,
                    checks,
                    serializeComposerMarkdown,
                  );
                  draftRework(deliveryThread.id);
                }
              : undefined
          }
        >
          {canRetryArchive ? (
            <WorkButton
              variant="primary"
              icon="refresh"
              disabled={busy}
              onClick={() => void perform(() => work.items.retryArchive(item.id, run.resultId))}
            >
              {t('retryArchive')}
            </WorkButton>
          ) : automaticReview && !decision && acceptDelivery ? (
            <details>
              <summary className={styles.detailDisclosure}>{t('manualAcceptance')}</summary>
              {acceptDelivery}
            </details>
          ) : (
            acceptDelivery
          )}
        </WorkDeliveryChecks>
      </div>
    </section>
  );
}
