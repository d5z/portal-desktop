import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { useEffect, useId, useMemo, useState } from 'react';
import { parsePatch } from 'diff';
import { workFileVersionKey } from '../../../shared/work/artifacts';
import type {
  WorkDeliveryFile,
  WorkExecutionVersion,
  WorkFileDiff,
  WorkItem,
} from '../../../shared/work/domain';
import { rasterPreviewExtension } from '../../../shared/files/local';
import { FileTypeIcon } from '../../shared/components/file-type-icon';
import { IconButton } from '../../shared/components/icon-button';
import { LocalFileLink } from '../../shared/components/local-file-link';
import { WorkIcon } from '../../shared/icons/work-icon';
import type { WorkModel } from '../models/work';
import { WorkPopover } from './picker';
import styles from '../work.module.scss';

type FileVersion = { run: WorkExecutionVersion; file: WorkDeliveryFile };

export function WorkFileHistory({
  work,
  item,
  directory,
}: {
  work: WorkModel;
  item: WorkItem;
  directory?: string;
}) {
  const disclosure = work.disclosure('task-file-history');
  const [open, setOpen] = useState(disclosure.open ?? false);
  const [selected, setSelected] = useState<string>();
  const files = useMemo(() => {
    const history = new Map<string, FileVersion[]>();
    for (const run of item.executions || []) {
      if (!run.deliveryVersion) continue;
      for (const file of run.files || []) {
        const key = workFileVersionKey(run, file.source);
        const versions = history.get(key);
        if (versions) versions.push({ run, file });
        else history.set(key, [{ run, file }]);
      }
    }
    return history;
  }, [item.executions]);
  if (!files.size) return null;
  const prefix = directory && directory.replaceAll('\\', '/').replace(/\/+$/, '') + '/';
  return (
    <details
      open={open}
      onToggle={(event) => {
        disclosure.onToggle(event);
        setOpen(event.currentTarget.open);
      }}
    >
      <summary className={styles.detailDisclosure}>
        <WorkIcon name="layers" width="14" height="14" />
        <span>
          {t('fileVersions')} <small>{t('fileCount', { size: files.size })}</small>
        </span>
        <WorkIcon name="chevron-right" width="14" height="14" />
      </summary>
      {open && (
        <ul className={styles.reviewFiles} aria-label={commonText('deliveredFiles')}>
          {[...files].map(([source, versions]) => {
            const path = source.replaceAll('\\', '/');
            const expanded = selected === source || (selected === undefined && files.size === 1);
            return (
              <FileVersions
                key={source}
                work={work}
                id={item.id}
                versions={versions}
                path={prefix && path.startsWith(prefix) ? path.slice(prefix.length) : path}
                expanded={expanded}
                toggle={() => setSelected(expanded ? '' : source)}
              />
            );
          })}
        </ul>
      )}
    </details>
  );
}

