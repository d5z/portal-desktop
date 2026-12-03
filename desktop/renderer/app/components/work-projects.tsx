import { useLayoutEffect, useRef, useState } from 'react';
import { workLifecycle, workProjectGoals } from '../../../shared/work';
import type { WorkModel } from '../models/work';
import { WorkCollaborationButton, WorkCreationReceipt, WorkRecordCreate, WorkRecordField, WorkRecordOwner, workRecordLabels } from './work-record-fields';
import { WorkOwnershipPicker, WorkRelationPicker, WorkTaskTree } from './work-relations';
import { WorkTaskRow } from './work-task-row';
import type { WorkChatSource } from '../../../shared/work';
import { WorkChatSources, WorkDecisions, WorkProjectMaterials } from './work-project-materials';
import { WorkTaskList } from './work-task-list';
import styles from './work.module.scss';
import { WorkDeliverySummaryList } from './work-delivery-review';

export function WorkProjectsPanel({ work, openUrl, copyLink, delegate, draft, openSource }: {
  work: WorkModel; openUrl: (url: string) => void; copyLink: (id: string) => void; delegate: () => void; draft: (title: string, id: string) => void; openSource: (source: WorkChatSource) => void;
}) {
  const [createdProject, setCreatedProject] = useState<{ id: string; name: string }>();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('active');
  const [pending, setPending] = useState(false);
  const [basis, setBasis] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const project = work.project;
  const panel = useRef<HTMLElement>(null);
  const scope = project && work.projectPage === 'tasks' ? project.id : undefined;
  useLayoutEffect(() => {
    if (scope && panel.current) panel.current.scrollTop = work.taskSettingsFor(scope).scrollTop;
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
  const openTasks = project ? items.filter(item => item.projectId === project.id && workLifecycle(item) === 'open') : [];
  const visible = work.projects.filter(row => (filter === 'archived' ? row.archived : !row.archived && (row.status || 'active') === filter) &&
    [row.name, row.description].some(text => text?.toLowerCase().includes(query.trim().toLowerCase())));
  const edit = (field: string, value: unknown, original: unknown) => save({ [field]: value, expectedFields: { [field]: original ?? null } });
  const state = project?.status || 'active';
  const action = (action: string) => run(() => save({ action, expectedStatus: state }));
  const references = project ? items.filter(row => row.referenceProjectIds?.includes(project.id) && !row.archived) : [];
  const goals = workProjectGoals(project);
  return <section ref={panel} className={`${styles.itemsPanel} ${styles.recordPanel}`} aria-label={project ? '项目详情' : 'Projects'}
    onScroll={scope ? event => work.rememberTaskScroll(event.currentTarget.scrollTop, scope) : undefined}>
    {!work.projectId ? <>
      <header className={styles.recordListToolbar}>
        <label className={styles.searchField}><input aria-label="搜索项目" type="search" placeholder="搜索项目" value={query} onChange={event => setQuery(event.target.value)} /></label>
        <select aria-label="筛选项目生命周期" value={filter} onChange={event => setFilter(event.target.value)}>
          {Object.entries(workRecordLabels).map(([state, label]) => <option key={state} value={state}>{label}</option>)}
        </select>
        <WorkRecordCreate label="New Project" field="项目名称" draftKey={`plan-project-draft:${work.endpoint}`}
          verify={async id => {
            setCreatedProject(await work.workRequest<{ id: string; name: string }>('projects/proj_' + id));
            await work.refresh();
          }}
          create={async (name, creationId) => {
            const created = await work.saveRecord('projects', '', { name, creationId });
            setCreatedProject({ id: created.id, name });
          }} />
      </header>
      {createdProject && <WorkCreationReceipt title={createdProject.name} label="查看项目"
        open={() => work.openProjects(createdProject.id)} dismiss={() => setCreatedProject(undefined)} />}
      {!work.snapshot ? <p role="status">{work.syncError ? '无法读取项目。' : '正在读取项目…'}</p> : visible.length ?
        <ul className={styles.goalIndex}>{visible.map(row => <li key={row.id}><button type="button" className={styles.goalListRow} onClick={() => work.openProjects(row.id)}>
          <span className={styles.goalListName}><strong>{row.name}</strong>{row.assignee && <small>{'role' in row.assignee ? (row.assignee.role === 'self' ? '本人' : 'Being') : row.assignee.display || row.assignee.townId}</small>}</span>
          <small>{items.filter(item => item.projectId === row.id && workLifecycle(item) === 'open').length} 项未结归属任务</small>
          {row.dueDate && <time dateTime={row.dueDate}>{row.dueDate}</time>}
          <span className={styles.goalPill}>{workRecordLabels[row.archived ? 'archived' : row.status || 'active']}</span>
        </button></li>)}</ul> : <p className={styles.hint}>{query || filter !== 'active' ? '没有符合条件的项目。' : '还没有开放项目。'}</p>}
    </> : project ? <>
      <nav aria-label="项目视图" className={styles.recordTabs}>
        <button type="button" aria-pressed={work.projectPage === 'overview'} onClick={() => work.openProjects(project.id)}>Overview</button>
        <button type="button" aria-pressed={work.projectPage === 'tasks'} onClick={() => work.openProjects(project.id, 'tasks')}>Tasks</button>
      </nav>
      {work.projectPage === 'tasks' ? <div role="region" aria-label="工作任务">
        <header className={styles.recordListToolbar}>
          <button type="button" className={styles.primaryButton} onClick={() => work.openQuickTask({ kind: 'projectId', id: project.id })}>New Task</button>
          <WorkOwnershipPicker work={work} moveTo={project.id} />
          <WorkRelationPicker label="引用已有任务" keepOpen selected={references.map(row => row.id)}
            choices={items.filter(row => !row.archived).map(row => ({ id: row.id, name: row.title,
              context: (work.projects.find(entry => entry.id === row.projectId)?.name || '独立任务') + ' · ' + row.id.slice(-6) }))}
            choose={async (id, add) => { await work.workRequest(`items/${id}/references`, 'PATCH', { targetId: project.id, add }); await work.refresh(); }} />
        </header>
        <WorkTaskList key={project.id} work={work} scope={project.id} scopedItems={items.filter(row => row.projectId === project.id || row.referenceProjectIds?.includes(project.id))}
          references={row => row.referenceProjectIds?.includes(project.id) ? row.projectId === project.id ? '也被此项目引用' : '引用任务' : undefined}
          open={row => work.select(row.id)} renderList={filtered => <>
            <section aria-label="归属任务"><h3>归属任务</h3>
              {filtered.some(row => row.projectId === project.id) ? <WorkTaskTree work={work}
                items={filtered.filter(row => row.projectId === project.id)} references={references.map(row => row.id)} scope={project.id} /> : <p className={styles.hint}>暂无归属任务。</p>}
            </section>
            <section aria-label="引用任务"><h3>引用任务</h3>
              {filtered.some(row => row.projectId !== project.id) ? <ul className={styles.taskList}>
                {filtered.filter(row => row.projectId !== project.id).map(row => <WorkTaskRow key={row.id} item={row}
                  notice={'原归属 · ' + (work.projects.find(entry => entry.id === row.projectId)?.name || '无项目')} onClick={() => work.select(row.id)} />)}
              </ul> : <p className={styles.hint}>暂无引用任务。</p>}
            </section>
          </>} />
      </div> : <div className={styles.recordDetail}>
        <div>
          <h2><WorkRecordField label="项目名称" value={project.name} save={(value, original) => edit('name', value, original)} /></h2>
          <WorkCollaborationButton onClick={() => draft(project.name, project.id)} />
          <WorkChatSources sources={project.chatSources} open={openSource} />
          <section aria-label="项目范围">{project.description && <h3>项目范围</h3>}
            <WorkRecordField label="范围" value={project.description} type="area" save={(value, original) => edit('description', value, original)} />
          </section>
          <section aria-label="项目完成条件">{!!project.acceptanceCriteria?.length && <h3>完成条件</h3>}
            <WorkRecordField label="完成条件" value={project.acceptanceCriteria?.join('\n')} type="area"
              save={(value, original) => edit('acceptanceCriteria', value.split('\n'), original === null ? null : original.split('\n'))} />
          </section>
          <WorkProjectMaterials work={work} project={project} edit openUrl={openUrl} />
          <WorkDecisions key={project.id} work={work} kind="projects" record={project} openUrl={openUrl} edit />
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
          <section aria-label="共用规则">{project.sharedRules && <h3>共用规则</h3>}
            <WorkRecordField label="共用规则" value={project.sharedRules} type="area" save={(value, original) => edit('sharedRules', value, original)} />
          </section>
          {project.recordHistory?.some(entry => !['materials', 'decisions'].includes(entry.field)) && <details><summary>项目动态</summary>
            <ul>{[...project.recordHistory].reverse().filter(entry => !['materials', 'decisions'].includes(entry.field)).map((entry, index) => <li key={index}>
              {entry.field} · {entry.actor === 'being' ? 'Being' : '本人'} · {new Date(entry.at).toLocaleString()}<p>{String(entry.before ?? '')} → {String(entry.after ?? '')}</p>
            </li>)}</ul>
          </details>}
        </div>
        <aside className={styles.recordProperties} aria-label="Project Properties">
          <h3>Properties</h3>
          <p>{project.archived ? '已归档 · ' : ''}{workRecordLabels[state]}</p>
          <WorkRecordOwner value={project.assignee} save={next => edit('assignee', next, project.assignee)} />
          <WorkRecordField label="期限" value={project.dueDate} type="date" save={(value, original) => edit('dueDate', value, original)} />
          {work.goals.filter(goal => goals.includes(goal.id)).map(goal => <button type="button" key={goal.id} onClick={() => work.openGoals(goal.id)}>{goal.title}</button>)}
          <WorkRelationPicker label="关联目标" keepOpen selected={goals}
            choices={work.goals.filter(row => !row.archived || goals.includes(row.id)).map(row => ({ id: row.id, name: row.title, context: row.id.slice(-6) }))}
            choose={(targetId, add) => save({ targetId, add }, '/goals')} />
          <WorkRecordCreate secondary label="新建关联目标" field="希望达到的结果" create={async (title, creationId) => {
            const goal = await work.saveRecord('goals', '', { title, creationId, projectId: project.id });
            work.openGoals(goal.id);
          }} />
          <details><summary>执行资源</summary>
            {project.directory ? <p>{project.directory}{project.executor && ' · 已导入'}</p>
              : <><p>尚未配置执行目录</p><button type="button" disabled={busy} onClick={() => void run(() => save({}, '/execution-directory'))}>配置执行目录</button></>}
            {project.executor && <button type="button" disabled={busy} onClick={() => void run(() => save({}, '/execution-directory'))}>登记此执行目录</button>}
            {project.directory && <button type="button" onClick={delegate}>让 Being 安排</button>}
          </details>
          <button type="button" onClick={() => copyLink(project.id)}>复制项目链接</button>
          {state === 'active' ? <>
            <button type="button" onClick={() => setPending(true)}>完成项目</button>
            <button type="button" disabled={busy} onClick={() => void action('cancel')}>取消项目</button>
          </> : <button type="button" disabled={busy} onClick={() => void action('reopen')}>重开项目</button>}
          <button type="button" disabled={busy} onClick={() => void action(project.archived ? 'restore' : 'archive')}>{project.archived ? '恢复项目' : '归档项目'}</button>
          {pending && <form onSubmit={event => {
            event.preventDefault();
            void run(() => save({ action: 'complete', expectedStatus: state, retainOpenTasks: true, basis })).then(done => { if (done) setPending(false); });
          }}>
            {!!openTasks.length && <><p>以下 {openTasks.length} 项任务将保留未结</p><ul>{openTasks.map(item => <li key={item.id}>{item.title}</li>)}</ul></>}
            {!!project.acceptanceCriteria?.length && <label>完成依据<textarea required value={basis} onChange={event => setBasis(event.target.value)} /></label>}
            <button type="submit" disabled={busy}>确认完成项目</button>
            <button type="button" onClick={() => setPending(false)}>返回</button>
          </form>}
          {error && <p role="alert" className={styles.itemError}>{error}</p>}
        </aside>
      </div>}
    </> : work.loading ? <p role="status">正在读取项目…</p> : <p role="alert">项目不存在或未同步。</p>}
  </section>;
}
