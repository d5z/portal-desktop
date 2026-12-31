import { workResultFileUrl } from '../../../shared/work/location';
import { BeingReceipt } from './being-notification';
import { workFileTarget } from '../../shared/components/work-artifact-file';
import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { t as workText } from '../../../shared/locales/work';
import { localized, localeTag } from '../../../shared/i18n';
import {
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { marked } from 'marked';
import {
  workAwaitingContinuation,
  workDirectoryKey,
  workLatestDelivery,
  workReviewExecution,
  workReviewing,
  workTitleFromMessage,
  type WorkDeliveryFile,
  type WorkRecentArtifact,
  type WorkResult,
} from '../../../shared/work/domain';
import { localFileReference, resolveLocalFilePath } from '../../../shared/files/local';
import { lexFileMarkdown } from '../../../shared/files/markdown';
import { compareWorkResults, isRecentWorkArtifact } from '../../../shared/work/view';
import { EmptyResults } from '../../shared/components/empty-results';
import { SegmentedTabs } from '../../shared/components/segmented-tabs';
import {
  LocalFileAction,
  LocalFileDirectory,
  LocalFileLink,
} from '../../shared/components/local-file-link';
import {
  ChatMessageMarkdown,
  markdownText,
  WorkResultFiles,
} from '../../shared/components/markdown';
import { cleanContent } from '../../shared/lib/clean-content';
import type { PlaceTarget } from '../../shared/lib/navigation';
import { WorkIcon } from '../../shared/icons/work-icon';
import { Icon } from '../../shared/icons/icon';
import type { WorkModel } from '../models/work';
import { WorkMaterialLink } from './artifacts';
import { WorkButton, WorkIconButton } from './controls';
import type { WorkTaskMenuAction, WorkTaskMenuProps } from '../tasks/task-row';
import { WorkFilterButton, WorkFilterMenu, useWorkFilterMenu } from './filter-menu';
import { FileThumbnail } from '../../shared/components/file-thumbnail';
import fileStyles from '../../shared/components/file-thumbnail.module.scss';
import styles from '../work.module.scss';
import toolbar from '../tasks/task-toolbar.module.scss';

type ResultFile = WorkRecentArtifact['file'] & Partial<Pick<WorkDeliveryFile, 'bytes'>>;
type ResultRow = Pick<
  WorkResult,
  'id' | 'at' | 'title' | 'taskId' | 'workItemId' | 'deliveryVersion'
> & {
  result?: WorkResult;
  files: Map<string, ResultFile>;
};
type ResultFilterKey = 'task' | 'project' | 'session' | 'extension' | 'days';

const resultTime = localized(
  () =>
    new Intl.DateTimeFormat(localeTag, {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }),
);
const fileExtension = (name: string) => name.split('.').at(-1)!.toLowerCase();
const fileKey = (path: string) => path.replaceAll('\\', '/').replace(/\/\.(?=\/)/g, '');
const placeholderSummary = /^(?:results?|结果|成果|执行结束|执行完成)[。.:：]?$/i;
const resultLayoutPreference = 'beings:work-results-layout';
const resultLayouts = localized(
  () =>
    [
      {
        value: 'grid',
        label: <Icon name="lucide-layout-grid" />,
        ariaLabel: t('thumbnailView'),
        title: t('thumbnailView'),
      },
      {
        value: 'list',
        label: <Icon name="lucide-list" />,
        ariaLabel: t('listView'),
        title: t('listView'),
      },
    ] as const,
);

export function workResultRows(work: WorkModel, scopeProjectId?: string) {
  const items = work.snapshot?.items || [];
  const owners = new Map(items.map((item) => [item.id, item]));
  const projects = new Map(work.projects.map((row) => [row.id, row]));
  const sessions = new Map(
    work.threads.flatMap((thread) => thread.tasks.map((row) => [row.id, thread] as const)),
  );
  const executions = new Map(
    items.flatMap((item) =>
      (item.executions || []).map((run) => [run.resultId, { item, run }] as const),
    ),
  );
  const ownersBySession = new Map(
    items.flatMap((item) => item.runIds.map((id) => [id, item] as const)),
  );
  const entries = new Map<string, ResultRow>(
    work.results.entries.map((result) => [
      result.id,
      {
        ...result,
        result,
        files: new Map(),
      },
    ]),
  );
  // Keep file-only entries from the recent index until their ledger page is loaded.
  for (const artifact of work.snapshot?.recentArtifacts || []) {
    let entry = entries.get(artifact.resultId);
    if (!entry) {
      entry = { ...artifact, id: artifact.resultId, files: new Map() };
      entries.set(entry.id, entry);
    }
    const key = artifact.file.source || artifact.file.path;
    if (!entry.files.has(key)) entry.files.set(key, artifact.file);
  }
  const rows = [...entries.values()].sort(compareWorkResults).flatMap((entry) => {
    const execution = executions.get(entry.id);
    const status = entry.result?.status ?? execution?.run.status;
    const receipt = execution?.run ?? entry.result;
    const manifest = entry.result?.files ?? execution?.run.files;
    const partial = status === 'timeout' && !!manifest?.length;
    if (
      receipt?.deliveryError ||
      workAwaitingContinuation(receipt) ||
      (status && status !== 'done' && !partial)
    )
      return [];
    const source = sessions.get(entry.taskId);
    const root = source?.tasks.find((row) => row.id === source.id);
    const owner =
      execution?.item ??
      owners.get(entry.workItemId || '') ??
      ownersBySession.get(source?.id || entry.taskId);
    const projectId = owner?.projectId ?? root?.projectId ?? '';
    if (scopeProjectId && projectId !== scopeProjectId) return [];
    const deliveryVersion = entry.deliveryVersion ?? execution?.run.deliveryVersion;
    const latestDelivery = workLatestDelivery(owner);
    const historical =
      !!latestDelivery && !!execution?.run.deliveryVersion && latestDelivery.resultId !== entry.id;
    const project = projects.get(projectId);
    const directory =
      entry.result?.workdir || root?.workdir || owner?.workspace?.directory || project?.directory;
    if (manifest) {
      // A partial recent index must never add files to a loaded manifest or renumber its URLs.
      entry.files.clear();
      manifest.forEach((file, index) => {
        entry.files.set(
          file.source || file.path,
          entry.result?.files ? { ...file, snapshotUrl: workResultFileUrl(entry.id, index) } : file,
        );
      });
    } else if (entry.result?.summary && deliveryVersion === undefined && !entry.files.size) {
      // Legacy summaries can be the only remaining record of a file.
      marked.walkTokens(lexFileMarkdown(cleanContent(entry.result.summary)), (token) => {
        if (token.type !== 'link') return;
        const reference = localFileReference(token.href, true);
        if (!reference || !isRecentWorkArtifact(reference)) return;
        const path = resolveLocalFilePath(reference, directory);
        if (
          (!directory && path === reference && !/^(?:[\\/]|[a-z]:[\\/]|~\/)/i.test(path)) ||
          entry.files.has(fileKey(path))
        )
          return;
        entry.files.set(fileKey(path), { path, name: path.split(/[\\/]/).at(-1)! });
      });
    }
    const title = entry.title.split('\n', 1)[0].trim() || owner?.title || t('results');
    const sourceName =
      root && (workTitleFromMessage(root.brief || root.userMessage || '') || t('runSessions'));
    return [
      {
        ...entry,
        files: [...entry.files.values()],
        owner,
        source,
        root,
        projectId,
        projectName: project?.name,
        title,
        sourceName,
        partial,
        historical: partial || historical,
        canOpenDelivery: !!execution && !partial,
        directory,
        deliveryVersion,
      },
    ];
  });
  return { rows, executions };
}

type DisplayResult = ReturnType<typeof workResultRows>['rows'][number];

export function workResultLinks(delivery?: DisplayResult) {
  const sources = new Map<string, ResultFile>();
  for (const file of delivery?.files ?? []) {
    if (file.source) sources.set(file.source, file);
  }
  if (!sources.size) return;
  const { workdir, archivedWorkdir } = delivery?.result ?? {};
  const previous = archivedWorkdir && workDirectoryKey(archivedWorkdir);
  function lookup(path: string) {
    return (
      sources.get(path) ??
      (/^[a-z]:\//i.test(path) ? sources.get(path.replaceAll('/', '\\')) : undefined)
    );
  }
  return {
    fileForLink(path: string) {
      const direct = lookup(path);
      // Absolute links in old replies can still use the pre-migration project root.
      if (
        !direct &&
        previous &&
        workdir &&
        path[previous.length] === '/' &&
        workDirectoryKey(path.slice(0, previous.length)) === previous
      )
        return lookup(fileKey(workdir).replace(/\/+$/, '') + path.slice(previous.length));
      return direct;
    },
    // The main process resolves aliases at preview time. Never fold case or match by basename.
    snapshotForSource: (source: string) => sources.get(source)?.snapshotUrl,
  };
}

export function WorkResultBody({
  delivery,
  ...props
}: {
  delivery?: DisplayResult;
  content: string;
  className: string;
  onPlace: (target: PlaceTarget) => void;
}) {
  const preview = useContext(LocalFileAction);
  return (
    <LocalFileAction.Provider value={delivery?.historical ? undefined : preview}>
      <WorkResultFiles.Provider value={workResultLinks(delivery)}>
        <ChatMessageMarkdown {...props} />
      </WorkResultFiles.Provider>
    </LocalFileAction.Provider>
  );
}

export function WorkResultsPanel({
  work,
  scopeProjectId,
  host,
  searchResult,
  clearSearchResult,
  openPlace,
  openArtifact,
  sendResult,
  menu,
  reveal,
  reportError,
}: {
  work: WorkModel;
  scopeProjectId?: string;
  host?: HTMLDivElement | null;
  searchResult?: { id: string; filePath?: string };
  clearSearchResult: () => void;
  openPlace: (target: PlaceTarget) => void;
  openArtifact: (url: string) => void;
  sendResult: (result: WorkResult, title: string) => Promise<unknown>;
  menu: (label: string, title: string, actions: () => WorkTaskMenuAction[]) => WorkTaskMenuProps;
  reveal: (path: string) => void;
  reportError: (error: unknown) => void;
}) {
  const [loading, setLoading] = useState(false);
  const [layout, setLayout] = useState<'grid' | 'list'>(() => {
    try {
      return localStorage.getItem(resultLayoutPreference) === 'grid' ? 'grid' : 'list';
    } catch {
      return 'list';
    }
  });
  const grid = layout === 'grid';
  const detailId = useId();
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const detailScroll = useRef<HTMLDivElement>(null);
  const listScroll = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement>(null);
  const targetRow = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!searchResult) return;
    const frame = requestAnimationFrame(() => {
      targetRow.current?.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [searchResult]);
  const previewLocal = useContext(LocalFileAction);
  const previewListFile = useCallback(
    (path: string, snapshotUrl?: string) => {
      if (work.results.selectedId) {
        work.results.selectedId = '';
        work.changed();
      }
      previewLocal?.(path, snapshotUrl);
    },
    [previewLocal, work],
  );
  const filterMenu = useWorkFilterMenu<ResultFilterKey>();
  const { task, project, session, extension, days } = work.results.getFilters(scopeProjectId);
  const { selectedId: selectedResultId, cursor: next } = work.results;
  const { rows, executions } = workResultRows(work, scopeProjectId);
  const scope = scopeProjectId && work.projects.find((row) => row.id === scopeProjectId);
  const deliveredPaths = new Set(
    scope
      ? rows.flatMap(({ owner, files }) =>
          owner
            ? files.flatMap((file) =>
                [file.path, file.source || file.path].map((path) =>
                  JSON.stringify([owner.id, fileKey(path)]),
                ),
              )
            : [],
        )
      : [],
  );
  const materials = scope
    ? (work.snapshot?.items || []).flatMap((owner) => {
        if (owner.projectId !== scope.id) return [];
        const directory = owner.workspace?.directory || scope.directory;
        return owner.artifacts.flatMap((value) => {
          const reference = localFileReference(value);
          if (
            reference &&
            deliveredPaths.has(
              JSON.stringify([owner.id, fileKey(resolveLocalFilePath(reference, directory))]),
            )
          )
            return [];
          return [
            { owner, value, directory, extension: reference ? fileExtension(reference) : '' },
          ];
        });
      })
    : [];
  const filters = (
    [
      {
        key: 'task',
        label: commonText('task'),
        icon: 'task',
        value: task,
        options: new Map([
          ...rows.flatMap(({ owner }) => (owner ? [[owner.id, owner.title] as const] : [])),
          ...materials.map(({ owner }) => [owner.id, owner.title] as const),
        ]),
      },
      {
        key: 'project',
        label: t('project'),
        icon: 'project',
        value: project,
        options: new Map(
          rows.flatMap(({ projectId, projectName }) =>
            projectName ? [[projectId, projectName] as const] : [],
          ),
        ),
      },
      {
        key: 'session',
        label: t('session'),
        icon: 'session',
        value: session,
        options: new Map(
          rows.flatMap(({ source, sourceName }) =>
            source && sourceName ? [[source.id, sourceName] as const] : [],
          ),
        ),
      },
      {
        key: 'extension',
        label: t('fileType'),
        icon: 'file',
        value: extension,
        options: new Map(
          [
            ...rows.flatMap(({ files }) => files.map((file) => fileExtension(file.name))),
            ...materials.map((material) => material.extension).filter(Boolean),
          ].map((type) => [type, type.toUpperCase()]),
        ),
      },
      {
        key: 'days',
        label: t('resultDate'),
        icon: 'time',
        value: days ? String(days) : '',
        options: new Map([
          ['7', t('last7Days')],
          ['30', t('last30Days')],
        ]),
      },
    ] as const
  )
    .filter(
      ({ key, options, value }) =>
        (options.size > 0 || value) && (!scopeProjectId || key !== 'project'),
    )
    .map(({ key, label, icon, value, options }) => ({
      key,
      label,
      icon,
      selected: value ? [value] : [],
      choices: [
        ...[...options].map(([value, label]) => ({ value, label })),
        ...(value && !options.has(value) ? [{ value, label: t('sourceRemoved') }] : []),
      ],
    }));
  const clearFilters = () => {
    clearSearchResult();
    work.results.setFilters(undefined, scopeProjectId);
  };
  const selectFilter = (key: ResultFilterKey, value: string) => {
    clearSearchResult();
    work.results.setFilters(
      key === 'days' ? { days: Number(value) } : { [key]: value },
      scopeProjectId,
    );
  };
  const from = days ? Date.now() - days * 86_400_000 : 0;
  const visible = rows.filter(
    (row) =>
      row.id === searchResult?.id ||
      ((!task || task === row.owner?.id) &&
        (!project || project === row.projectId) &&
        (!session || session === row.source?.id) &&
        row.at >= from &&
        (!extension || row.files.some((file) => extension === fileExtension(file.name)))),
  );
  const filtered = !!(task || project || session || extension || days);
  const visibleMaterials =
    session || days
      ? []
      : materials.filter(
          (material) =>
            (!task || task === material.owner.id) &&
            (!extension || extension === material.extension),
        );
  const listRows = visible.flatMap<{ row: DisplayResult; file?: ResultFile; first: boolean }>(
    (row) =>
      row.files.length
        ? row.files
            .filter(
              (file) =>
                !extension ||
                fileExtension(file.name) === extension ||
                (row.id === searchResult?.id &&
                  (!searchResult.filePath ||
                    (file.snapshotUrl || file.path) === searchResult.filePath)),
            )
            .map((file, index) => ({ row, file, first: index === 0 }))
        : [{ row, first: true }],
  );
  const searchAnchor = listRows.find(
    ({ row, file }) =>
      row.id === searchResult?.id &&
      (!searchResult.filePath || (file?.snapshotUrl || file?.path) === searchResult.filePath),
  );
  const selected = visible.find((row) => row.id === selectedResultId);
  const canContinue =
    selected?.partial &&
    selected.owner?.stage === 'blocked' &&
    selected.owner.executions?.at(-1)?.resultId === selected.id;

  useLayoutEffect(() => {
    if (!selected?.id) return;
    window.dispatchEvent(new Event('beings:side-panel-open'));
    if (detailScroll.current) detailScroll.current.scrollTop = 0;
    if (
      searchResult?.id === selected.id ||
      (listScroll.current && !listScroll.current.checkVisibility({ checkVisibilityCSS: true }))
    ) {
      detailHeading.current?.focus({ preventScroll: true });
    }
  }, [selected?.id, searchResult]);

  async function saveCopy(itemId: string, resultId: string, source: string) {
    const endpoint = work.endpoint;
    const saved = await work.workRequest<{ path: string }>(`items/${itemId}/file-copy`, 'POST', {
      source,
      resultId,
    });
    if (endpoint === work.endpoint) reveal(saved.path);
  }

  async function loadEarlier() {
    if (!next || loading) return;
    setLoading(true);
    try {
      await work.results.loadEarlier();
    } catch (error) {
      reportError(error);
    } finally {
      setLoading(false);
    }
  }

  const openResult = (row: DisplayResult, event?: MouseEvent<HTMLButtonElement>) => {
    opener.current =
      event?.currentTarget ??
      (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    work.results.selectedId = row.id;
    work.changed();
    void work.results.markRead(row.result).catch(reportError);
  };
  const closeResult = () => {
    work.results.selectedId = '';
    work.changed();
    requestAnimationFrame(() =>
      (opener.current?.isConnected ? opener.current : listScroll.current)?.focus({
        preventScroll: true,
      }),
    );
  };
  const openDelivery = (row: DisplayResult) => {
    if (!row.owner) return;
    work.openDelivery(row.owner.id, row.id);
    void work.results.markRead(row.result).catch(reportError);
  };
  const deliveryName = (row: DisplayResult) =>
    row.deliveryVersion
      ? t('deliveryVersion', { deliveryVersion: row.deliveryVersion })
      : t('deliveryHistory');
  const awaitingReview = ({ owner, id, canOpenDelivery }: DisplayResult) =>
    canOpenDelivery &&
    owner?.stage === 'review' &&
    !workReviewing(owner, work.snapshot?.items) &&
    workReviewExecution(owner)?.resultId === id;
  const dateLabel = (at: number) => (
    <time className={styles.resultTime} dateTime={new Date(at).toISOString()}>
      {resultTime().format(at)}
    </time>
  );
  const fileEntry = (row: DisplayResult, file: WorkRecentArtifact['file'], showSource = false) => {
    const source = executions
      .get(row.id)
      ?.run.files?.find(
        (entry) => entry.path === file.path && entry.source === file.source,
      )?.source;
    return (
      <LocalFileLink
        {...workFileTarget(file, row.historical)}
        listCard={{
          name: file.name,
          title: grid && showSource ? '' : undefined,
          menu: (open) =>
            menu(t('fileActions'), file.name, () => [
              ...(previewLocal
                ? [
                    {
                      label: commonText('preview'),
                      icon: 'file' as const,
                      run: () => open(),
                    },
                  ]
                : []),
              { label: t('openContainingFolder'), icon: 'folder', run: () => open(reveal) },
              ...(!row.historical && file.source && file.source !== file.path && previewLocal
                ? [
                    {
                      label: t('previewSnapshot'),
                      icon: 'file' as const,
                      run: () =>
                        (showSource ? previewListFile : previewLocal)(
                          file.snapshotUrl || file.path,
                        ),
                    },
                  ]
                : []),
              ...(row.owner && source && !row.partial
                ? [
                    {
                      label: t('saveVersionBesideOriginal'),
                      icon: 'copy' as const,
                      run: () => void saveCopy(row.owner!.id, row.id, source).catch(reportError),
                    },
                  ]
                : []),
              ...(showSource
                ? [
                    {
                      label: t('viewRelatedResult'),
                      icon: 'open' as const,
                      run: () => openResult(row),
                    },
                  ]
                : []),
            ]),
        }}
      />
    );
  };
  const resultMenu = (row: DisplayResult) =>
    menu(
      t('resultActions'),
      row.title,
      () =>
        [
          { label: t('viewResultDetails'), icon: 'file', run: () => openResult(row) },
          ...(row.canOpenDelivery
            ? [
                {
                  label: t('viewValue', { value: deliveryName(row) }),
                  icon: 'open' as const,
                  run: () => openDelivery(row),
                },
              ]
            : []),
          ...(row.root || row.result
            ? [
                {
                  label: t('viewRunHistory'),
                  icon: 'session' as const,
                  run: () => work.select(row.taskId, row.id),
                },
              ]
            : []),
          ...(row.result && !row.partial
            ? [
                {
                  label: t('reviewWithBeing'),
                  icon: 'conversation' as const,
                  run: () => void sendResult(row.result!, row.title).catch(reportError),
                },
              ]
            : []),
        ] satisfies WorkTaskMenuAction[],
    );

  const tools = (rows.length > 0 || materials.length > 0 || filtered) && (
    <div className={toolbar.bar} role="group" aria-label={t('resultsToolbar')}>
      <SegmentedTabs
        choice
        className={fileStyles.viewModes}
        label={t('fileLayout')}
        value={layout}
        options={resultLayouts()}
        onChange={(value) => {
          setLayout(value);
          try {
            localStorage.setItem(resultLayoutPreference, value);
          } catch {
            /* The layout still applies for this visit. */
          }
        }}
      />
      <WorkFilterButton
        menu={filterMenu}
        label={t('filterResults')}
        count={filters.filter((field) => field.selected.length > 0).length}
      />
      <WorkFilterMenu
        menu={filterMenu}
        label={t('filterResults')}
        fields={filters}
        matchLabel={t('matchCount', { value: listRows.length + visibleMaterials.length })}
        canClear={filtered}
        select={selectFilter}
        clearField={(key) => selectFilter(key, '')}
        clearAll={clearFilters}
      />
    </div>
  );

  const empty = !listRows.length && !visibleMaterials.length;
  const fullResult = selected?.result && cleanContent(selected.result.summary).trim();
  const detailProject = scopeProjectId ? undefined : selected?.projectName;
  return (
    <section
      className={styles.resultsPanel}
      aria-label={t('results')}
      aria-busy={loading}
      onKeyDown={(event) => {
        if (selected && event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault();
          closeResult();
        }
      }}
    >
      {host ? createPortal(tools, host) : tools}
      <div className={styles.resultLayout} data-result-preview={selected ? true : undefined}>
        <div className={styles.resultScroll} ref={listScroll} data-work-scroll="page" tabIndex={-1}>
          <LocalFileAction.Provider value={previewLocal ? previewListFile : undefined}>
            <div className={styles.resultInbox} data-empty={empty || undefined}>
              {empty && (
                <EmptyResults
                  compact
                  icon={<WorkIcon name="file" />}
                  title={
                    filtered
                      ? t('noMatchingResults')
                      : scopeProjectId && next
                        ? t('noProjectResults')
                        : t('noResultsYet')
                  }
                />
              )}
              <div
                className={grid ? `${fileStyles.fileGrid} ${styles.resultGrid}` : undefined}
                data-layout={layout}
              >
                {!grid && listRows.length > 0 && (
                  <div className={styles.resultColumns}>
                    <span>{t('name')}</span>
                    <span>{t('resultSource')}</span>
                    <span>{t('resultDate')}</span>
                  </div>
                )}
                {listRows.map((entry) => {
                  const { row, file, first } = entry;
                  const { id, at, title, owner, projectName } = row;
                  const displayTitle =
                    grid && owner && title === workText('taskTitle', { title: owner.title })
                      ? owner.title
                      : title;
                  const source = (!scopeProjectId && projectName) || owner?.title || row.sourceName;
                  const showSource = source && (!grid || !!file || source !== displayTitle);
                  const actions = resultMenu(row);
                  const review = (row.partial || (first && awaitingReview(row))) && (
                    <button
                      className={styles.resultReview}
                      type="button"
                      onClick={(event) =>
                        row.partial ? openResult(row, event) : openDelivery(row)
                      }
                    >
                      {row.partial ? workText('partialFiles') : t('inReview')}
                    </button>
                  );
                  return (
                    <article
                      className={styles.inboxResult}
                      key={JSON.stringify([id, file?.snapshotUrl || file?.source || file?.path])}
                      data-result-id={id}
                      data-selected={selected?.id === id || undefined}
                      ref={entry === searchAnchor ? targetRow : undefined}
                    >
                      {grid && (
                        <div className={styles.resultTileArt} inert>
                          {file ? (
                            <FileThumbnail
                              source="local"
                              file={{
                                path: workFileTarget(file, row.historical).path,
                                name: file.name,
                                size: file.bytes,
                              }}
                            />
                          ) : (
                            <WorkIcon name="task" width={28} />
                          )}
                        </div>
                      )}
                      <header className={styles.resultHead}>
                        {file ? (
                          fileEntry(row, file, true)
                        ) : (
                          <button
                            className={styles.resultTitle}
                            type="button"
                            aria-label={title}
                            aria-expanded={selected?.id === id}
                            aria-controls={selected?.id === id ? detailId : undefined}
                            aria-current={selected?.id === id || undefined}
                            onClick={(event) => openResult(row, event)}
                          >
                            <WorkIcon name="file" width="16" />
                            <span data-warm-tooltip={title} data-warm-tooltip-overflow="">
                              {displayTitle}
                            </span>
                          </button>
                        )}
                        {!grid && review}
                        <span className={styles.resultOrigin} title={grid ? undefined : source}>
                          {grid && review}
                          {row.deliveryVersion && (
                            <span title={deliveryName(row)}>
                              {file || (grid && review)
                                ? t('resultVersion', { version: row.deliveryVersion })
                                : deliveryName(row)}
                            </span>
                          )}
                          {showSource && <span>{source}</span>}
                          {grid && !showSource && !row.deliveryVersion && !review && dateLabel(at)}
                        </span>
                        {!grid && dateLabel(at)}
                        <WorkIconButton
                          className={styles.resultMore}
                          compact
                          icon="more"
                          label={t('resultActionsFor', { value: file?.name || title })}
                          {...actions}
                          onClick={actions.onContextMenu}
                        />
                      </header>
                    </article>
                  );
                })}
              </div>
              {!!visibleMaterials.length && (
                <section className={styles.resultMaterials} aria-label={t('taskMaterials')}>
                  <h3>{t('taskMaterials')}</h3>
                  <ul className={styles.resultFileIndex}>
                    {visibleMaterials.map(({ owner, value, directory }) => {
                      const reference = localFileReference(value);
                      const name = reference?.split(/[\\/]/).at(-1);
                      return (
                        <li key={JSON.stringify([owner.id, value])}>
                          <LocalFileDirectory.Provider value={directory}>
                            {reference && name ? (
                              <LocalFileLink path={reference} listCard={{ name }} />
                            ) : (
                              <WorkMaterialLink value={value} openLink={openArtifact} />
                            )}
                          </LocalFileDirectory.Provider>
                          <span className={styles.resultOrigin} title={owner.title}>
                            {owner.title}
                          </span>
                          <WorkIconButton
                            className={styles.resultMore}
                            icon="task"
                            compact
                            label={t('viewSourceTaskTitle', { title: owner.title })}
                            onClick={() => work.select(owner.id)}
                          />
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}
              {(next || (empty && filtered)) && (
                <div className={styles.resultFooter}>
                  {empty && filtered && (
                    <WorkButton compact variant="secondary" onClick={clearFilters}>
                      {commonText('clearFilters')}
                    </WorkButton>
                  )}
                  {next && (
                    <WorkButton
                      compact
                      variant="secondary"
                      pending={loading || undefined}
                      onClick={() => void loadEarlier()}
                    >
                      {loading ? t('loading') : t('loadEarlierResults')}
                    </WorkButton>
                  )}
                </div>
              )}
            </div>
          </LocalFileAction.Provider>
        </div>
        {selected && (
          <section className={styles.resultDetail} id={detailId} aria-label={t('resultDetails')}>
            <header>
              <h2 ref={detailHeading} tabIndex={-1}>
                {t('resultDetails')}
              </h2>
              <WorkIconButton
                className={styles.closeResult}
                icon="close"
                compact
                label={t('closeResultDetails')}
                onClick={closeResult}
              />
              <WorkIconButton
                className={styles.backToResults}
                icon="back"
                compact
                label={t('backToResults')}
                onClick={closeResult}
              />
            </header>
            <div
              className={styles.resultDetailScroll}
              ref={detailScroll}
              data-work-scroll="result-detail"
            >
              <div className={styles.resultDocument}>
                <h3>{selected.title}</h3>
                <div className={styles.resultDetailMeta}>
                  {dateLabel(selected.at)}
                  {selected.partial && <span>{workText('partialFiles')}</span>}
                  {selected.deliveryVersion && <span>{deliveryName(selected)}</span>}
                  {selected.result?.portalCallback && (
                    <BeingReceipt state={selected.result.portalCallback} />
                  )}
                  {detailProject && <span>{detailProject}</span>}
                </div>
                {fullResult && !placeholderSummary.test(markdownText(fullResult).trim()) && (
                  <LocalFileDirectory.Provider value={selected.directory}>
                    <WorkResultBody
                      delivery={selected}
                      content={fullResult}
                      className={styles.resultBody}
                      onPlace={openPlace}
                    />
                  </LocalFileDirectory.Provider>
                )}
                {!!selected.files.length && (
                  <section
                    className={styles.resultMaterials}
                    aria-label={
                      selected.partial ? workText('partialFiles') : commonText('deliveredFiles')
                    }
                  >
                    <h4>{t('files')}</h4>
                    <ul className={styles.resultFileIndex}>
                      {selected.files.map((file) => (
                        <li key={file.source || file.path}>{fileEntry(selected, file)}</li>
                      ))}
                    </ul>
                  </section>
                )}
                {(selected.canOpenDelivery || selected.root || selected.result) && (
                  <div className={styles.resultProvenance}>
                    {selected.canOpenDelivery && (
                      <WorkButton
                        compact
                        variant={awaitingReview(selected) ? 'primary' : 'secondary'}
                        onClick={() => openDelivery(selected)}
                      >
                        {awaitingReview(selected)
                          ? t('goToReview')
                          : t('viewValue', { value: deliveryName(selected) })}
                      </WorkButton>
                    )}
                    {(selected.root || selected.result) && (
                      <WorkButton
                        compact
                        icon="session"
                        title={selected.sourceName}
                        onClick={() => work.select(selected.taskId, selected.id)}
                      >
                        {canContinue ? t('continueOriginalRun') : t('viewRunHistory')}
                      </WorkButton>
                    )}
                  </div>
                )}
              </div>
            </div>
          </section>
        )}
      </div>
    </section>
  );
}
