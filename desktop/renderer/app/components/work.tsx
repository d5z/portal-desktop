import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppModel } from '../models/app';
import { WorkBoardModel, workLookTogether, type WorkTaskView } from '../models/work-board';
import type { WorkAssignee, WorkGoal, WorkUiState } from '../models/work-view';
import { useModel } from '../../shared/hooks/use-model';
import { Icon } from '../../shared/icons/icon';
import { IconButton } from '../../shared/components/icon-button';
import { Dialog } from '../../shared/components/dialog';
import { workDraftLink, type PlaceTarget } from '../../shared/lib/navigation';
import { SplitChatToggle } from './navigation';
import { WorkAutomation, WorkProjectAutomation } from './work-automation';
import { WorkBoard } from './work-board';
import { WorkGoalsPanel, workGoalSections } from './work-goals';
import { WorkPanelBoundary } from './work-panel-boundary';
import { WorkImports } from './work-imports';
import { WorkProblemNote } from './work-notices';
import { WorkRulesEntry } from './work-rules';
import { WorkSession } from './work-session';
import { WorkStatusShareDialog } from './work-status-share';
import { WorkExecutorMark } from './work-executor-mark';
import type { WorkBoardHost } from './work-task-detail';
import styles from './work.module.scss';

/** What to ask the Being about a task, by where the task stands. */
const askBeing: Record<WorkUiState, (task: string) => string> = {
  doing: task => `帮我看看 ${task} 现在做到哪了。`,
  queued: task => `帮我看看 ${task} 为什么还没开始，开工前还缺什么。`,
  waiting_you: task => `帮我看看 ${task} 现在要我定什么。`,
  waiting_others: task => `帮我看看 ${task} 卡在哪儿了，接下来怎么办？`,
  waiting_check: task => `帮我看看 ${task} 做好的结果，符合之前说的要求吗？`,
  done: task => `帮我看看 ${task} 最后做成了什么。`,
  cancelled: task => `说说 ${task} 取消前做了哪些事。`,
};

