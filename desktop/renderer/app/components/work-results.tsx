import { useCallback, useContext, useId, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { marked } from 'marked';
import type { WorkDeliveryFile, WorkRecentArtifact, WorkResult } from '../../../shared/work';
import { workReviewExecution, workTitleFromMessage } from '../../../shared/work';
import { localFileReference, resolveLocalFilePath } from '../../../shared/local-file';
import { compareWorkResults, isRecentWorkArtifact } from '../../../shared/work-view';
import { EmptyResults } from '../../shared/components/empty-results';
import { SegmentedTabs } from '../../shared/components/segmented-tabs';
import { LocalFileAction, LocalFileDirectory, LocalFileLink } from '../../shared/components/local-file-link';
import { ChatMessageMarkdown, markdownText } from '../../shared/components/markdown';
import { cleanContent } from '../../shared/lib/clean-content';
import type { PlaceTarget } from '../../shared/lib/navigation';
import { WorkIcon } from '../../shared/icons/work-icon';
import { Icon } from '../../shared/icons/icon';
import type { WorkModel } from '../models/work';
import { WorkMaterialLink } from './work-artifacts';
import { WorkButton, WorkIconButton } from './work-button';
import type { WorkTaskMenuAction, WorkTaskMenuProps } from './work-task-row';
import { WorkFilterButton, WorkFilterMenu, useWorkFilterMenu } from './work-filter-menu';
import { HomeFileThumbnail } from './home-file-thumbnail';
import library from './home-library.module.scss';
import styles from './work.module.scss';
import toolbar from './work-task-toolbar.module.scss';

type ResultFile = WorkRecentArtifact['file'] & Partial<Pick<WorkDeliveryFile, 'bytes'>>;
type ResultRow = Pick<WorkResult, 'id' | 'at' | 'title' | 'taskId' | 'workItemId' | 'deliveryVersion'> & {
  result?: WorkResult;
  files: Map<string, ResultFile>;
};
type ResultFilterKey = 'task' | 'project' | 'session' | 'extension' | 'days';

const resultTime = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fileExtension = (name: string) => name.split('.').at(-1)!.toLowerCase();
const fileKey = (path: string) => path.replaceAll('\\', '/').replace(/\/\.(?=\/)/g, '');
const placeholderSummary = /^(?:results?|结果|成果|执行结束|执行完成)[。.:：]?$/i;
const resultLayoutPreference = 'beings:work-results-layout';
const resultLayouts = [
  { value: 'grid', label: <Icon name="lucide-layout-grid" />, ariaLabel: '缩略图视图', title: '缩略图视图' },
  { value: 'list', label: <Icon name="lucide-list" />, ariaLabel: '列表视图', title: '列表视图' },
] as const;

export function workResultRows(work: WorkModel, scopeProjectId?: string) {
  const items = work.snapshot?.items || [];
  const owners = new Map(items.map(item => [item.id, item]));
  const projects = new Map(work.projects.map(row => [row.id, row]));
  const sessions = new Map(work.threads.flatMap(thread => thread.tasks.map(row => [row.id, thread] as const)));
  const executions = new Map(items.flatMap(item => (item.executions || []).map(run => [run.resultId, { item, run }] as const)));
  const ownersBySession = new Map(items.flatMap(item => item.runIds.map(id => [id, item] as const)));
  const entries = new Map<string, ResultRow>(work.resultEntries.map(result => [result.id, {
    ...result, result, files: new Map((result.files || []).map(file => [file.path, file])),
  }]));
  // Keep file-only entries from the recent index until their ledger page is loaded.
  for (const artifact of work.snapshot?.recentArtifacts || []) {
    let entry = entries.get(artifact.resultId);
    if (!entry) {
      entry = { ...artifact, id: artifact.resultId, files: new Map() };
      entries.set(entry.id, entry);
    }
    if (!entry.files.has(artifact.file.path)) entry.files.set(artifact.file.path, artifact.file);
  }
  const rows = [...entries.values()].sort(compareWorkResults).flatMap(entry => {
    const execution = executions.get(entry.id);
    const status = entry.result?.status ?? execution?.run.status;
    if (status && status !== 'done') return [];
    const source = sessions.get(entry.taskId);
    const root = source?.tasks.find(row => row.id === source.id);
    const owner = execution?.item ?? owners.get(entry.workItemId || '') ?? ownersBySession.get(source?.id || entry.taskId);
    const projectId = owner?.projectId ?? root?.projectId ?? '';
    if (scopeProjectId && projectId !== scopeProjectId) return [];
    for (const file of execution?.run.files || []) {
      if (!entry.files.has(file.path)) entry.files.set(file.path, file);
    }
    const project = projects.get(projectId);
    if (entry.result?.summary) {
      const sources = new Set([...(entry.result.files || []), ...(execution?.run.files || [])].map(file => fileKey(file.source || file.path)));
      const directory = entry.result.workdir || root?.workdir || owner?.workspace?.directory || project?.directory;
      marked.walkTokens(marked.lexer(cleanContent(entry.result.summary)), token => {
        if (token.type !== 'link') return;
        const reference = localFileReference(token.href, true);
        if (!reference || !isRecentWorkArtifact(reference)) return;
        const path = resolveLocalFilePath(reference, directory);
        if ((!directory && path === reference && !/^(?:[\\/]|[a-z]:[\\/]|~\/)/i.test(path)) ||
            sources.has(fileKey(path)) || entry.files.has(path)) return;
        sources.add(fileKey(path));
        entry.files.set(path, { path, name: path.split(/[\\/]/).at(-1)! });
      });
    }
    const title = entry.title.split('\n', 1)[0].trim() || owner?.title || '成果';
    const sourceName = root && (workTitleFromMessage(root.brief || root.userMessage || '') || '执行会话');
    return [{ ...entry, files: [...entry.files.values()], owner, source, root, projectId, projectName: project?.name,
      title, sourceName, canOpenDelivery: !!execution, deliveryVersion: entry.deliveryVersion ?? execution?.run.deliveryVersion }];
  });
  return { rows, executions };
}

export function WorkResultsPanel({ work, scopeProjectId, host, searchResult, clearSearchResult, openPlace, openArtifact, sendResult, menu, reveal, reportError }: {
  work: WorkModel; scopeProjectId?: string; host?: HTMLDivElement | null; searchResult?: { id: string; filePath?: string }; clearSearchResult: () => void;
  openPlace: (target: PlaceTarget) => void;
  openArtifact: (url: string) => void;
  sendResult: (result: WorkResult, title: string) => Promise<unknown>;
  menu: (label: string, title: string, actions: () => WorkTaskMenuAction[]) => WorkTaskMenuProps;
  reveal: (path: string) => void;
  reportError: (error: unknown) => void;
}) {
  const [loading, setLoading] = useState(false);
  const [layout, setLayout] = useState<'grid' | 'list'>(() => {
    try { return localStorage.getItem(resultLayoutPreference) === 'grid' ? 'grid' : 'list'; }
    catch { return 'list'; }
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
  const previewListFile = useCallback((path: string) => {
    if (work.selectedResultId) {
      work.selectedResultId = '';
      work.changed();
    }
    previewLocal?.(path);
  }, [previewLocal, work]);
  const filterMenu = useWorkFilterMenu<ResultFilterKey>();
  const { task, project, session, extension, days } = work.getArtifactFilters(scopeProjectId);
  const { selectedResultId, earlierResultsCursor: next } = work;
  const { rows, executions } = workResultRows(work, scopeProjectId);
  const scope = scopeProjectId && work.projects.find(row => row.id === scopeProjectId);
  const deliveredPaths = new Set(scope ? rows.flatMap(({ id, owner, files, result }) => owner ? [
    ...files.map(file => file.path),
    ...[...(result?.files || []), ...(executions.get(id)?.run.files || [])].map(file => file.source || file.path),
  ].map(path => JSON.stringify([owner.id, fileKey(path)])) : []) : []);
  const materials = scope ? (work.snapshot?.items || []).flatMap(owner => {
    if (owner.projectId !== scope.id) return [];
    const directory = owner.workspace?.directory || scope.directory;
    return owner.artifacts.flatMap(value => {
      const reference = localFileReference(value);
      if (reference && deliveredPaths.has(JSON.stringify([owner.id, fileKey(resolveLocalFilePath(reference, directory))]))) return [];
      return [{ owner, value, directory, extension: reference ? fileExtension(reference) : '' }];
    });
  }) : [];
  const filters = ([
    { key: 'task', label: '任务', icon: 'task', value: task, options: new Map([
      ...rows.flatMap(({ owner }) => owner ? [[owner.id, owner.title] as const] : []),
      ...materials.map(({ owner }) => [owner.id, owner.title] as const),
    ]) },
    { key: 'project', label: '项目', icon: 'project', value: project, options: new Map(rows.flatMap(({ projectId, projectName }) => projectName ? [[projectId, projectName] as const] : [])) },
    { key: 'session', label: '会话', icon: 'session', value: session, options: new Map(rows.flatMap(({ source, sourceName }) => source && sourceName ? [[source.id, sourceName] as const] : [])) },
    { key: 'extension', label: '文件类型', icon: 'file', value: extension, options: new Map([
      ...rows.flatMap(({ files }) => files.map(file => fileExtension(file.name))), ...materials.map(material => material.extension).filter(Boolean),
    ].map(type => [type, type.toUpperCase()])) },
    { key: 'days', label: '结果时间', icon: 'time', value: days ? String(days) : '', options: new Map([['7', '最近 7 天'], ['30', '最近 30 天']]) },
  ] as const).filter(({ key, options, value }) => (options.size > 0 || value) && (!scopeProjectId || key !== 'project'))
    .map(({ key, label, icon, value, options }) => ({
      key, label, icon, selected: value ? [value] : [],
      choices: [...[...options].map(([value, label]) => ({ value, label })),
        ...(value && !options.has(value) ? [{ value, label: '来源已移除' }] : [])],
    }));
  const clearFilters = () => { clearSearchResult(); work.setArtifactFilters(undefined, scopeProjectId); };
  const selectFilter = (key: ResultFilterKey, value: string) => {
    clearSearchResult();
    work.setArtifactFilters(key === 'days' ? { days: Number(value) } : { [key]: value }, scopeProjectId);
  };
  const from = days ? Date.now() - days * 86_400_000 : 0;
  const visible = rows.filter(row => row.id === searchResult?.id || (
    (!task || task === row.owner?.id) && (!project || project === row.projectId) &&
    (!session || session === row.source?.id) && row.at >= from &&
    (!extension || row.files.some(file => extension === fileExtension(file.name)))
  ));
  const filtered = !!(task || project || session || extension || days);
  const visibleMaterials = session || days ? [] : materials.filter(material =>
    (!task || task === material.owner.id) && (!extension || extension === material.extension));
  type DisplayResult = (typeof rows)[number];
  const listRows = visible.flatMap<{ row: DisplayResult; file?: ResultFile; first: boolean }>(row => row.files.length
    ? row.files.filter(file => !extension || fileExtension(file.name) === extension ||
      (row.id === searchResult?.id && (!searchResult.filePath || file.path === searchResult.filePath)))
      .map((file, index) => ({ row, file, first: index === 0 }))
    : [{ row, first: true }]);
  const searchAnchor = listRows.find(({ row, file }) => row.id === searchResult?.id &&
    (!searchResult.filePath || file?.path === searchResult.filePath));
  const selected = visible.find(row => row.id === selectedResultId);

  useLayoutEffect(() => {
    if (!selected?.id) return;
    window.dispatchEvent(new CustomEvent('beings:side-panel-open', { detail: detailScroll.current }));
    if (detailScroll.current) detailScroll.current.scrollTop = 0;
    if (searchResult?.id === selected.id || (listScroll.current && !listScroll.current.checkVisibility({ checkVisibilityCSS: true }))) {
      detailHeading.current?.focus({ preventScroll: true });
    }
  }, [selected?.id, searchResult]);

  async function saveCopy(itemId: string, resultId: string, source: string) {
    const endpoint = work.endpoint;
    const saved = await work.workRequest<{ path: string }>(`items/${itemId}/file-copy`, 'POST', { source, resultId });
    if (endpoint === work.endpoint) reveal(saved.path);
  }

  async function loadEarlier() {
    if (!next || loading) return;
    setLoading(true);
    try { await work.loadEarlierResults(); }
    catch (error) { reportError(error); }
    finally { setLoading(false); }
  }

  const openResult = (row: DisplayResult, event?: MouseEvent<HTMLButtonElement>) => {
    opener.current = event?.currentTarget ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    work.selectedResultId = row.id;
    work.changed();
    void work.markResultRead(row.result).catch(reportError);
  };
  const closeResult = () => {
    work.selectedResultId = '';
    work.changed();
    requestAnimationFrame(() => (opener.current?.isConnected ? opener.current : listScroll.current)?.focus({ preventScroll: true }));
  };
  const openDelivery = (row: DisplayResult) => {
    if (!row.owner) return;
    work.openDelivery(row.owner.id, row.id);
    void work.markResultRead(row.result).catch(reportError);
  };
  const deliveryName = (row: DisplayResult) => row.deliveryVersion ? `交付 v${row.deliveryVersion}` : '交付记录';
  const awaitingReview = (row: DisplayResult) => {
    const { owner, id, canOpenDelivery } = row;
    const handoff = owner?.handoff;
    const automatic = handoff?.status === 'armed' || handoff?.status === 'starting' ||
      (handoff?.executor === 'being' && handoff.callback?.delivered && handoff.callback.resultId === id);
    return owner?.stage === 'review' && !automatic && workReviewExecution(owner)?.resultId === id && canOpenDelivery;
  };
  const dateLabel = (at: number) => <time className={styles.resultTime} dateTime={new Date(at).toISOString()}>{resultTime.format(at)}</time>;
  const fileEntry = (row: DisplayResult, file: WorkRecentArtifact['file'], showSource = false) => {
    const source = executions.get(row.id)?.run.files?.find(entry => entry.path === file.path)?.source;
    return <LocalFileLink path={file.path} listCard={{ name: file.name, menu: menu('文件操作', file.name, () => [
      ...(previewLocal ? [{ label: '预览', icon: 'file' as const, run: () => (showSource ? previewListFile : previewLocal)(file.path) }] : []),
      { label: '打开所在文件夹', icon: 'folder', run: () => reveal(file.path) },
      ...(row.owner && source ? [{ label: '另存此版到项目', icon: 'copy' as const, run: () => void saveCopy(row.owner!.id, row.id, source).catch(reportError) }] : []),
      ...(showSource ? [{ label: '查看所属成果', icon: 'open' as const, run: () => openResult(row) }] : []),
    ]) }} />;
  };
  const resultMenu = (row: DisplayResult) => menu('成果操作', row.title, () => [
    { label: '查看成果详情', icon: 'file', run: () => openResult(row) },
    ...(row.canOpenDelivery ? [{ label: `查看${deliveryName(row)}`, icon: 'open' as const, run: () => openDelivery(row) }] : []),
    ...(row.root || row.result ? [{ label: '查看执行记录', icon: 'session' as const, run: () => work.select(row.taskId, row.id) }] : []),
    ...(row.result ? [{ label: '与 Being 一起看', icon: 'conversation' as const, run: () => void sendResult(row.result!, row.title).catch(reportError) }] : []),
  ] satisfies WorkTaskMenuAction[]);

  const tools = (rows.length > 0 || materials.length > 0 || filtered) && <div className={toolbar.bar} role="group" aria-label="成果工具栏">
    <SegmentedTabs choice className={library.viewModes} label="文件显示布局" value={layout} options={resultLayouts} onChange={value => {
      setLayout(value);
      try { localStorage.setItem(resultLayoutPreference, value); } catch { /* The layout still applies for this visit. */ }
    }} />
    <WorkFilterButton menu={filterMenu} label="筛选成果" count={filters.filter(field => field.selected.length > 0).length} />
    <WorkFilterMenu menu={filterMenu} label="筛选成果" fields={filters}
      matchLabel={`${listRows.length + visibleMaterials.length} 条匹配`}
      canClear={filtered} select={selectFilter} clearField={key => selectFilter(key, '')}
      clearAll={clearFilters} />
  </div>;

  const empty = !listRows.length && !visibleMaterials.length;
  const fullResult = selected?.result && cleanContent(selected.result.summary).trim();
  const detailProject = scopeProjectId ? undefined : selected?.projectName;
  return <section className={styles.resultsPanel} aria-label="成果" aria-busy={loading} onKeyDown={event => {
    if (selected && event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault();
      closeResult();
    }
  }}>
    {host ? createPortal(tools, host) : tools}
    <div className={styles.resultLayout} data-result-preview={selected ? true : undefined}>
      <div className={styles.resultScroll} ref={listScroll} data-project-page={!!scopeProjectId || undefined} data-work-scroll="page" tabIndex={-1}>
        <LocalFileAction.Provider value={previewLocal ? previewListFile : undefined}><div className={styles.resultInbox} data-empty={empty || undefined}>
          {empty && <EmptyResults compact icon={<WorkIcon name="file" />}
            title={filtered ? '没有匹配的成果' : scopeProjectId && next ? '已加载的成果中没有此项目的记录' : '暂无成果'} />}
          <div className={grid ? `${library.fileGrid} ${styles.resultGrid}` : undefined} data-layout={layout}>
          {listRows.map(entry => {
            const { row, file, first } = entry;
            const { id, at, title, owner, projectName } = row;
            const source = (!scopeProjectId && projectName) || owner?.title;
            const provenance = !file && row.deliveryVersion
              ? [deliveryName(row), source].filter(Boolean).join(' · ') : source;
            const actions = resultMenu(row);
            return <article className={styles.inboxResult} key={JSON.stringify([id, file?.path])} data-result-id={id}
              data-selected={selected?.id === id || undefined} ref={entry === searchAnchor ? targetRow : undefined}>
              {grid && <div className={styles.resultTileArt} inert>
                <HomeFileThumbnail local={!!file} file={file ? { path: file.path, name: file.name, size: file.bytes } : { path: '', name: title }} />
              </div>}
              <header className={styles.resultHead}>
                {file ? fileEntry(row, file, true) : <button className={styles.resultTitle} type="button" title={title}
                  aria-expanded={selected?.id === id} aria-controls={selected?.id === id ? detailId : undefined}
                  aria-current={selected?.id === id || undefined} onClick={event => openResult(row, event)}>
                  <WorkIcon name="file" width="16" /><span>{title}</span>
                </button>}
                {first && awaitingReview(row) && <button className={styles.resultReview} type="button" onClick={() => openDelivery(row)}>待审核</button>}
                <span className={styles.resultOrigin} title={provenance}>{provenance}</span>
                {!grid && dateLabel(at)}
                <WorkIconButton className={styles.resultMore} compact icon="more" label={`成果操作：${file?.name || title}`}
                  {...actions} onClick={actions.onContextMenu} />
              </header>
            </article>;
          })}
          </div>
          {!!visibleMaterials.length && <section className={styles.resultMaterials} aria-label="任务资料">
            <h3>任务资料</h3>
            <ul className={styles.resultFileIndex}>{visibleMaterials.map(({ owner, value, directory }) => {
              const reference = localFileReference(value);
              const name = reference?.split(/[\\/]/).at(-1);
              return <li key={JSON.stringify([owner.id, value])}>
                <LocalFileDirectory.Provider value={directory}>{reference && name
                  ? <LocalFileLink path={reference} listCard={{ name }} />
                  : <WorkMaterialLink value={value} openLink={openArtifact} />}</LocalFileDirectory.Provider>
                <span className={styles.resultOrigin} title={owner.title}>{owner.title}</span>
                <WorkIconButton className={styles.resultMore} icon="task" compact label={`查看来源任务「${owner.title}」`} onClick={() => work.select(owner.id)} />
              </li>;
            })}</ul>
          </section>}
          {(next || empty && filtered) && <div className={styles.resultFooter}>
            {empty && filtered && <WorkButton compact variant="secondary" onClick={clearFilters}>清除筛选</WorkButton>}
            {next && <WorkButton compact variant="secondary" pending={loading || undefined} onClick={() => void loadEarlier()}>
              {loading ? '正在加载…' : '加载更早的成果'}
            </WorkButton>}
          </div>}
        </div></LocalFileAction.Provider>
      </div>
      {selected && <section className={styles.resultDetail} id={detailId} aria-label="成果详情">
        <header>
          <h2 ref={detailHeading} tabIndex={-1}>成果详情</h2>
          <WorkIconButton className={styles.closeResult} icon="close" compact label="关闭成果详情" onClick={closeResult} />
          <WorkIconButton className={styles.backToResults} icon="back" compact label="返回成果列表" onClick={closeResult} />
        </header>
        <div className={styles.resultDetailScroll} ref={detailScroll} data-work-scroll="result-detail">
          <div className={styles.resultDocument}>
            <h3>{selected.title}</h3>
            <div className={styles.resultDetailMeta}>
              {dateLabel(selected.at)}
              {selected.deliveryVersion && <span>{deliveryName(selected)}</span>}
              {selected.result?.portalCallback && <span>Portal 回执 · {{
                pending: '待送达', sent: '已送达', failed: '发送失败', suppressed: '未发送',
                unconfirmed: '未确认', retrying: '待重试', waiting_review: '等待审核',
              }[selected.result.portalCallback]}</span>}
              {detailProject && <span>{detailProject}</span>}
            </div>
            {fullResult && !placeholderSummary.test(markdownText(fullResult).trim()) &&
              <LocalFileDirectory.Provider value={selected.result?.workdir || selected.root?.workdir}>
                <ChatMessageMarkdown content={fullResult} className={styles.resultBody} onPlace={openPlace} />
              </LocalFileDirectory.Provider>}
            {!!selected.files.length && <section className={styles.resultMaterials} aria-label="交付文件">
              <h4>文件</h4>
              <ul className={styles.resultFileIndex}>{selected.files.map(file => <li key={file.path}>{fileEntry(selected, file)}</li>)}</ul>
            </section>}
            {(selected.canOpenDelivery || selected.root || selected.result) && <div className={styles.resultProvenance}>
              {selected.canOpenDelivery && <WorkButton compact variant={awaitingReview(selected) ? 'primary' : 'secondary'}
                onClick={() => openDelivery(selected)}>{awaitingReview(selected) ? '前往审核' : `查看${deliveryName(selected)}`}</WorkButton>}
              {(selected.root || selected.result) && <WorkButton compact icon="session" title={selected.sourceName}
                onClick={() => work.select(selected.taskId, selected.id)}>查看执行记录</WorkButton>}
            </div>}
          </div>
        </div>
      </section>}
    </div>
  </section>;
}
