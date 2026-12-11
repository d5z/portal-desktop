import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { WorkRecentArtifact, WorkResult } from '../../../shared/work';
import { workReviewExecution, workTitleFromMessage } from '../../../shared/work';
import { compareWorkResults } from '../../../shared/work-view';
import { EmptyResults } from '../../shared/components/empty-results';
import { LocalFileAction, LocalFileDirectory, LocalFileLink } from '../../shared/components/local-file-link';
import { ChatMessageMarkdown, markdownText } from '../../shared/components/markdown';
import { cleanContent } from '../../shared/lib/clean-content';
import type { PlaceTarget } from '../../shared/lib/navigation';
import type { WorkModel } from '../models/work';
import { WorkIconButton } from './work-button';
import type { WorkTaskMenuAction, WorkTaskMenuProps } from './work-task-row';
import { WorkFilterButton, WorkFilterMenu, useWorkFilterMenu } from './work-filter-menu';
import styles from './work.module.scss';
import toolbar from './work-task-toolbar.module.scss';

type ResultRow = Pick<WorkResult, 'id' | 'at' | 'title' | 'taskId' | 'workItemId' | 'deliveryVersion'> & {
  result?: WorkResult;
  files: Map<string, WorkRecentArtifact['file']>;
};
type ResultFilterKey = 'task' | 'project' | 'session' | 'extension' | 'days';

const resultTime = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fileExtension = (name: string) => name.split('.').at(-1)!.toLowerCase();

export function workResultRows(work: WorkModel, scopeProjectId?: string) {
  const items = work.snapshot?.items || [];
  const owners = new Map(items.map(item => [item.id, item]));
  const projects = new Map(work.projects.map(row => [row.id, row.name]));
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
    const title = entry.title.split('\n', 1)[0].trim() || owner?.title || '成果';
    const sourceName = root && (workTitleFromMessage(root.brief || root.userMessage || '') || '执行会话');
    return [{ ...entry, files: [...entry.files.values()], owner, source, root, projectId, projectName: projects.get(projectId),
      title, sourceName, canOpenDelivery: !!execution, deliveryVersion: entry.deliveryVersion ?? execution?.run.deliveryVersion }];
  });
  return { rows, executions };
}

