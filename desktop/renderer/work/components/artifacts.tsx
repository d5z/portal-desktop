import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { localized, localeTag } from '../../../shared/i18n';
import { useState, type FormEvent } from 'react';
import type { WorkArtifactSource, WorkProject } from '../../../shared/work/types';
import { pendingDelivery, workArtifactFolders } from '../../../shared/work/artifacts';
import { WorkIcon } from '../../shared/icons/work-icon';
import { LocalFileDirectory } from '../../shared/components/local-file-link';
import material from './materials.module.scss';
import {
  workLatestDelivery,
  workAcceptedDelivery,
  workDirectoryKey,
  workReviewExecution,
  type WorkItem,
} from '../../../shared/work/domain';
import { WorkArtifactFile } from '../../shared/components/work-artifact-file';
import type { WorkModel } from '../models/work';
import styles from '../work.module.scss';

const deliveryTime = localized(
  () =>
    new Intl.DateTimeFormat(localeTag, {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }),
);

function materialName(value: string) {
  const url = URL.parse(value);
  if (url?.protocol !== 'https:') return { label: value.split(/[\\/]/).at(-1) || value };
  const host = url.hostname.replace(/^www\./, '');
  const part = url.pathname.split('/').filter(Boolean).at(-1);
  if (!part) return { label: host, url };
  let label: string;
  try {
    label = decodeURIComponent(part);
  } catch {
    label = part;
  }
  return { label, host, url };
}

export function WorkMaterialLink({
  value,
  openLink,
}: {
  value: string;
  openLink: (url: string) => void;
}) {
  const { label, host, url } = materialName(value);
  return url ? (
    <button className={material.link} type="button" title={value} onClick={() => openLink(value)}>
      <span className={material.linkIcon}>
        <WorkIcon name="link" width="20" height="20" />
      </span>
      <span className={material.linkLabel}>
        <span className={material.name}>{label}</span>
        {host && <span className={material.host}>{host}</span>}
      </span>
      <span className={material.openIcon}>
        <WorkIcon name="open" width="14" height="14" />
      </span>
    </button>
  ) : (
    <WorkArtifactFile file={{ path: value, name: label }} showIndicator={false} />
  );
}

