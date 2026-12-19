import { workFileTarget } from '../../shared/components/work-artifact-file';
import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { LocalFileAction, LocalFileLink } from '../../shared/components/local-file-link';
import { ChatMessageMarkdown } from '../../shared/components/markdown';
import { cleanContent } from '../../shared/lib/clean-content';
import type { PlaceTarget } from '../../shared/lib/navigation';
import { WorkIcon } from '../../shared/icons/work-icon';
import {
  workInputs,
  workReviewExecution,
  workVerdicts,
  type WorkItem,
  type WorkTaskDelivery,
} from '../../../shared/work/domain';
import type { WorkModel } from '../models/work';
import { WorkMaterialLink } from '../components/artifacts';
import styles from '../work.module.scss';
import detail from './goal-details.module.scss';

function GoalTaskDelivery({
  delivery,
  openArtifact,
  onPlace,
}: {
  delivery: WorkTaskDelivery;
  openArtifact: (url: string) => void;
  onPlace: (target: PlaceTarget) => void;
}) {
  const { files, artifacts, acceptance } = delivery;
  const summary = cleanContent(delivery.summary).trim();
  if (!files.length && !artifacts.length && !acceptance && !summary) return null;
  return (
    <div className={detail.taskDelivery}>
      {!!files.length && (
        <div className={detail.resultFiles}>
          <strong>{commonText('deliveredFiles')}</strong>
          <ul aria-label={commonText('deliveredFiles')}>
            {files.map((file) => (
              <li key={file.source || file.path}>
                <LocalFileLink {...workFileTarget(file)} listCard={{ name: file.name }} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {!!artifacts.length && (
        <div className={detail.resultFiles}>
          <strong>{t('taskMaterials')}</strong>
          <ul aria-label={t('taskMaterials')}>
            {artifacts.map((value) => (
              <li key={value}>
                <WorkMaterialLink value={value} openLink={openArtifact} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {acceptance && (
        <details className={detail.resultDetail}>
          <summary className={styles.detailDisclosure}>
            <WorkIcon name="task" width="14" height="14" />
            <span>{t('acceptanceDetails')}</span>
            <small data-accepted={acceptance.accepted || undefined}>
              {acceptance.accepted ? t('accepted') : t('unconfirmed')}
              {acceptance.deliveryVersion ? ' · v' + acceptance.deliveryVersion : ''}
            </small>
            <WorkIcon name="chevron-right" width="14" height="14" />
          </summary>
          <div className={`${styles.deliveryChecks} ${detail.resultDetailBody}`}>
            {acceptance.checks.length ? (
              <ol aria-label={t('reviewByCriterion')}>
                {acceptance.checks.map(({ criterion, review }, index) => (
                  <li key={index} data-verdict={review?.verdict}>
                    <div className={styles.reviewCriterion}>
                      <span>{criterion}</span>
                      <small>{review ? workVerdicts[review.verdict] : t('notRecorded')}</small>
                    </div>
                    {review && <p>{review.evidence}</p>}
                  </li>
                ))}
              </ol>
            ) : (
              <p className={styles.hint}>{t('noIndividualReviewsYet')}</p>
            )}
          </div>
        </details>
      )}
      {summary && (
        <details className={detail.resultDetail}>
          <summary className={styles.detailDisclosure}>
            <WorkIcon name="file" width="14" height="14" />
            <span>{t('runInstructions')}</span>
            <WorkIcon name="chevron-right" width="14" height="14" />
          </summary>
          <div className={detail.resultDetailBody}>
            <LocalFileAction.Provider value={undefined}>
              <ChatMessageMarkdown
                content={summary}
                className={styles.resultBody}
                onPlace={onPlace}
              />
            </LocalFileAction.Provider>
          </div>
        </details>
      )}
    </div>
  );
}

export function GoalDeliveries({
  work,
  goalTasks,
  openArtifact,
  onPlace,
}: {
  work: WorkModel;
  goalTasks: WorkItem[];
  onPlace: (target: PlaceTarget) => void;
  openArtifact: (url: string) => void;
}) {
  const deliveries = work.snapshot?.goalTaskDeliveries;
  const deliveredTasks = goalTasks.filter((item) => {
    const delivery = deliveries?.[item.id];
    return (
      delivery &&
      (delivery.summary.trim() ||
        delivery.files.length ||
        delivery.artifacts.length ||
        delivery.acceptance)
    );
  });
  if (!deliveredTasks.length) return null;
  return (
    <section className={detail.contentSection} aria-label={t('relatedResults')}>
      <h3>{t('relatedResults')}</h3>
      <ul className={detail.deliveries}>
        {deliveredTasks.map((item) => (
          <li key={item.id}>
            <details {...work.disclosure('goal-delivery:' + item.id)}>
              <summary title={item.title}>
                <WorkIcon name="file" width="16" height="16" />
                <span>
                  {item.title}
                  {workInputs(
                    item,
                    workReviewExecution(item)?.taskId,
                    work.snapshot?.items ?? [],
                  ).some((input) => input.changed) && <small> · {t('upstreamChanged')}</small>}
                </span>
                <WorkIcon name="chevron-right" width="14" height="14" />
              </summary>
              <GoalTaskDelivery
                delivery={deliveries![item.id]}
                onPlace={onPlace}
                openArtifact={openArtifact}
              />
            </details>
          </li>
        ))}
      </ul>
    </section>
  );
}
