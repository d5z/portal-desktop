import { t } from '../../locales/work';
import { useMemo, type ReactNode } from 'react';
import {
  beingReviewState,
  workInputs,
  workAcceptanceNotice,
  type WorkItem,
  type WorkExecutionVersion,
} from '../../../shared/work/domain';
import type { WorkModel } from '../models/work';
import { WorkIcon } from '../../shared/icons/work-icon';
import { WorkButton } from '../components/controls';
import { LocalFileAction } from '../../shared/components/local-file-link';
import { ChatMessageMarkdown } from '../../shared/components/markdown';
import { deliveryText } from '../hooks/use-delivery-summary';
import type { PlaceTarget } from '../../shared/lib/navigation';
import { WorkDeliveryChecks, WorkDeliveryRow } from './task-delivery';
import { RequirementReading } from './task-requirements';
import type { WorkTaskOperation } from './types';
import styles from '../work.module.scss';
import detailStyles from '../components/item-details.module.scss';

export function WorkTaskReview({
  work,
  item,
  run,
  currentDelivery,
  accepted,
  pending,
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
  automaticReview: boolean;
  latestSummary: string;
  summaryNotice?: string;
  onPlace: (target: PlaceTarget) => void;
  draftRework: (threadId: string, message: string) => void;
  discuss: ReactNode;
}) {
  const deliveryThread = work.threads.find((thread) =>
    thread.tasks.some((task) => task.id === run.taskId),
  );
  const beingReview = beingReviewState(item);
  const inputs = workInputs(item, run.taskId, work.snapshot?.items ?? []);
  const impact = pending && workAcceptanceNotice(item.id, work.snapshot?.items ?? []);
  const currentPlan = item.planHistory?.at(-1);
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
      disabled={busy || run.reviews?.some((check) => check.verdict !== 'pass')}
      onClick={() =>
        void perform(() =>
          work.acceptDelivery(
            item.id,
            run.resultId,
            currentPlan?.version ?? 1,
            changedPlan ? (run.planVersion ?? 1) : undefined,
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
          <section aria-label={t('usedDeliveries')}>
            <h4>{t('usedDeliveries')}</h4>
            {inputs.map((input) => (
              <div key={input.itemId}>
                {work.snapshot?.items?.some((row) => row.id === input.itemId) ? (
                  <WorkButton onClick={() => work.openDelivery(input.itemId, input.resultId)}>
                    {input.title} · v{input.deliveryVersion}
                  </WorkButton>
                ) : (
                  <span>
                    {input.title} · v{input.deliveryVersion}
                  </span>
                )}
                {input.changed && (
                  <p role="status" className={styles.hint}>
                    {t('upstreamChanged')}
                  </p>
                )}
              </div>
            ))}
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
        {automaticReview && run === currentDelivery && (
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
            deliveryThread?.tasks.at(-1)?.status === 'done'
              ? (message) => draftRework(deliveryThread.id, message)
              : undefined
          }
        >
          {automaticReview && acceptDelivery ? (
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