export function WorkResultsPanel({ work, scopeProjectId, host, searchResult, clearSearchResult, openPlace, sendResult, menu, reveal, reportError }: {
  work: WorkModel; scopeProjectId?: string; host?: HTMLDivElement | null; searchResult?: string; clearSearchResult: () => void;
  openPlace: (target: PlaceTarget) => void;
  sendResult: (result: WorkResult, title: string) => Promise<unknown>;
  menu: (label: string, title: string, actions: () => WorkTaskMenuAction[]) => WorkTaskMenuProps;
  reveal: (path: string) => void;
  reportError: (error: unknown) => void;
}) {
  const [loading, setLoading] = useState(false);
  const targetRow = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!searchResult) return;
    const frame = requestAnimationFrame(() => {
      targetRow.current?.scrollIntoView({ block: 'nearest' });
      targetRow.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [searchResult]);
  const previewLocal = useContext(LocalFileAction);
  const filterMenu = useWorkFilterMenu<ResultFilterKey>();
  const { task, project, session, extension, days } = work.getArtifactFilters(scopeProjectId);
  const { expandedResult, earlierResultsCursor: next } = work;
  const { rows, executions } = workResultRows(work, scopeProjectId);
  const filters = ([
    { key: 'task', label: '任务', icon: 'task', value: task, options: new Map(rows.flatMap(({ owner, title }) => owner ? [[owner.id, title] as const] : [])) },
    { key: 'project', label: '项目', icon: 'project', value: project, options: new Map(rows.flatMap(({ projectId, projectName }) => projectName ? [[projectId, projectName] as const] : [])) },
    { key: 'session', label: '会话', icon: 'session', value: session, options: new Map(rows.flatMap(({ source, sourceName }) => source && sourceName ? [[source.id, sourceName] as const] : [])) },
    { key: 'extension', label: '文件类型', icon: 'file', value: extension, options: new Map(rows.flatMap(({ files }) => files.map(file => {
      const type = fileExtension(file.name);
      return [type, type.toUpperCase()] as const;
    }))) },
    { key: 'days', label: '结果时间', icon: 'time', value: days ? String(days) : '', options: new Map([['7', '最近 7 天'], ['30', '最近 30 天']]) },
  ] as const).filter(({ key, options, value }) => (options.size > 0 || value) && (!scopeProjectId || key !== 'project'))
    .map(({ key, label, icon, value, options }) => ({
      key, label, icon, selected: value ? [value] : [],
      choices: [...[...options].map(([value, label]) => ({ value, label })),
        ...(value && !options.has(value) ? [{ value, label: '来源已移除' }] : [])],
    }));
  const selectFilter = (key: ResultFilterKey, value: string) => {
    clearSearchResult();
    work.setArtifactFilters(key === 'days' ? { days: Number(value) } : { [key]: value }, scopeProjectId);
  };
  const from = days ? Date.now() - days * 86_400_000 : 0;
  const visible = rows.flatMap(row => {
    if (row.id === searchResult) return [row];
    if ((task && task !== row.owner?.id) || (project && project !== row.projectId) || (session && session !== row.source?.id) || row.at < from) return [];
    if (!extension) return [row];
    const files = row.files.filter(file => extension === fileExtension(file.name));
    return files.length ? [{ ...row, files }] : [];
  });
  const filtered = !!(task || project || session || extension || days);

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

  const tools = (rows.length > 0 || filtered) && <div className={toolbar.bar} role="group" aria-label="成果工具栏">
    <WorkFilterButton menu={filterMenu} label="筛选成果" count={filters.filter(field => field.selected.length > 0).length} />
    <WorkFilterMenu menu={filterMenu} label="筛选成果" fields={filters} matchLabel={`${visible.length} 条匹配`}
      canClear={filtered} select={selectFilter} clearField={key => selectFilter(key, '')}
      clearAll={() => { clearSearchResult(); work.setArtifactFilters(undefined, scopeProjectId); }} />
  </div>;
  return <section className={styles.resultsPanel} aria-label="成果" aria-busy={loading} data-work-scroll="page">
    {host ? createPortal(tools, host) : tools}
    <div className={styles.resultInbox}>
      {!visible.length && <EmptyResults quiet title={filtered ? '没有匹配的成果' : '暂无成果'} />}
      {visible.map(({ id, at, owner, root, taskId, title, projectName, sourceName, deliveryVersion, result, files, canOpenDelivery }) => {
        const expanded = expandedResult === id;
        const fullResult = result ? cleanContent(result.summary).trim() : '';
        const version = deliveryVersion ? `交付 v${deliveryVersion}` : '交付记录';
        const automaticReview = owner?.handoff && (owner.handoff.status === 'armed' || owner.handoff.status === 'starting'
          || (owner.handoff.executor === 'being' && owner.handoff.callback?.delivered && owner.handoff.callback.resultId === id));
        const needsReview = owner?.stage === 'review' && !automaticReview && workReviewExecution(owner)?.resultId === id && canOpenDelivery;
        const detailProject = scopeProjectId ? undefined : projectName;
        const hasDetails = !!(fullResult || deliveryVersion || sourceName || detailProject);
        const lead = fullResult && markdownText(fullResult.split(/\n\s*\n/, 1)[0]);
        const archived = owner && deliveryVersion ? executions.get(id)?.run.files : undefined;
        const detailsId = 'work-result-' + id;
        const openDelivery = () => {
          if (!owner) return;
          work.openDelivery(owner.id, id);
          void work.markResultRead(result).catch(reportError);
        };
        const toggle = () => {
          work.expandedResult = expanded ? '' : id;
          work.changed();
          if (!expanded) void work.markResultRead(result).catch(reportError);
        };
        const actions: WorkTaskMenuAction[] = [];
        if (hasDetails) actions.push({ label: expanded ? '收起详情' : fullResult ? '查看完整结果' : '查看成果详情', icon: 'file', run: toggle });
        if (canOpenDelivery) actions.push({ label: `查看${version}`, icon: 'open', run: openDelivery });
        if (root || result) actions.push({ label: '查看执行记录', icon: 'session', run: () => work.select(taskId, id) });
        if (result) actions.push({ label: '与 Being 一起看', icon: 'conversation', run: () => void sendResult(result, title).catch(reportError) });
        const resultMenu = actions.length ? menu('成果操作', title, () => actions) : undefined;
        return <article className={styles.inboxResult} key={id} data-result-id={id} data-expanded={expanded}
          ref={searchResult === id ? targetRow : undefined} tabIndex={searchResult === id ? -1 : undefined}>
          <header className={styles.resultHead}>
            <div className={styles.resultName}>
              <h3 className={styles.resultText}>{hasDetails
                ? <button className={styles.resultTitle} type="button" title={title}
                  aria-expanded={expanded} aria-controls={detailsId} onClick={toggle}>{title}</button>
                : <span title={title}>{title}</span>}</h3>
            </div>
            {needsReview && <button className={styles.resultReview} type="button" onClick={openDelivery}>待审核</button>}
            <time className={styles.resultTime} dateTime={new Date(at).toISOString()}>{resultTime.format(at)}</time>
            {resultMenu && <WorkIconButton className={styles.resultMore} compact icon="more" label={`成果操作：${title}`}
              {...resultMenu} onClick={resultMenu.onContextMenu} />}
          </header>
          {lead && !expanded && <p className={styles.resultLead}>{lead}</p>}
          {hasDetails && <div id={detailsId} className={styles.resultPreview} hidden={!expanded}>
            {expanded && <>
              {(deliveryVersion || sourceName || detailProject) && <p className={styles.resultDetailMeta}>
                {detailProject && <span>项目 · {detailProject}</span>}
                {deliveryVersion && <span>{version}</span>}{sourceName && <span>{sourceName}</span>}
              </p>}
              {fullResult && <LocalFileDirectory.Provider value={result?.workdir || root?.workdir}>
                <ChatMessageMarkdown content={fullResult} className={styles.resultBody} onPlace={openPlace} />
              </LocalFileDirectory.Provider>}
            </>}
          </div>}
          {!!files.length && <ul className={styles.resultFiles} aria-label="交付文件">
            {files.map(file => {
              const source = archived?.find(entry => entry.path === file.path)?.source;
              return <li key={file.path}><LocalFileLink path={file.path} listCard={{ name: file.name,
                menu: menu('文件操作', file.name, () => [
                  ...(previewLocal ? [{ label: '预览', icon: 'file' as const, run: () => previewLocal(file.path) }] : []),
                  { label: '打开所在文件夹', icon: 'folder', run: () => reveal(file.path) },
                  ...(owner && source ? [{ label: '另存此版到项目', icon: 'copy' as const, run: () => void saveCopy(owner.id, id, source).catch(reportError) }] : []),
                ]),
              }} /></li>;
            })}
          </ul>}
        </article>;
      })}
      {next && <button type="button" className={styles.moreResults} disabled={loading} onClick={() => void loadEarlier()}>加载更早的成果</button>}
    </div>
  </section>;
}
