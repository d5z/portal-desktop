import { Dialog } from '../../shared/components/dialog';
import { WorkRelationSelect, workRelationTaskOptions } from '../components/relation-select';
import { useId, useRef, useState } from 'react';
import type { SceneTask } from '../../../shared/subagent';
import type { WorkProject } from '../../../shared/work/types';
import { workCompletion, workNeedsAttention, type WorkAttentionEntry } from '../../../shared/work/domain';
import { cleanContent } from '../../shared/lib/clean-content';
import { markdownText } from '../../shared/components/markdown';
import { Icon } from '../../shared/icons/icon';
import { LocalFileLink } from '../../shared/components/local-file-link';
import { WorkButton, WorkIconButton } from '../components/button';
import type { WorkModel } from '../models/work';
import { WorkExecutorMark } from '../sessions/executor-mark';
import { WorkPopover } from '../components/picker';
import { WorkTaskRow, type WorkTaskMenu } from '../tasks/task-row';
import { WorkOverviewProgress, workProgressGroups, type WorkProgressFilter } from './overview-progress';
import { workResultRows } from '../components/results';
import base from '../work.module.scss';
import styles from './overview.module.scss';

export function WorkProjectOverview({ project, work, sceneId, attachDirectory, copyDirectory, showTasks, showResults, showResult, taskMenu, toastError, rowRuns, attentionById }: {
  project: WorkProject;
  work: WorkModel;
  sceneId: string;
  attachDirectory: () => void;
  copyDirectory: () => void;
  showTasks: () => void;
  showResults: () => void;
  showResult: (taskId: string, resultId: string) => void;
  taskMenu: WorkTaskMenu;
  toastError: (error: unknown) => void;
  rowRuns: ReadonlyMap<string, SceneTask>;
  attentionById: ReadonlyMap<string, WorkAttentionEntry>;
}) {
  const [filter, selectFilter] = useState<WorkProgressFilter>();
  const settingsId = useId();
  const [settingsOpen, setSettingsOpen] = useState(false);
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
  const { rows: projectResults } = workResultRows(work, project.id);
  const results: typeof projectResults = [];
  const resultOwners = new Set<string>();
  for (const row of projectResults) {
    if (row.owner && resultOwners.has(row.owner.id)) continue;
    results.push(row);
    if (row.owner) resultOwners.add(row.owner.id);
    if (results.length === 3) break;
  }
  const resourceTasks = tasks.filter(item => item.artifacts.length && !resultOwners.has(item.id)).slice(0, 4);
  const goal = work.goalForProject(project.id);
  const statusGroup = filter && workProgressGroups[filter];
  const completion = workCompletion(direct);
  const current = statusGroup ? direct.filter(statusGroup.test)
    : direct.filter(item => item.stage !== 'done' && item.stage !== 'cancelled')
      .sort((a, b) => Number(workNeedsAttention(b)) - Number(workNeedsAttention(a)) || b.updatedAt - a.updatedAt).slice(0, 5);
  const rules = project.rules;
  const executor = rules?.executor || project.executor;
  const hasSettings = goal || project.directory || executor || rules?.handoff || rules?.instruction;
  const directoryName = project.directory.split(/[\\/]/).filter(Boolean).at(-1) || project.directory;
  return <section className={`${base.itemsPanel} ${styles.projectPane}`} aria-label="项目概览" data-work-scroll="page">
    <div className={styles.projectOverview}>
      <div className={styles.overviewSections}>
        {!!completion.total && <section aria-label="项目进度">
          <WorkOverviewProgress progress={completion} filter={filter} select={selectFilter} label="直属任务进度" />
        </section>}
        {(!!current.length || filter) && <section className={styles.overviewSection} aria-label={statusGroup ? statusGroup.label + '任务' : '当前工作'}>
          <header><h2>{statusGroup ? statusGroup.label + '任务' : '当前工作'}</h2>
            {filter ? <WorkButton compact variant="secondary" onClick={() => selectFilter(undefined)}>清除进度筛选</WorkButton>
              : <WorkButton compact variant="secondary" onClick={showTasks}>查看任务</WorkButton>}
          </header>
          {!!current.length && <ul className={styles.overviewRows}>{current.map(item => <WorkTaskRow key={item.id} item={item} work={work} sceneId={sceneId}
            run={rowRuns.get(item.activeRun?.taskId || item.runIds.at(-1) || '')} attention={attentionById.get(item.id)}
            menu={taskMenu(item)} open={() => work.select(item.id)} reportError={toastError} />)}</ul>}
        </section>}
        {(results.length > 0 || resourceTasks.length > 0) && <section className={styles.overviewSection} aria-label="资料与成果">
          <header><h2>资料与成果</h2><WorkButton compact variant="secondary" onClick={showResults}>查看成果</WorkButton></header>
          <ul className={styles.resourceRows}>
            {results.map(({ id, owner, root, taskId, result, title, files, canOpenDelivery }) => {
              const summary = !files.length && result && markdownText(cleanContent(result.summary).split(/\n\s*\n/, 1)[0]).trim();
              return <li key={id} className={styles.overviewResult}>
                <div>
                  <strong title={owner?.title || title}>{owner?.title || title}</strong>
                  <div className={styles.resourceActions}>
                    {!!owner?.artifacts.length && <WorkButton compact onClick={() => work.select(owner.id)}>打开来源任务</WorkButton>}
                    {canOpenDelivery && owner && <WorkButton compact variant="secondary" onClick={() => work.openDelivery(owner.id, id)}>查看交付</WorkButton>}
                    {!canOpenDelivery && root && <WorkButton compact variant="secondary" onClick={() => showResult(taskId, id)}>查看来源</WorkButton>}
                  </div>
                </div>
                {summary && <p>{summary}</p>}
                {files.slice(0, 2).map(file =>
                  <LocalFileLink key={file.path} path={file.path} listCard={{ name: file.name }} />)}
              </li>;
            })}
            {resourceTasks.map(item => <li key={item.id} className={styles.overviewResult}>
              <div><strong title={item.title}>{item.title}</strong>
                <WorkButton compact variant="secondary" onClick={() => work.select(item.id)}>打开来源任务</WorkButton></div>
            </li>)}
          </ul>
        </section>}
        <div className={styles.projectSettings}>
          {hasSettings ? <details {...work.disclosure('project-settings')}>
            <summary>项目设置 <Icon name="chat-chevron-right" width="14" height="14" /></summary>
            <div className={styles.settingsBody}>
              <dl>
                {goal && <><dt>目标</dt><dd><WorkButton compact title={goal.title} onClick={() => work.openGoals(goal.id)}><span>{goal.title}</span></WorkButton></dd></>}
                {project.directory && <><dt>目录</dt><dd><WorkButton compact title={project.directory}
                  onClick={copyDirectory} aria-label="复制项目目录"><span>{directoryName}</span></WorkButton></dd></>}
                {executor && <><dt>执行器</dt><dd><WorkExecutorMark executor={executor} showName /></dd></>}
                {rules?.handoff && <><dt>审核</dt><dd><WorkExecutorMark executor={rules.handoff.executor} showName /></dd></>}
              </dl>
              {rules?.instruction && <section className={styles.rule}><h3>项目规则</h3><p>{rules.instruction}</p></section>}
            </div>
          </details> : <h2>项目设置</h2>}
          <WorkIconButton icon="more" compact variant="secondary" label="项目设置操作" aria-haspopup="dialog" aria-expanded={settingsOpen} popoverTarget={settingsId} />
          <WorkPopover id={settingsId} label="项目设置操作" className={base.displayMenu} width={192} align="end" initialFocus="button"
            onOpenChange={setSettingsOpen} onClick={event => {
              if ((event.target as Element).closest('button')) event.currentTarget.hidePopover();
            }}>
            <WorkButton icon="goal" aria-haspopup="dialog" onClick={() => begin('goal')}>{goal ? '修改目标' : '关联目标'}</WorkButton>
            {!project.directory && <WorkButton icon="folder" onClick={attachDirectory}>关联文件夹</WorkButton>}
            <WorkButton icon="move" aria-haspopup="dialog" onClick={() => begin('task')}>移动任务</WorkButton>
          </WorkPopover>
        </div>
      </div>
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
