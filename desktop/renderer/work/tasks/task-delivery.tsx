import { WorkRunPolicyDetails } from '../../shared/components/work-run-policy-details';
import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { useState, type ReactNode } from 'react';
import * as Collapsible from '@radix-ui/react-collapsible';
import { IconButton } from '../../shared/components/icon-button';
import { WorkArtifactFile } from '../../shared/components/work-artifact-file';
import { WorkExecutorMark } from '../sessions/executor-mark';
import { taskDateTime } from './task-execution';
import { workStatus } from '../../../shared/work/view';
import { WorkIcon } from '../../shared/icons/work-icon';
import {
  workVerdicts,
  type WorkCriterionReview,
  type WorkExecutionVersion,
  type WorkItem,
} from '../../../shared/work/domain';
import type { WorkModel } from '../models/work';
import { reworkDraft } from '../models/rework-context';
import { WorkButton } from '../components/controls';
import { WorkCriterion } from '../components/description';
import styles from '../work.module.scss';
import detailStyles from '../components/item-details.module.scss';

export function WorkDeliveryChecks({
  item,
  run,
  summary = '',
  editable,
  work,
  draftRework,
  discuss,
  children,
}: {
  item: WorkItem;
  run: WorkExecutionVersion;
  summary?: string;
  editable: boolean;
  work: WorkModel;
  draftRework?: (message: string) => void;
  discuss?: ReactNode;
  children?: ReactNode;
}) {
  const draft = editable ? work.items.reviewDrafts.get(run.resultId) : undefined;
  const setDraft = (review?: WorkCriterionReview) => {
    if (review) work.items.reviewDrafts.set(run.resultId, review);
    else work.items.reviewDrafts.delete(run.resultId);
    work.changed();
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const criteria = item.planHistory?.find(
    (plan) => plan.version === run.planVersion,
  )?.acceptanceCriteria;
  const returned =
    run.reviews?.filter((row) => row.verdict === 'fail').sort((a, b) => a.index - b.index) || [];
  const canRework = editable && !!draftRework;
  const actions = !draft && (children || canRework) && (
    <div className={styles.reviewActions} role="group" aria-label={t('taskActions')}>
      {discuss}
      {canRework && (
        <WorkButton
          variant={returned.length ? 'primary' : 'secondary'}
          disabled={busy}
          title={t('draftFeedbackHint')}
          onClick={() =>
            draftRework(
              reworkDraft(
                item,
                run,
                summary,
                returned.map((row) => `- ${criteria?.[row.index]}\n  ${row.evidence}`).join('\n\n'),
                work.results.entries,
              ),
            )
          }
        >
          {returned.length ? t('draftFeedback', { length: returned.length }) : t('requestChanges')}
        </WorkButton>
      )}
      {children}
    </div>
  );
  if (!run.deliveryVersion || !criteria?.length || (!editable && !run.reviews?.length))
    return actions;
  const section = (editable ? 'review:' : 'review-history:') + run.resultId;
  return (
    <section className={styles.deliveryChecks} aria-label={t('reviewByCriterion')}>
      <Collapsible.Root asChild {...work.collapsible(section, editable)}>
        <div>
          <h4 className={detailStyles.sectionToggle}>
            <Collapsible.Trigger type="button">
              {t('reviewByCriterion')}
              <small>
                {t('passedCount', {
                  value: run.reviews?.filter((row) => row.verdict === 'pass').length || 0,
                  length: criteria.length,
                })}
              </small>
              <WorkIcon name="chevron-right" width="14" height="14" />
            </Collapsible.Trigger>
          </h4>
          <Collapsible.Content>
            {editable && run.planVersion !== item.planHistory?.at(-1)?.version && (
              <small>
                {t('requirementsChanged', {
                  planVersion: run.planVersion,
                  version: item.planHistory?.at(-1)?.version,
                })}
              </small>
            )}
            <ol>
              {criteria.map((criterion, index) => {
                const review = run.reviews?.find((row) => row.index === index);
                return (
                  <li key={index} data-verdict={review?.verdict}>
                    <div className={styles.reviewCriterion}>
                      <WorkCriterion value={criterion} index={index} />
                      {editable ? (
                        <WorkButton
                          compact
                          disabled={busy}
                          aria-expanded={draft?.index === index}
                          onClick={() => {
                            setError('');
                            setDraft(
                              draft?.index === index
                                ? undefined
                                : review || { index, verdict: 'unverified', evidence: '' },
                            );
                          }}
                        >
                          {review ? workVerdicts[review.verdict] : t('recordVerdict')}
                          <WorkIcon name="chevron-down" width="12" height="12" />
                        </WorkButton>
                      ) : (
                        <small>{review ? workVerdicts[review.verdict] : t('notRecorded')}</small>
                      )}
                    </div>
                    {draft?.index === index && editable ? (
                      <form
                        onSubmit={async (e) => {
                          e.preventDefault();
                          setBusy(true);
                          setError('');
                          try {
                            await work.workRequest(`items/${item.id}/criteria`, 'POST', {
                              ...draft,
                              resultId: run.resultId,
                              planVersion: run.planVersion,
                            });
                            await work.refresh({ changed: true });
                            if (work.items.reviewDrafts.get(run.resultId) === draft) setDraft();
                          } catch (failure) {
                            setError((failure as Error).message);
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        <label>
                          {t('verdict')}
                          <select
                            aria-label={t('verdict')}
                            disabled={busy}
                            value={draft.verdict}
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                verdict: e.target.value as WorkCriterionReview['verdict'],
                              })
                            }
                          >
                            {Object.entries(workVerdicts).map(([key, label]) => (
                              <option key={key} value={key}>
                                {label}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          {t('evidence')}
                          <textarea
                            maxLength={2000}
                            rows={2}
                            required
                            readOnly={busy}
                            value={draft.evidence}
                            onChange={(e) => setDraft({ ...draft, evidence: e.target.value })}
                          />
                        </label>
                        {error && <p role="alert">{error}</p>}
                        <div className={styles.reviewActions}>
                          <WorkButton disabled={busy} onClick={() => setDraft(undefined)}>
                            {commonText('cancel')}
                          </WorkButton>
                          <WorkButton
                            type="submit"
                            variant="primary"
                            disabled={busy || !draft.evidence.trim()}
                            aria-busy={busy || undefined}
                          >
                            {t('saveVerdict')}
                          </WorkButton>
                        </div>
                      </form>
                    ) : (
                      review && <p>{review.evidence}</p>
                    )}
                  </li>
                );
              })}
            </ol>
          </Collapsible.Content>
        </div>
      </Collapsible.Root>
      {editable &&
        !(canRework && returned.length) &&
        run.reviews?.some((row) => row.verdict !== 'pass') && (
          <small>{t('reviewBeforeAcceptance')}</small>
        )}
      {actions}
    </section>
  );
}

export function WorkDeliveryRow({
  run,
  review,
  accepted,
  open,
  lead,
  current,
  historical = true,
  children,
}: {
  run: WorkExecutionVersion;
  review: boolean;
  accepted?: boolean;
  open?: () => void;
  lead?: string;
  current?: boolean;
  historical?: boolean;
  children?: ReactNode;
}) {
  const Files = !current && (run.files?.length || 0) > 1 ? 'details' : 'div';
  const state = accepted
    ? t('accepted')
    : run.status === 'done' && run.deliveryVersion
      ? t('delivered')
      : workStatus[run.status];
  const title = run.deliveryVersion
    ? t('deliveryVersion', { deliveryVersion: run.deliveryVersion })
    : run.progressOnly
      ? t('progressOnly')
      : run.noOutput
        ? t('noFinalOutput')
        : run.needsInput
          ? t('requestedDetails')
          : review
            ? t('reviewResult')
            : t('runResult');
  const versions = [
    run.goalRevision && t('goalVVersion', { version: run.goalRevision.version }),
    run.planVersion && t('requirementsVersion', { planVersion: run.planVersion }),
  ]
    .filter(Boolean)
    .join(' · ');
  const time = (
    <time dateTime={new Date(run.at).toISOString()} title={versions}>
      {taskDateTime(run.at)}
    </time>
  );
  return (
    <div
      className={styles.deliveryReceipt}
      data-current-delivery={current || undefined}
      data-delivery-result={run.resultId}
      tabIndex={-1}
    >
      {current ? (
        <header className={detailStyles.deliveryTitle}>
          <h3>
            <strong>{title}</strong>
          </h3>
          {accepted && (
            <span className={detailStyles.accepted}>
              <WorkIcon name="check" width="12" height="12" />
              {t('accepted')}
            </span>
          )}
          {time}
          {open && (
            <button
              type="button"
              className={detailStyles.textAction}
              aria-label={t('viewRunHistory')}
              onClick={open}
            >
              <WorkIcon name="open" width="14" height="14" />
              {t('runHistory')}
            </button>
          )}
        </header>
      ) : (
        <div className={styles.deliveryHeading}>
          <WorkExecutorMark executor={run.executor} />
          <div>
            <strong>{title}</strong>
            <span className={styles.deliveryMeta}>
              {versions && <span>{versions} · </span>}
              <span>{state} · </span>
              {time}
            </span>
          </div>
          {open && (
            <IconButton className={styles.deliveryOpen} label={t('viewRunHistory')} onClick={open}>
              <WorkIcon name="chevron-right" width="14" height="14" />
            </IconButton>
          )}
        </div>
      )}
      {run.runPolicy && <WorkRunPolicyDetails policy={run.runPolicy} />}
      {lead && <p className={detailStyles.resultLead}>{lead}</p>}
      {!!run.files?.length && (
        <Files>
          {Files === 'details' && (
            <summary className={styles.detailDisclosure}>
              <WorkIcon name="file" width="14" height="14" />
              <span>
                {commonText('deliveredFiles')} <small>{run.files.length}</small>
              </span>
              <WorkIcon name="chevron-right" width="14" height="14" />
            </summary>
          )}
          <ul className={styles.deliveryFiles}>
            {run.files.map((file) => (
              <li key={file.source}>
                <WorkArtifactFile file={file} historical={historical} />
              </li>
            ))}
          </ul>
        </Files>
      )}
      {children}
    </div>
  );
}