function FileVersions({
  work,
  id,
  versions,
  path,
  expanded,
  toggle,
}: {
  work: WorkModel;
  id: string;
  versions: FileVersion[];
  path: string;
  expanded: boolean;
  toggle: () => void;
}) {
  const panelId = useId();
  const [version, setVersion] = useState('');
  const [base, setBase] = useState<string>();
  const current = versions.find((entry) => entry.run.resultId === version) || versions.at(-1)!;
  const previewOnly =
    rasterPreviewExtension.test(path) || /\.(?:pdf|docx?|pptx?|xlsx?|od[stp]|rtf)$/i.test(path);
  const earlier = versions.slice(0, versions.indexOf(current));
  const from =
    base === ''
      ? undefined
      : earlier.find((entry) => entry.run.resultId === base) || earlier.at(-1);
  const change = !from
    ? t('added')
    : from.file.sha256 === current.file.sha256
      ? t('unchanged')
      : t('modified');
  const directory = /^(?:\/|[a-z]:\/)/i.test(path) ? '' : path.slice(0, path.lastIndexOf('/') + 1);
  return (
    <li>
      <button
        type="button"
        className={styles.reviewFileRow}
        aria-label={t('fileChange', { path, change })}
        title={path}
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={toggle}
      >
        <WorkIcon name="chevron-right" width="14" height="14" />
        <FileTypeIcon compact path={path} />
        <span className={styles.reviewPath}>
          <span>{directory}</span>
          <strong>{current.file.name}</strong>
        </span>
        <small data-file-change={!from ? 'added' : undefined}>{change}</small>
        <small>v{current.run.deliveryVersion}</small>
      </button>
      <div id={panelId} className={styles.fileDiff} hidden={!expanded}>
        {expanded && (
          <>
            <div
              className={styles.comparePair}
              role="group"
              aria-label={previewOnly ? t('fileVersions') : t('compareVersions')}
            >
              {versions.length === 1 ? (
                <span>{t('firstDelivery')}</span>
              ) : (
                <>
                  {!previewOnly && (
                    <>
                      {earlier.length ? (
                        <select
                          aria-label={t('compareAgainst')}
                          title={t('compareAgainst')}
                          value={from?.run.resultId || ''}
                          onChange={(event) => setBase(event.target.value)}
                        >
                          <option value="">{t('emptyFile')}</option>
                          {earlier.map(({ run }) => (
                            <option key={run.resultId} value={run.resultId}>
                              v{run.deliveryVersion}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span>{t('emptyFile')}</span>
                      )}
                      <span aria-hidden="true">→</span>
                    </>
                  )}
                  <select
                    aria-label={t('viewVersion')}
                    title={t('viewVersion')}
                    value={current.run.resultId}
                    onChange={(event) => {
                      setVersion(event.target.value);
                      setBase(undefined);
                    }}
                  >
                    {versions.map(({ run }) => (
                      <option key={run.resultId} value={run.resultId}>
                        v{run.deliveryVersion}
                      </option>
                    ))}
                  </select>
                </>
              )}
            </div>
            <VersionDiff
              key={JSON.stringify([from?.run.resultId, current.run.resultId])}
              work={work}
              id={id}
              current={current}
              from={previewOnly ? undefined : from}
              previewOnly={previewOnly}
            />
          </>
        )}
      </div>
    </li>
  );
}

function VersionDiff({
  work,
  id,
  current,
  from,
  previewOnly,
}: {
  work: WorkModel;
  id: string;
  current: FileVersion;
  from?: FileVersion;
  previewOnly: boolean;
}) {
  const [diff, setDiff] = useState<WorkFileDiff>();
  const [diffError, setDiffError] = useState('');
  const [copyError, setCopyError] = useState('');
  const [copyPath, setCopyPath] = useState('');
  const [saving, setSaving] = useState(false);
  const menuId = useId();
  const { resultId, deliveryVersion } = current.run;
  const { source } = current.file;
  const fromId = from?.run.resultId || null;
  useEffect(() => {
    if (previewOnly) return;
    let active = true;
    void work
      .workRequest<WorkFileDiff>('items/' + id + '/file-diff', 'POST', {
        source,
        resultId,
        from: fromId,
      })
      .then(
        (reply) => {
          if (active) setDiff(reply);
        },
        (failure) => {
          if (active) setDiffError(failure.message);
        },
      );
    return () => {
      active = false;
    };
  }, [work, id, resultId, fromId, source, previewOnly]);
  const copy = async () => {
    setSaving(true);
    setCopyError('');
    try {
      const reply = await work.workRequest<{ path: string }>('items/' + id + '/file-copy', 'POST', {
        source,
        resultId,
      });
      setCopyPath(reply.path);
    } catch (failure) {
      setCopyError((failure as Error).message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <div className={styles.reviewToolbar}>
        {diff && 'lines' in diff && (
          <span className={styles.diffStats}>
            <span title={t('linesAdded', { added: diff.added })}>+{diff.added}</span>
            <span title={t('linesRemoved', { removed: diff.removed })}>−{diff.removed}</span>
          </span>
        )}
        {previewOnly && (
          <LocalFileLink path={current.file.path} snapshotUrl={current.file.snapshotUrl}>
            {t('openVDeliveryversion', { deliveryVersion })}
          </LocalFileLink>
        )}
        <IconButton label={t('versionActions')} aria-haspopup="dialog" popoverTarget={menuId}>
          <WorkIcon name="more" width="14" height="14" />
        </IconButton>
        <WorkPopover
          id={menuId}
          label={t('versionActions')}
          className={`${styles.displayMenu} ${styles.versionMenu}`}
          onClick={(event) => {
            if ((event.target as Element).closest('button')) event.currentTarget.hidePopover();
          }}
        >
          {!previewOnly && (
            <LocalFileLink path={current.file.path} snapshotUrl={current.file.snapshotUrl}>
              {t('openVDeliveryversion', { deliveryVersion })}
            </LocalFileLink>
          )}
          {from && (
            <LocalFileLink path={from.file.path} snapshotUrl={from.file.snapshotUrl}>
              {t('openVDeliveryversion', { deliveryVersion: from.run.deliveryVersion })}
            </LocalFileLink>
          )}
          <button type="button" disabled={saving || !!copyPath} onClick={() => void copy()}>
            {t('saveVersionBesideOriginal')}
          </button>
        </WorkPopover>
      </div>
      {copyPath && (
        <p role="status">
          {t('savedAs')}{' '}
          <LocalFileLink path={copyPath}>{copyPath.split(/[/\\]/).at(-1)}</LocalFileLink>
        </p>
      )}
      {copyError && <p role="alert">{copyError}</p>}
      {!previewOnly &&
        (diffError ? (
          <p role="alert">{diffError}</p>
        ) : !diff ? (
          <p role="status">{t('loadingFileChanges')}</p>
        ) : 'message' in diff ? (
          <p role="status">{diff.message}</p>
        ) : diff.lines.length ? (
          <DiffLines lines={diff.lines} />
        ) : (
          <p role="status">{t('thisFileIsEmpty')}</p>
        ))}
    </>
  );
}

const previewLines = 16;

function DiffLines({ lines }: { lines: string[] }) {
  const hunks = useMemo(() => parsePatch(lines.join('\n') + '\n')[0].hunks, [lines]);
  const [index, setIndex] = useState(0);
  const [limit, setLimit] = useState(previewLines);
  const hunk = hunks[index];
  const rows = useMemo(() => {
    let oldLine = hunk.oldStart;
    let newLine = hunk.newStart;
    return hunk.lines.flatMap((line, i) => {
      const mark = line[0];
      if (mark === '\\') return [];
      return [
        {
          mark,
          before: mark === '+' ? undefined : oldLine++,
          after: mark === '-' ? undefined : newLine++,
          text: line.slice(1),
          noNewline: hunk.lines[i + 1]?.startsWith('\\'),
        },
      ];
    });
  }, [hunk]);
  const go = (next: number) => {
    setIndex(next);
    setLimit(previewLines);
  };
  return (
    <div className={styles.diffLines} role="region" aria-label={t('fileChanges')}>
      <div className={styles.hunkBar}>
        <span title={t('originalLineNumber')}>{t('old')}</span>
        <span title={t('selectedVersionLineNumber')}>{t('new')}</span>
        <div>
          <span>
            {hunks.length > 1
              ? t('changePosition', { value: index + 1, length: hunks.length })
              : t('lineByLineChanges')}
          </span>
          {hunks.length > 1 && (
            <>
              <IconButton
                label={t('previousChange')}
                disabled={!index}
                onClick={() => go(index - 1)}
              >
                <WorkIcon name="chevron-left" width="14" height="14" />
              </IconButton>
              <IconButton
                label={t('nextChange')}
                disabled={index === hunks.length - 1}
                onClick={() => go(index + 1)}
              >
                <WorkIcon name="chevron-right" width="14" height="14" />
              </IconButton>
            </>
          )}
        </div>
      </div>
      {rows.slice(0, limit).map((row, i) => (
        <div key={i} data-change={row.mark} className={styles.diffRow}>
          <span className={styles.lineNumber}>{row.before}</span>
          <span className={styles.lineNumber}>{row.after}</span>
          <span className={styles.lineSign}>{row.mark}</span>
          <code>
            {row.text}
            {row.noNewline && <small>{t('noNewlineAtEndOfFile')}</small>}
          </code>
        </div>
      ))}
      {rows.length > previewLines && (
        <div className={styles.diffPaging}>
          {limit < rows.length && (
            <button type="button" onClick={() => setLimit(limit + 100)}>
              {t('moreLines', { value: Math.min(rows.length - limit, 100) })}
            </button>
          )}
          {limit > previewLines && (
            <button type="button" onClick={() => setLimit(previewLines)}>
              {commonText('collapse')}
            </button>
          )}
          <small>
            {t('lineCount', { value: Math.min(limit, rows.length), length: rows.length })}
          </small>
        </div>
      )}
    </div>
  );
}
