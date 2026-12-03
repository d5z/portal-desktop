import { useId, useLayoutEffect, useRef, useState } from 'react';
import { workLifecycle, workProjectGoals } from '../../../shared/work';
import type { WorkModel } from '../models/work';
import { WorkCollaborationButton, WorkCreationReceipt, WorkRecordCreate, WorkRecordField, WorkRecordListRow, WorkRecordFilter, WorkRecordSearch, WorkRecordOwner, workRecordLabels } from './work-record-fields';
import { WorkOwnershipPicker, WorkRelationPicker, WorkTaskTree } from './work-relations';
import { Icon } from '../../shared/icons/icon';
import { Dialog } from '../../shared/components/dialog';
import { IconButton } from '../../shared/components/icon-button';
import type { WorkChatSource } from '../../../shared/work';
import { WorkChatSources, WorkDecisions, WorkProjectMaterials } from './work-project-materials';
import { WorkStageMark } from './work-stage-mark';
import { WorkTaskList, type WorkTaskMenu } from './work-task-list';
import { navigateTabs } from '../../shared/lib/tab-navigation';
import { focusWorkPicker, workCompactTaskDate, workPickerKeys } from './work-task-properties';
import styles from './work.module.scss';
import { WorkDeliverySummaryList } from './work-delivery-review';

