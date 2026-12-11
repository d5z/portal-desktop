import { Dialog } from '../../shared/components/dialog';
import { WorkRelationSelect, workRelationTaskOptions } from './work-relation-select';
import { useRef, useState } from 'react';
import type { WorkProject } from '../../../shared/types';
import { workCompletion, workNeedsAttention } from '../../../shared/work';
import { Icon } from '../../shared/icons/icon';
import { WorkArtifactFile } from '../../shared/components/work-artifact-file';
import type { WorkModel } from '../models/work';
import { WorkExecutorMark } from './work-executor-mark';
import { WorkTaskRow, type WorkTaskMenu } from './work-task-row';
import { WorkOverviewProgress, workProgressGroups, type WorkProgressFilter } from './work-overview-progress';
import base from './work.module.scss';
import styles from './work-overview.module.scss';

export function WorkProjectOverview({ project, work, attachDirectory, copyDirectory, showTasks, showSessions, showResult, taskMenu, toastError }: {
  project: WorkProject;
  work: WorkModel;
  attachDirectory: () => void;
  copyDirectory: () => void;
  showTasks: () => void;
  showSessions: () => void;
  showResult: (taskId: string, resultId: string) => void;
  taskMenu: WorkTaskMenu;
  toastError: (error: unknown) => void;
}) {
  const [filter, selectFilter] = useState<WorkProgressFilter>();
  const allItems = work.snapshot?.items || [];
  const tasks = allItems.filter(item => item.projectId === project.id);
  const [organize, setOrganize] = useState<'goal' | 'task'>();
  const [selection, setSelection] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const goalOptions = work.goals.map(goal => ({ id: goal.id, title: goal.title, context: '目标' }));
  const parentIds = new Set(allItems.map(item => item.parentId));
  const moveOptions = allItems.filter(item => item.projectId !== project.id && !item.parentId && !item.workspace &&
    (!item.projectId || !parentIds.has(item.id) && !item.runIds.length));
  const begin = (relation: 'goal' | 'task') => {
    setSelection(relation === 'goal' ? project.goalId || '' : '');
    setError('');
    setOrganize(relation);
  };
  const organizeTitle = organize === 'goal' ? '修改所属目标' : '移动已有任务';
  const direct = tasks.filter(item => !item.parentId);
  const runIds = new Set(tasks.flatMap(item => item.runIds));
  const projectThreads = work.threads.filter(thread => thread.tasks[0].projectId === project.id || runIds.has(thread.id));
  const activeSessions = projectThreads.filter(thread => {
    const status = thread.tasks.at(-1)?.status;
    return status === 'queued' || status === 'running';
  }).length;
  const sessionTaskIds = new Set(projectThreads.flatMap(thread => thread.tasks.map(task => task.id)));
  const results = (work.snapshot?.recentArtifacts || []).filter(artifact =>
    runIds.has(artifact.taskId) || sessionTaskIds.has(artifact.taskId));
  const goal = work.goalForProject(project.id);
  const statusGroup = filter && workProgressGroups[filter];
  const current = statusGroup ? direct.filter(statusGroup.test)
    : [...direct].sort((a, b) => Number(workNeedsAttention(b)) - Number(workNeedsAttention(a)) || b.updatedAt - a.updatedAt).slice(0, 6);
  const rules = project.rules;
  const executor = rules?.executor || project.executor;
  return <section className={`${base.itemsPanel} ${styles.projectPane}`} aria-label="项目概览" data-work-scroll="page">
    <div className={styles.projectOverview}>
      <div className={styles.mainColumn}>
        <section className={styles.overviewSection} aria-label="项目进度">
          <h2>项目进度</h2>
          <WorkOverviewProgress progress={workCompletion(direct)} filter={filter} select={selectFilter} label="直属任务进度" />
        </section>
        <section className={styles.overviewSection} aria-label={statusGroup ? statusGroup.label + '任务' : '直属任务'}>
          <header><h2>{statusGroup ? statusGroup.label + '任务' : '直属任务'}</h2>
            {filter ? <button type="button" onClick={() => selectFilter(undefined)}>清除进度筛选</button>
              : direct.length > 0 && <button type="button" onClick={showTasks}>查看任务 <Icon name="chat-chevron-right" width="12" height="12" /></button>}
            {!filter && <button type="button" aria-haspopup="dialog" onClick={() => begin('task')}>移动已有任务</button>}
          </header>
          {current.length ? <ul className={styles.overviewRows}>{current.map(item => <WorkTaskRow key={item.id} item={item} work={work}
            menu={taskMenu(item)} open={() => work.select(item.id)} reportError={toastError} />)}</ul>
            : <p className={styles.note}>暂无直属任务。</p>}
        </section>
        {(results.length > 0 || tasks.some(item => item.artifacts.length)) && <section className={styles.overviewSection} aria-label="资料与成果">
          <h2>资料与成果</h2>
          <ul className={styles.resourceRows}>
            {results.slice(0, 5).map(result => <li key={result.resultId + result.file.path}>
              <WorkArtifactFile file={result.file} />
              {result.workItemId && tasks.some(item => item.id === result.workItemId && item.executions?.some(run => run.resultId === result.resultId)) &&
                <button type="button" onClick={() => work.openDelivery(result.workItemId!, result.resultId)}>{result.deliveryVersion ? `查看交付 v${result.deliveryVersion}` : '查看交付'}</button>}
              {sessionTaskIds.has(result.taskId) &&
                <button type="button" onClick={() => showResult(result.taskId, result.resultId)}>查看来源</button>}
            </li>)}
            {tasks.filter(item => item.artifacts.length).slice(0, 4).map(item => <li key={item.id}>
              <button type="button" title={item.title} onClick={() => work.select(item.id)}>
                {item.title} · {item.artifacts.length} 项资料
              </button>
            </li>)}
          </ul>
        </section>}
        {tasks.some(item => item.updatedAt > item.createdAt) && <section className={styles.overviewSection} aria-label="近期更新">
          <h2>近期更新</h2>
          <ul className={styles.resourceRows}>{tasks.filter(item => item.updatedAt > item.createdAt)
            .sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 4).map(item => <li key={item.id}>
              <button type="button" onClick={() => work.select(item.id)} title={item.title}>{item.title}</button>
              <time dateTime={new Date(item.updatedAt).toISOString()}>{new Date(item.updatedAt).toLocaleDateString('zh-CN')}</time>
            </li>)}</ul>
        </section>}
      </div>
      <aside className={styles.properties} aria-label="项目属性">
        <h2>属性</h2>
        <dl>
          <dt>所属目标</dt>
          <dd>{goal && <button type="button" title={goal.title} onClick={() => work.openGoals(goal.id)}>{goal.title}</button>}
            <button type="button" aria-haspopup="dialog" onClick={() => begin('goal')}>{goal ? '修改所属目标' : '关联目标'}</button></dd>
          <dt>目录</dt>
          <dd>{project.directory ? <button type="button" title={project.directory}
            onClick={copyDirectory} aria-label="复制项目目录">{project.directory}</button>
            : <button type="button" onClick={attachDirectory}>关联文件夹</button>}</dd>
          <dt>执行器</dt>
          <dd>{executor ? <WorkExecutorMark executor={executor} showName /> : '未指定'}</dd>
        </dl>
        {rules?.instruction && <section className={styles.rule}><h3>项目规则</h3><p>{rules.instruction}</p></section>}
        {rules?.handoff && <p className={styles.note}>审核 · <WorkExecutorMark executor={rules.handoff.executor} showName /></p>}
        <button className={styles.sessionLink} type="button" onClick={showSessions}>
          <Icon name="chat-clock" width="15" height="15" />执行会话
          {activeSessions > 0 && <small>{activeSessions} 个进行中</small>}
          <Icon name="chat-chevron-right" width="12" height="12" />
        </button>
      </aside>
    </div>
    {organize && <Dialog open busy={busy} onClose={() => setOrganize(undefined)} aria-labelledby="work-project-organize-title">
      <form className="dialog-form" onSubmit={async event => {
        event.preventDefault();
        if (pending.current) return;
        const task = moveOptions.find(item => item.id === selection);
        if (organize === 'task' && !task) return;
        pending.current = true;
        setBusy(true); setError('');
        try {
          if (organize === 'goal') await work.linkProject(project.id, selection, project.goalId || '');
          else if (task) await work.updateTaskFields(task, { projectId: project.id });
          setOrganize(undefined);
        } catch (reason) { setError((reason as Error).message); }
        finally { pending.current = false; setBusy(false); }
      }}>
        <header className="dialog-heading"><h2 id="work-project-organize-title">{organizeTitle}</h2></header>
        <div className="dialog-body">
          <p>{organize === 'goal' ? '项目及原有任务会保留，清空选择可解除目标归属。' : '所选任务及其子任务将移入「' + project.name + '」。'}</p>
          <WorkRelationSelect candidates={organize === 'goal' ? goalOptions : workRelationTaskOptions(work, moveOptions)}
            kind={organize === 'goal' ? '目标' : '任务'} value={selection} change={setSelection} disabled={busy} />
          {organize === 'goal' && selection && <button type="button" disabled={busy} onClick={() => setSelection('')}>清除目标</button>}
          {error && <p role="alert">{error}</p>}
        </div>
        <footer className="dialog-footer">
          <button type="button" disabled={busy} onClick={() => setOrganize(undefined)}>取消</button>
          <button type="submit" className="primary" disabled={busy || (organize === 'goal' ? selection === (project.goalId || '') : !selection)}>
            {organize === 'goal' ? selection ? '保存归属' : '解除归属' : '确认移动'}
          </button>
        </footer>
      </form>
    </Dialog>}
  </section>;
}