export function WorkTaskMaterials({
  item,
  openLink,
}: {
  item: WorkItem;
  openLink: (url: string) => void;
}) {
  if (!item.artifacts.length) return null;
  return (
    <section
      className={material.task}
      aria-labelledby="task-materials-heading"
      data-task-content="materials"
    >
      <h3 id="task-materials-heading" className={material.title}>
        {t('relatedMaterials')}
      </h3>
      <ul className={material.list}>
        {item.artifacts.map((value) => (
          <li key={value} className={material.row}>
            <WorkMaterialLink value={value} openLink={openLink} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function focusArtifactSource(element: HTMLDivElement | null) {
  element?.focus();
}

export function WorkMaterialEditor({
  item,
  work,
  close,
  back,
}: {
  item: WorkItem;
  work: WorkModel;
  close: () => void;
  back: () => void;
}) {
  const value = work.items.taskTextDrafts.get(item.id)?.link || '';
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [checked, setChecked] = useState<WorkArtifactSource>();
  const link = /^https?:/i.test(value.trim());
  const { directory, projectDirectory } =
    checked ||
    workArtifactFolders(
      item,
      { tasks: work.snapshot?.tasks || [], projects: work.projects },
      work.results.entries,
    );
  const different =
    directory &&
    projectDirectory &&
    workDirectoryKey(directory) !== workDirectoryKey(projectDirectory);
  function setValue(link: string) {
    setError('');
    work.items.taskTextDrafts.set(item.id, { ...work.items.taskTextDrafts.get(item.id), link });
    work.changed();
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || !value.trim()) return;
    const endpoint = work.endpoint;
    setSaving(true);
    setError('');
    try {
      const base = 'items/' + item.id;
      if (!link && !checked) {
        const source = await work.workRequest<WorkArtifactSource>(
          base + '/artifact-source',
          'POST',
          {
            value: value.trim(),
          },
        );
        if (endpoint === work.endpoint) setChecked(source);
        return;
      }
      await work.workRequest(base + '/artifacts', 'POST', {
        value: value.trim(),
        confirmed: checked,
      });
      if (endpoint !== work.endpoint) return;
      setValue('');
      await work.refresh({ changed: true });
      close();
    } catch (failure) {
      if (endpoint === work.endpoint) {
        setChecked(undefined);
        setError((failure as Error).message);
      }
    } finally {
      setSaving(false);
    }
  }
  return (
    <form className={material.form} onSubmit={save}>
      {checked ? (
        <div className={material.fileSource} role="status" tabIndex={-1} ref={focusArtifactSource}>
          {t('artifactSource')}
          <bdi dir="ltr">{checked.source}</bdi>
        </div>
      ) : (
        <label>
          {t('artifactLinkOrPath')}
          <input
            className={styles.textField}
            aria-label={t('artifactLinkOrPath')}
            placeholder={t('artifactPathPlaceholder')}
            autoFocus
            required
            readOnly={saving}
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
        </label>
      )}
      {!link && (
        <div className={material.folders}>
          {different && <strong>{t('artifactFolderMismatch')}</strong>}
          {directory ? (
            <>
              {t('workingFolder')}
              <bdi dir="ltr">{directory}</bdi>
            </>
          ) : (
            t('artifactNeedsFolder')
          )}
          {different && (
            <>
              {t('projectFolder')}
              <bdi dir="ltr">{projectDirectory}</bdi>
            </>
          )}
          {!checked && pendingDelivery(item)?.deliveryDirectory && t('deliveryPathHint')}
        </div>
      )}
      {error && (
        <p className={material.alert} role="alert">
          {error}
        </p>
      )}
      <div className={material.actions}>
        <button
          type="button"
          disabled={saving}
          onClick={checked ? () => setChecked(undefined) : back}
        >
          {checked ? commonText('cancel') : t('back')}
        </button>
        <button type="submit" disabled={saving || !value.trim()}>
          {checked ? t('confirmArtifact') : link ? t('addArtifact') : t('checkArtifactSource')}
        </button>
      </div>
    </form>
  );
}

export function WorkProjectMaterials({
  project,
  items,
  work,
  openLink,
  openTask,
  directory,
}: {
  project: WorkProject;
  items: WorkItem[];
  work: WorkModel;
  openLink: (url: string) => void;
  directory?: string;
  openTask: (item: WorkItem, opener: HTMLButtonElement) => void;
}) {
  const [disclosure] = useState(() => work.disclosure('project-materials:' + project.id));
  const [open, setOpen] = useState(disclosure.open ?? false);
  const references = items.flatMap((owner) => owner.artifacts.map((value) => ({ owner, value })));
  const deliveries = items
    .flatMap((owner) => {
      const accepted = workAcceptedDelivery(owner);
      const pending = owner.stage === 'review' && workReviewExecution(owner);
      return (owner.executions || [])
        .filter((run) => run.deliveryVersion)
        .map((run) => ({ owner, run, accepted: run === accepted, pending: run === pending }));
    })
    .sort((left, right) => right.run.at - left.run.at);
  if (!references.length && !deliveries.length) return null;

  return (
    <LocalFileDirectory.Provider value={directory}>
      <section className={material.project} aria-label={t('projectMaterialsAndResults')}>
        <details
          open={open}
          onToggle={(event) => {
            setOpen(event.currentTarget.open);
            disclosure.onToggle(event);
          }}
        >
          <summary className={material.projectToggle}>
            <WorkIcon name="file" width="14" height="14" />
            {t('projectMaterialsAndResults')}
            <WorkIcon name="chevron-right" width="14" height="14" />
          </summary>
          <div className={material.projectBody}>
            {!!references.length && (
              <section aria-label={t('taskMaterials')}>
                <h3 className={material.sectionLabel}>{t('taskMaterials')}</h3>
                <ul className={material.list}>
                  {references.map(({ owner, value }) => (
                    <li key={JSON.stringify([owner.id, value])} className={material.row}>
                      <WorkMaterialLink value={value} openLink={openLink} />
                      <button
                        className={`${material.source} ${material.sourceTask}`}
                        type="button"
                        title={owner.title}
                        aria-label={t('viewSourceTaskTitle', { title: owner.title })}
                        onClick={(event) => openTask(owner, event.currentTarget)}
                      >
                        <span>{owner.title}</span>
                        <WorkIcon name="move" width="14" height="14" />
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {!!deliveries.length && (
              <section aria-label={t('deliverables')}>
                <h3 className={material.sectionLabel}>{t('deliverables')}</h3>
                <ul className={material.list}>
                  {deliveries.map(({ owner, run, pending, accepted }) => (
                    <li className={material.delivery} key={run.resultId}>
                      <div className={material.projectSummary}>
                        <button
                          className={material.source}
                          type="button"
                          title={owner.title}
                          aria-label={t('viewDeliveryVersion', {
                            title: owner.title,
                            deliveryVersion: run.deliveryVersion,
                          })}
                          onClick={() => work.openDelivery(owner.id, run.resultId)}
                        >
                          <span>{owner.title}</span>
                        </button>
                        <span className={material.meta}>
                          <span>v{run.deliveryVersion}</span>
                          <time dateTime={new Date(run.at).toISOString()}>
                            {deliveryTime().format(run.at)}
                          </time>
                          {accepted ? (
                            <span className={material.deliveryState} data-accepted>
                              {t('adopted')}
                            </span>
                          ) : pending ? (
                            <span className={material.deliveryState}>{t('awaitingReview')}</span>
                          ) : null}
                        </span>
                      </div>
                      {!!run.files?.length && (
                        <div className={material.deliveryFiles}>
                          {run.files.map((file) => (
                            <WorkArtifactFile
                              key={file.source || file.path}
                              file={file}
                              historical={run !== workLatestDelivery(owner)}
                            />
                          ))}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        </details>
      </section>
    </LocalFileDirectory.Provider>
  );
}