export function WorkProjectsPanel({ work, taskMenuProps, openUrl, copyLink, delegate, draft, openSource }: {
  taskMenuProps: WorkTaskMenu;
  work: WorkModel; openUrl: (url: string) => void; copyLink: (id: string) => void; delegate: () => void; draft: (title: string, id: string) => void; openSource: (source: WorkChatSource) => void;
}) {
  const actionsId = useId();
  const projectTabsId = useId();
  const [createdProject, setCreatedProject] = useState<{ id: string; name: string }>();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('active');
  const [pending, setPending] = useState<'complete' | 'cancel'>();
  const [basis, setBasis] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const project = work.project;
  const panel = useRef<HTMLElement>(null);
  const scope = project && work.projectPage === 'tasks' ? project.id : undefined;
  useLayoutEffect(() => {
    if (!scope || !panel.current) return;
    const view = work.taskSettingsFor(scope);
    panel.current.scrollTop = view.scrollTop;
    if (view.focusedId) panel.current.querySelector<HTMLButtonElement>(
      `button[data-work-item="${CSS.escape(view.focusedId)}"]`,
    )?.focus({ preventScroll: true });
  }, [work, scope]);
  const items = work.snapshot?.items || [];
  const save = async (input: object, suffix?: string) => {
    try { return await work.saveRecord('projects', project!.id, input, suffix); }
    catch (error) { if ((error as Error).message.includes('已')) await work.refresh(); throw error; }
  };
  const run = async (operation: () => Promise<unknown>) => {
    if (busy) return;
    setError(''); setBusy(true);
    try { await operation(); return true; }
    catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  };
  const ownedTasks = project ? items.filter(item => item.projectId === project.id && !item.archived) : [];
  const openTasks = ownedTasks.filter(item => workLifecycle(item) === 'open');
  const visible = work.projects.filter(row => (filter === 'archived' ? row.archived : !row.archived && (row.status || 'active') === filter) &&
    [row.name, row.description].some(text => text?.toLowerCase().includes(query.trim().toLowerCase())));
  const edit = (field: string, value: unknown, original: unknown) => save({ [field]: value, expectedFields: { [field]: original ?? null } });
  const state = project?.status || 'active';
  const action = (action: string) => run(() => save({ action, expectedStatus: state }));
  const references = project ? items.filter(row => row.referenceProjectIds?.includes(project.id) && !row.archived) : [];
  const goals = workProjectGoals(project);
  const description = project && <WorkRecordField label="范围" value={project.description} type="area"
    save={(value, original) => edit('description', value, original)} />;
  const criteria = project && <WorkRecordField label="完成条件" value={project.acceptanceCriteria?.join('\n')} type="area"
    save={(value, original) => edit('acceptanceCriteria', value.split('\n'), original === null ? null : original.split('\n'))} />;
  const rules = project && <WorkRecordField label="共享规则" value={project.sharedRules} type="area"
    save={(value, original) => edit('sharedRules', value, original)} />;
  const materials = project && <WorkProjectMaterials work={work} project={project} edit openUrl={openUrl} />;
  const decisions = project && <WorkDecisions key={project.id} work={work} kind="projects" record={project} openUrl={openUrl} edit />;
  const owner = project && <WorkRecordOwner compact value={project.assignee} save={next => edit('assignee', next, project.assignee)} />;
  const deadline = project && <WorkRecordField label="期限" value={project.dueDate} type="date" save={(value, original) => edit('dueDate', value, original)} />;
  const taskActions = project && <>
    <WorkOwnershipPicker work={work} moveTo={project.id} />
    <WorkRelationPicker label="引用已有任务" keepOpen selected={references.map(row => row.id)}
      choices={items.filter(row => !row.archived).map(row => ({
        id: row.id, name: row.title, context: work.projects.find(entry => entry.id === row.projectId)?.name || '独立任务',
      }))}
      choose={async (id, add) => { await work.workRequest(`items/${id}/references`, 'PATCH', { targetId: project.id, add }); await work.refresh(); }} />
  </>;
  const createProject = <WorkRecordCreate label="新建项目" field="项目名称" draftKey={`plan-project-draft:${work.endpoint}`}
    verify={async id => {
      setCreatedProject(await work.workRequest<{ id: string; name: string }>('projects/proj_' + id));
      await work.refresh();
    }}
    create={async (name, creationId) => {
      const created = await work.saveRecord('projects', '', { name, creationId });
      setCreatedProject({ id: created.id, name });
    }} />;
  return <section ref={panel} className={`${styles.itemsPanel} ${styles.recordPanel}`} aria-label={project ? '项目详情' : '项目列表'}
    onScroll={scope ? event => work.rememberTaskScroll(event.currentTarget.scrollTop, scope) : undefined}>
    {!work.projectId ? <>
      <header className={`${styles.recordListToolbar} ${styles.recordIndexToolbar}`}>
        <WorkRecordSearch aria-label="搜索项目" placeholder="搜索项目" value={query} onChange={event => setQuery(event.target.value)} />
        <WorkRecordFilter icon="lucide-circle-dot" aria-label="筛选项目生命周期" value={filter} onChange={event => setFilter(event.target.value)}>
          {Object.entries(workRecordLabels).map(([state, label]) => <option key={state} value={state}>{label}</option>)}
        </WorkRecordFilter>
        {(work.projects.length > 0 || work.syncError) && createProject}
      </header>
      {createdProject && <WorkCreationReceipt title={createdProject.name} label="查看项目"
        open={() => work.openProjects(createdProject.id)} dismiss={() => setCreatedProject(undefined)} />}
      {!work.snapshot ? <p role="status">{work.syncError ? '无法读取项目。' : '正在读取项目…'}</p> : visible.length ?
        <ul className={styles.recordList}>{visible.map(row =>
          <WorkRecordListRow key={row.id} icon="lucide-folder" title={row.name} onOpen={() => work.openProjects(row.id)}
            detail={row.assignee && <small>{'role' in row.assignee ? row.assignee.role === 'self' ? '本人' : 'Being' : row.assignee.display || row.assignee.townId}</small>}
            meta={<><span>{items.filter(item => item.projectId === row.id && !item.archived && workLifecycle(item) === 'open').length} 项未完成</span>
              {row.dueDate && <time dateTime={row.dueDate}>{workCompactTaskDate(row.dueDate)}</time>}</>}
            state={row.archived ? 'archived' : row.status || 'active'} status={workRecordLabels[row.archived ? 'archived' : row.status || 'active']} />)}</ul> : <div className={styles.empty}>
          {!work.projects.length ? <>
            <h3>还没有项目</h3>
            <p>用项目把同一件事的任务和资料放在一起。</p>
            {createProject}
          </> : <>
            <h3>{query || filter !== 'active' ? '没有符合条件的项目' : '还没有开放项目'}</h3>
            {(query || filter !== 'active') && <button type="button" className={styles.secondaryButton}
              onClick={() => { setQuery(''); setFilter('active'); }}>重置筛选</button>}
          </>}
        </div>}
    </> : project ? <>
      <div className={styles.projectViewHeader}>
        <nav role="tablist" aria-label="项目视图" className={styles.recordTabs} onKeyDown={navigateTabs}>
          <button type="button" role="tab" id={projectTabsId + '-overview'} aria-controls={projectTabsId + '-panel'}
            aria-selected={work.projectPage === 'overview'} tabIndex={work.projectPage === 'overview' ? 0 : -1} onClick={() => work.openProjects(project.id)}>概览</button>
          <button type="button" role="tab" id={projectTabsId + '-tasks'} aria-controls={projectTabsId + '-panel'}
            aria-selected={work.projectPage === 'tasks'} tabIndex={work.projectPage === 'tasks' ? 0 : -1} aria-label="任务"
            onClick={() => work.openProjects(project.id, 'tasks')}>
            任务
          </button>
        </nav>
        {work.projectPage === 'tasks' && <div className={styles.goalTools}>{taskActions}</div>}
      </div>
      <div id={projectTabsId + '-panel'} role="tabpanel" aria-labelledby={projectTabsId + '-' + work.projectPage}>
      {work.projectPage === 'tasks' ? <div className={styles.projectTasks} role="region" aria-label="工作任务">
        <WorkTaskList key={project.id} work={work} taskMenuProps={taskMenuProps} scope={project.id} embeddedHeader={{ title: '项目任务' }}
          scopedItems={items.filter(row => row.projectId === project.id || row.referenceProjectIds?.includes(project.id))}
          projectScope={project.id}
          references={row => row.projectId !== project.id ? `引用 · ${work.projects.find(entry => entry.id === row.projectId)?.name || '无项目'}`
            : row.referenceProjectIds?.includes(project.id) ? '也被此项目引用' : undefined}
          open={row => work.select(row.id)} renderList={(filtered, renderRow, revealMatches) => {
            const owned = filtered.filter(row => row.projectId === project.id);
            const linked = filtered.filter(row => row.projectId !== project.id);
            return <div className={styles.recordTaskSections} role="region" aria-label="任务列表">
              <section aria-label="归属任务">{linked.length > 0 && <h3>归属任务 <small>{owned.length}</small></h3>}
                {owned.length ? <WorkTaskTree work={work} items={owned} scope={project.id} renderRow={renderRow} revealMatches={revealMatches} />
                  : <p className={styles.hint}>{revealMatches && items.some(row => row.projectId === project.id && !row.archived)
                    ? '没有符合条件的归属任务。' : '还没有归属任务。'}</p>}
              </section>
              {linked.length > 0 && <section aria-label="引用任务"><h3>引用任务 <small>{linked.length}</small></h3>
                <ul className={`${styles.taskList} ${styles.planTaskList}`}>{linked.map(row => renderRow(row))}</ul>
              </section>}
            </div>;
          }} />
      </div> : <div className={styles.recordDetail}>
        <div>
          <header className={styles.recordIdentity}>
            <h2><WorkRecordField label="项目名称" value={project.name} save={(value, original) => edit('name', value, original)} /></h2>
            <WorkCollaborationButton onClick={() => draft(project.name, project.id)} />
            <IconButton className={styles.goalIconAction} label="更多项目操作" popoverTarget={actionsId} aria-haspopup="dialog">
              <Icon name="lucide-ellipsis" width="16" height="16" />
            </IconButton>
          </header>
          <div className={styles.projectFacts}>
            <span className={styles.recordListStatus}>
              <WorkStageMark stage={project.archived ? 'cancelled' : state === 'active' ? 'in_progress' : state} />
              {project.archived ? '已归档 · ' : ''}{workRecordLabels[state]}
            </span>
            {ownedTasks.length > 0 && <button type="button" className={styles.projectFactLink} onClick={() => work.openProjects(project.id, 'tasks')}>
              <Icon name="lucide-list-todo" width="15" height="15" />
              {openTasks.length > 0 ? `${openTasks.length} 项未完成` : `${ownedTasks.length} 项任务`}
            </button>}
          {work.goals.filter(goal => goals.includes(goal.id)).map(goal => <button type="button" key={goal.id} className={styles.projectFactLink}
            title={`目标 · ${goal.title}`} onClick={() => work.followRecord('goals', goal.id)}>
            <Icon name="lucide-target" width="15" height="15" /><span>{goal.title}</span>
          </button>)}
          </div>
          <WorkChatSources sources={project.chatSources} open={openSource} />
          {project.description && <section aria-label="项目范围"><h3>项目范围</h3>{description}</section>}
          {!!project.acceptanceCriteria?.length && <section aria-label="项目完成条件"><h3>完成条件</h3>{criteria}</section>}
          {!!project.materials?.length && materials}
          {!!project.decisions?.length && decisions}
          <WorkDeliverySummaryList rows={work.snapshot?.formalDeliveries?.filter(row => items.some(item => item.id === row.taskId && item.projectId === project.id))}
            open={id => work.select(id)} />
          {(project.outcomes?.length || items.some(row => row.projectId === project.id && row.acceptedResultId)) ? <section aria-label="项目当前成果">
            <h3>当前成果</h3>
            {project.outcomes?.map(row => <p key={row.resultId}>
              <button type="button" onClick={() => work.select(row.taskId, row.resultId)}>{row.title} {row.deliveryVersion && `v${row.deliveryVersion}`}</button>
            </p>)}
            <WorkRelationPicker label="引用已采用成果" selected={project.outcomes?.map(row => row.resultId) || []}
              choices={[...(project.outcomes || []).map(row => ({ id: row.resultId, name: row.title, context: row.deliveryVersion ? `v${row.deliveryVersion}` : '' })),
                ...items.filter(row => row.projectId === project.id && row.acceptedResultId &&
                  !project.outcomes?.some(result => result.resultId === row.acceptedResultId))
                  .map(row => ({ id: row.acceptedResultId!, name: row.title, context: row.acceptedDeliveryVersion ? `v${row.acceptedDeliveryVersion}` : '' }))]}
              choose={async (resultId, add) => {
                await work.workRequest(`projects/${project.id}/outcomes`, 'PATCH', { resultId, add,
                  itemId: items.find(row => row.acceptedResultId === resultId)?.id });
                await work.refresh();
              }} />
          </section> : null}
          {project.sharedRules && <section aria-label="共享规则"><h3>共享规则</h3>{rules}</section>}
          {(!project.description || !project.acceptanceCriteria?.length || !project.sharedRules || !project.materials?.length || !project.decisions?.length) &&
            <details>
              <summary className={styles.detailDisclosure}>
                <Icon name="lucide-plus" width="14" height="14" /><span>添加项目内容</span><Icon name="lucide-chevron-right" width="14" height="14" />
              </summary>
              <section>
                {!project.description && description}
                {!project.acceptanceCriteria?.length && criteria}
                {!project.materials?.length && materials}
                {!project.decisions?.length && decisions}
                {!project.sharedRules && rules}
              </section>
            </details>}
          {project.recordHistory?.some(entry => !['materials', 'decisions'].includes(entry.field)) && <details><summary>项目动态</summary>
            <ul>{[...project.recordHistory].reverse().filter(entry => !['materials', 'decisions'].includes(entry.field)).map((entry, index) => <li key={index}>
              {entry.field} · {entry.actor === 'being' ? 'Being' : '本人'} · {new Date(entry.at).toLocaleString()}<p>{String(entry.before ?? '')} → {String(entry.after ?? '')}</p>
            </li>)}</ul>
          </details>}
        </div>
        {(project.assignee || project.dueDate || project.directory) && <aside className={styles.recordProperties} aria-label="项目属性">
          <h3>属性</h3>
          {project.assignee && owner}
          {project.dueDate && deadline}
          {project.directory && <details>
            <summary className={styles.detailDisclosure}>
              <Icon name="lucide-folder" width="14" height="14" /><span>执行资源</span><Icon name="lucide-chevron-right" width="14" height="14" />
            </summary>
            <p>{project.directory}</p>
            {project.executor && <button type="button" disabled={busy}
              onClick={() => void run(() => save({}, '/execution-directory'))}>授权此目录用于执行</button>}
            <button type="button" onClick={delegate}>让 Being 安排</button>
          </details>}
        </aside>}
        <div id={actionsId} popover="auto" role="dialog" aria-label="更多项目操作" onToggle={focusWorkPicker} onKeyDown={workPickerKeys}
          className={`${styles.taskPropertyPopover} ${styles.taskActionMenu} ${styles.goalMenu}`} onClick={event => {
            if ((event.target as Element).closest('button:enabled[data-project-action]')) event.currentTarget.hidePopover();
          }}>
          {!project.directory && <button type="button" data-project-action disabled={busy}
            onClick={() => void run(() => save({}, '/execution-directory'))}>
            <Icon name="lucide-folder" width="15" height="15" />选择执行目录
          </button>}
          {!project.assignee && owner}
          {!project.dueDate && deadline}
          <div className={styles.goalMenuGroup}>
            <WorkRelationPicker label="关联目标" keepOpen selected={goals}
              choices={work.goals.filter(row => !row.archived || goals.includes(row.id)).map(row => ({ id: row.id, name: row.title, context: row.id.slice(-6) }))}
              choose={(targetId, add) => save({ targetId, add }, '/goals')} />
            <WorkRecordCreate secondary label="新建关联目标" field="希望达到的结果" create={async (title, creationId) => {
              const goal = await work.saveRecord('goals', '', { title, creationId, projectId: project.id });
              work.followRecord('goals', goal.id);
            }} />
          </div>
          <div className={styles.goalMenuGroup}>
              <button type="button" data-project-action onClick={() => copyLink(project.id)}>复制项目链接</button>
            {state === 'active' ? <>
              <button type="button" data-project-action onClick={() => { setError(''); setPending('complete'); }}>完成项目</button>
              <button type="button" data-project-action onClick={() => { setError(''); setPending('cancel'); }}>取消项目</button>
            </> : <button type="button" data-project-action disabled={busy} onClick={() => void action('reopen')}>重开项目</button>}
            <button type="button" data-project-action disabled={busy} onClick={() => void action(project.archived ? 'restore' : 'archive')}>{project.archived ? '恢复项目' : '归档项目'}</button>
          </div>
        </div>
        {pending && <Dialog open busy={busy} onClose={() => setPending(undefined)} className={styles.itemDialog}
          aria-label={pending === 'complete' ? '完成项目' : '取消项目'}>
          <form className={`dialog-form ${styles.itemEditor}`} onKeyDown={event => {
            if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
          }} onSubmit={event => {
            event.preventDefault();
            const saved = pending === 'complete' ? run(() => save({ action: 'complete', expectedStatus: state, retainOpenTasks: true, basis }))
              : action('cancel');
            void saved.then(done => { if (done) { setBasis(''); setPending(undefined); } });
          }}>
            <header className="dialog-heading"><h2>{pending === 'complete' ? '完成项目' : '取消项目'}</h2></header>
            <div className={`dialog-body ${styles.itemEditorBody}`}>
              <p>{project.name}</p>
              {openTasks.length > 0 ? <details><summary>{openTasks.length} 项未完成的任务将保留</summary>
                <ul>{openTasks.map(item => <li key={item.id}>{item.title}</li>)}</ul>
              </details> : pending === 'cancel' && <p>项目将移到已取消的项目列表。</p>}
              {pending === 'complete' && !!project.acceptanceCriteria?.length && <label>完成依据
                <textarea autoFocus rows={3} required value={basis} onChange={event => setBasis(event.target.value)} />
              </label>}
              {error && <p role="alert" className={styles.itemError}>{error}</p>}
            </div>
            <footer className="dialog-footer"><div className={styles.itemActions}>
              <button type="button" disabled={busy} autoFocus={pending === 'cancel' || !project.acceptanceCriteria?.length}
                onClick={() => setPending(undefined)}>返回</button>
              <button type="submit" disabled={busy} className={pending === 'cancel' ? styles.secondaryButton : styles.primaryButton}>
                {pending === 'complete' ? '确认完成项目' : '确认取消项目'}
              </button>
            </div></footer>
          </form>
        </Dialog>}
        {!pending && error && <p role="alert" className={styles.itemError}>{error}</p>}
      </div>}
      </div>
    </> : work.loading ? <p role="status">正在读取项目…</p> : <p role="alert">项目不存在或未同步。</p>}
  </section>;
}