/** The Work place: the task board, plus the conversation of one execution, long-running goals and imports. */
export function Work({ app }: { app: AppModel }) {
  const work = useModel(app.work);
  const board = useModel(useMemo(() => new WorkBoardModel(app.work), [app.work]));
  const endpoint = app.snapshot?.settings.endpoint || '';
  const sceneId = app.snapshot?.chatScene?.scene_id || '';
  const beingId = app.town.live?.beingId || (app.snapshot?.settings.being || '').trim();
  const beingName = app.town.displayName?.trim() || beingId || 'Being';
  if (board.being?.id !== beingId || board.being?.display !== beingName) board.being = beingId ? { kind: 'being', id: beingId, display: beingName } : undefined;
  board.sceneId = sceneId;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [showProperties, setShowProperties] = useState(false);
  const [refreshed, setRefreshed] = useState(0);
  const [sharing, setSharing] = useState<{ id: string; endpoint: string }>();
  const [deleting, setDeleting] = useState<{ id: string; title: string; endpoint: string }>();
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [newGoal, setNewGoal] = useState(false);
  const openPlace = useCallback(({ view, id }: PlaceTarget) => {
    if (view === 'work') app.openWork(id);
    else app.navigate(view, id);
  }, [app]);

  useEffect(() => {
    work.configure(endpoint);
    setDeleting(undefined);
    setSharing(undefined);
    if (!endpoint) return;
    void board.load();
    const stopWork = work.watch(app.api), stopBoard = board.watch();
    return () => { stopWork(); stopBoard(); };
  }, [work, board, app.api, endpoint]);

  const session = work.selectedId ? work.selected : undefined;
  const latest = session?.tasks.at(-1);
  const inSession = !work.importing && (work.creating || !!work.selectedId);
  const goalView = work.panel === 'goals' && !work.importing && !inSession;
  const onBoard = !work.importing && !inSession && !goalView;
  // 「＋目标」 opens the goals with a blank one to fill in. Leaving the goals forgets that.
  useEffect(() => { if (!goalView) setNewGoal(false); }, [goalView]);
  // Links that open a project land on 全部, narrowed to that project.
  // 「规则与设置」 gives way to whatever else is opened: an execution, the goals, the imports. A task opened from a link
  // already takes its place; this puts it away so that it does not come back when the task is closed.
  const rulesPutAway = board.rulesShown && (!onBoard || !!work.itemId);
  useEffect(() => { if (rulesPutAway) board.closeRules(); }, [board, rulesPutAway]);
  const linkedProject = onBoard && !work.itemId ? work.projectId : '';
  useEffect(() => {
    if (!linkedProject) return;
    board.showProject(linkedProject);
    work.projectId = '';
  }, [board, work, linkedProject]);

  const sessionItem = session && (work.item || work.snapshot?.items?.find(item => item.runIds.includes(session.id)));
  const sessionTitle = session?.tasks[0].brief?.split('\n')[0] || '没有标题的执行';
  const codexThread = session?.tasks[0].executor === 'codex' ? session.tasks[0].nativeId : undefined;
  const goalSections = goalView ? workGoalSections(work.goals, board.tasks) : undefined;
  const activeGoal = goalView ? work.goal || (!work.goalId ? goalSections!.advancing[0] || goalSections!.completed[0] || goalSections!.archived[0] : undefined) : undefined;
  const title = work.importing ? '导入 / 同步' : work.creating ? '直接开一次执行' : work.selectedId ? sessionItem?.title || sessionTitle
    : goalView ? activeGoal?.title || '目标' : onBoard && board.rulesOpen ? '规则与设置' : board.task?.item.title || (board.page === 'all' ? '全部任务' : '任务');
  // 全部 is one step in from the home, like a task is: 返回 leaves it.
  const inDetail = work.importing || inSession || goalView || !!work.itemId || (onBoard && (board.rulesOpen || board.page === 'all'));
  const back = () => {
    if (work.importing) work.back();
    else if (onBoard && board.rulesOpen) board.closeRules();
    else if (work.selectedId && work.itemId) work.select(work.itemId);
    else if (onBoard && !work.itemId && board.page === 'all') board.show('home');
    else { if (goalView) work.goalId = ''; work.projectId = ''; work.openPanel('items'); }
    headingRef.current?.focus({ preventScroll: true });
  };

  const goalContext = activeGoal;
  useEffect(() => {
    if (app.view === 'work') app.workspace.scenes.update({ status: work.error ? 'error' : work.loading ? 'loading' : 'ready',
      scope: `Work；通过 portal_exec 的 @task 命令记任务、派发、判定和交代去向，用法看 @task help${goalContext ? `；当前目标 ${goalContext.title}（${goalContext.id}）` : ''}${work.itemId ? `；当前任务 ID ${work.itemId}，就是 @task 的 item_id` : ''}`,
      count: work.threads.length });
  }, [app, goalContext, work.threads.length, work.error, work.loading, work.itemId]);

  const draft = (text: string, origin?: string) => void app.run(() => app.draftWorkMessage(text, origin));
  const discuss = (task: WorkTaskView) => {
    const { item } = task;
    const runId = item.activeRun?.taskId || item.runIds.at(-1);
    const origin = work.snapshot?.tasks.find(row => row.id === runId)?.sceneId || item.launches?.at(-1)?.sceneId;
    draft(askBeing[task.state](workDraftLink(item.title, item.id, { kind: 'state', value: task.state })), origin);
  };
  const discussGoal = (goal?: WorkGoal) => draft(goal ? `一起看看 ${workDraftLink(goal.title, goal.id)} 做到哪了。` : '/work 帮我创建一个目标：');
  const copy = (value: string, label: string) => void app.run(async () => {
    await app.api.copyText(value);
    app.toast(`${label}已复制`, true);
  });
  // The sample tasks have no page to open and nothing to write to: a goal of theirs is not among the goals of the Being.
  const host: WorkBoardHost = {
    ...(board.mode === 'live' ? {
      openGoal: id => work.openGoals(id),
      newGoal: () => { setNewGoal(true); work.openGoals(); },
      openRun: id => { work.select(id); work.projectId = ''; },
      taskActions: task => [
        { label: workLookTogether(task.item.owner), run: () => discuss(task) },
        { label: '分享状态给其他 Being', run: () => setSharing({ id: task.item.id, endpoint }) },
        { label: '复制链接', run: () => copy(`beings://work/${task.item.id}`, '任务链接') },
        { label: '删除任务', danger: true, run: () => { setDeleteError(''); setDeleting({ id: task.item.id, title: task.item.title, endpoint }); } },
      ],
      taskSettings: task => <>
        <WorkAutomation key={task.item.id + ':handoff'} item={task.item} work={work} sceneId={sceneId} kind="handoff" />
        <WorkAutomation key={task.item.id + ':wakeup'} item={task.item} work={work} sceneId={sceneId} kind="wakeup" />
      </>,
      projectSettings: id => {
        const project = work.projects.find(row => row.id === id);
        return project && <WorkProjectAutomation key={id} project={project} work={work} />;
      },
    } : {}),
  };
  const sharingTask = sharing?.endpoint === endpoint ? board.tasks.find(task => task.item.id === sharing.id) : undefined;
  async function deleteTask() {
    if (!deleting || deleting.endpoint !== endpoint || deleteBusy) return;
    setDeleteBusy(true);
    setDeleteError('');
    try {
      await work.deleteItem(deleting.id);
      setDeleting(undefined);
      headingRef.current?.focus({ preventScroll: true });
    } catch (error) { setDeleteError((error as Error).message); }
    finally { setDeleteBusy(false); }
  }
  const stale = !!work.snapshot && !!work.syncError;
  const goHome = () => {
    setNewGoal(false);
    work.goalId = '';
    work.projectId = '';
    work.openPanel('items');
    board.show('home');
  };

  return <div className={styles.work}>
    <header className={styles.header}>
      {inDetail && <IconButton label="返回" onClick={back}><Icon name="back" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" /></IconButton>}
      <div className={styles.breadcrumb}>
        {endpoint && <button type="button" className={styles.workspaceLabel} aria-label="Work 首页" onClick={() => { work.projectId = ''; work.openPanel('items'); board.show('home'); }}>Work</button>}
        {endpoint && <Icon className={styles.breadcrumbArrow} name="chat-chevron-right" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" />}
        {session && <WorkExecutorMark executor={work.currentExecutor} />}
        <h1 id="view-title" ref={headingRef} tabIndex={-1} title={endpoint ? title : undefined}>{endpoint ? title : 'Work'}</h1>
      </div>
      <div className={styles.headerActions}>
        {/* On the board whatever it shows: the home, 全部, a task, the sample tasks. */}
        {endpoint && onBoard && <WorkRulesEntry board={board} />}
        {endpoint && session && <IconButton className={styles.refreshSession} label="重读这次执行" title={work.refreshingSession ? '正在重读…' : undefined}
          aria-busy={work.refreshingSession} aria-disabled={work.refreshingSession} onClick={() => void work.refresh({ session: true }).then(() => {
            if (work.resultTurnId) { work.resultTurnId = ''; work.changed(); }
            setRefreshed(value => value + 1);
          }).catch(app.toastError)}>
          <Icon name="lucide-refresh-cw" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </IconButton>}
        {endpoint && !work.importing && <>
          <IconButton className={styles.displayTrigger} label="更多" popoverTarget="work-display-settings" aria-haspopup="dialog"><Icon name="chat-more" width="17" height="17" /></IconButton>
          <div id="work-display-settings" className={styles.displayMenu} popover="auto" role="dialog" aria-label="更多"
            onToggle={event => {
              if (event.newState !== 'open') return;
              Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
                .find(button => button.getClientRects().length)?.focus();
            }}
            onClick={event => { if ((event.target as HTMLElement).closest('button:not(:disabled)')) event.currentTarget.hidePopover(); }}>
            <WorkPanelBoundary name="更多" onHome={goHome}>
            {codexThread && <button type="button" onClick={() => void app.run(() => app.api.openCodexThread(codexThread))}>
              <Icon name="chat-external-link" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" />在 Codex 打开
            </button>}
            {session && sessionItem && <button type="button" onClick={() => work.select(sessionItem.id)}>打开所属任务</button>}
            {session && latest && <button type="button" disabled={work.detailLoading}
              onClick={() => draft(`一起看看 ${workDraftLink(sessionItem?.title || sessionTitle, sessionItem?.id || latest.id)} 做得怎么样。`, latest.sceneId)}>
              <Icon name="rail-chat" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" />{workLookTogether(sessionItem?.owner)}
            </button>}
            <div className={styles.displayMenuHeading} data-separated={!!(codexThread || (session && sessionItem) || (session && latest)) || undefined}>设置</div>
            <button type="button" disabled={work.addingProject} onClick={() => void work.addProject(app.api).catch(app.toastError)}>
              <Icon name="lucide-folder" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" />添加项目目录
            </button>
            <button type="button" disabled={work.importLoading || work.importSaving} onClick={() => void work.openImports()}><Icon name="chat-download" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" />导入 / 同步</button>
            <button type="button" onClick={() => app.openWorkAgentSettings()}><Icon name="lucide-sliders-horizontal" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" />执行器连接</button>
            </WorkPanelBoundary>
          </div>
        </>}
        {session && <IconButton className={styles.propertiesToggle} label={showProperties ? '收起这次执行的信息' : '展开这次执行的信息'}
          aria-expanded={showProperties} aria-controls="work-task-properties" onClick={() => setShowProperties(!showProperties)}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M16 4v16" /></svg>
        </IconButton>}
        <SplitChatToggle expanded={app.chatSplitOpen} onToggle={app.toggleChatSplit} icon="rail-chat" />
        <IconButton label="关闭 Work" onClick={app.closePlace}><Icon name="chat-close" width="17" height="17" /></IconButton>
      </div>
    </header>
    {endpoint && (work.error || stale) && <div className={styles.notice}>
      <WorkProblemNote problem={work.error ? { what: '刚才那一步没有做成', why: work.error, next: '点「再试一次」重读任务；还不行就在「更多」里看执行器连接。' }
        : { what: '任务没有更新，现在看到的是上一次读到的', why: work.syncError, next: '点「再试一次」重读。' }}>
        <button type="button" onClick={() => { work.error = ''; void board.retry(); }}>再试一次</button>
      </WorkProblemNote>
    </div>}
    {!endpoint ? <div className={styles.empty}><h2>连接 Being，开始工作</h2><button onClick={() => app.showSettings()}>连接 Being</button></div>
      : <section className={styles.detail} aria-label="Work">
        {work.importing ? <WorkPanelBoundary name="导入" onHome={goHome}>{work.importCatalog ? <WorkImports key={work.endpoint} work={work} catalog={work.importCatalog} />
          : <div className={styles.empty}>
            {work.importLoading ? <h2>正在读同步清单…</h2> : <WorkProblemNote problem={{ what: '同步清单读不出来', why: work.importError || '任务服务没有说明原因', next: '点「再试一次」重读，或点「返回」回到任务。' }} />}
            <button onClick={() => void work.openImports()} disabled={work.importLoading}>再试一次</button><button onClick={back}>返回</button>
          </div>}</WorkPanelBoundary>
          : inSession ? <WorkPanelBoundary name="这次执行" onHome={goHome}>{work.creating || session ? <WorkSession app={app} work={work} endpoint={endpoint} sceneId={sceneId} onPlace={openPlace}
            showProperties={showProperties} closeProperties={() => setShowProperties(false)} refreshed={refreshed} />
            : <div className={styles.notice}>{work.loading ? <p role="status">正在读这次执行…</p> : <WorkProblemNote problem={{
              what: '打不开这次执行的对话', why: work.snapshot ? '它不在当前读到的记录里，可能还没同步过来' : work.syncError || '任务服务还没有接通',
              next: '点左上角的返回回到任务；或在「更多」里点「导入 / 同步」。' }} />}</div>}</WorkPanelBoundary>
          : goalView ? <WorkPanelBoundary name="目标" onHome={goHome}><WorkGoalsPanel key={work.endpoint} work={work} creating={newGoal} being={board.being} tasks={board.tasks} events={board.data.events}
            openProject={id => { board.showProject(id); work.openPanel('items'); }} openTask={id => work.select(id)}
            addDirectory={goalId => void work.addProject(app.api, goalId).catch(app.toastError)} discuss={discussGoal} toastError={app.toastError} /></WorkPanelBoundary>
          : <WorkBoard board={board} host={host} onHome={goHome} />}
      </section>}
    {sharingTask && <WorkPanelBoundary name="分享状态" onHome={goHome}><WorkStatusShareDialog key={sharingTask.item.id} task={sharingTask} self={app.town.live?.beingId} close={() => setSharing(undefined)}
      prepare={(recipient: WorkAssignee, content) => {
        const link = workDraftLink(sharingTask.item.title, sharingTask.item.id, { kind: 'share', value: recipient.townId });
        const body = content.split('\n').map(line => `> ${line}`).join('\n');
        return app.draftWorkMessage(`请私信「${recipient.display || recipient.townId}」，分享 ${link} 的当前状态。\n\n${body}`);
      }} /></WorkPanelBoundary>}
    <WorkPanelBoundary name="删除任务" onHome={goHome}><Dialog className={`utility-dialog ${styles.deleteDialog}`} open={!!deleting && deleting.endpoint === endpoint} busy={deleteBusy}
      aria-labelledby="work-delete-title" onClose={() => setDeleting(undefined)} dismissOnBackdrop>
      <h2 id="work-delete-title">删除任务？</h2>
      <p className="utility-subtitle">「{deleting?.title}」会从任务列表里移除。它的执行对话、成果和文件都会留着。</p>
      {deleting && work.snapshot?.items?.some(row => row.parentId === deleting.id) && <p className="utility-subtitle">它下面的子任务会移到上一级。</p>}
      {deleteError && <p className={styles.itemError} role="alert">{deleteError}</p>}
      <div className={styles.deleteActions}>
        <button type="button" className={styles.secondaryButton} autoFocus disabled={deleteBusy} onClick={() => setDeleting(undefined)}>不删了</button>
        <button type="button" className={`${styles.secondaryButton} ${styles.deleteTask}`} disabled={deleteBusy} onClick={() => void deleteTask()}>{deleteBusy ? '删除中…' : '确认删除'}</button>
      </div>
    </Dialog></WorkPanelBoundary>
  </div>;
}
