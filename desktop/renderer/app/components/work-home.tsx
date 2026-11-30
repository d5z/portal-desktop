import type { AppModel } from '../models/app';
import { workSessionStages, workStatus } from '../models/work';
import { workStages } from '../../../shared/work';
import { Icon } from '../../shared/icons/icon';
import { IconButton } from '../../shared/components/icon-button';
import { WorkExecutorMark } from './work-executor-mark';
import { WorkStageMark } from './work-stage-mark';
import styles from './work.module.scss';

const taskDate = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

export function WorkHome({ app }: { app: AppModel }) {
  const { work } = app;
  const items = work.snapshot?.items || [];
  const projects = new Map(work.projects.map(project => [project.id, project.name]));
  const hiddenRuns = new Set([...(work.snapshot?.removedItemRunIds || []), ...(work.snapshot?.hiddenProjectSessionIds || []), ...items.flatMap(item => item.runIds)]);
  const recent = [
    ...items.map(item => ({ id: item.id, title: item.title, project: projects.get(item.projectId), executor: item.executor,
      stage: item.stage, status: workStages[item.stage], at: item.updatedAt })),
    ...work.threads.filter(thread => !hiddenRuns.has(thread.id)).map(({ id, tasks }) => {
      const first = tasks[0];
      const latest = tasks.at(-1)!;
      return { id, title: first.brief?.split('\n', 1)[0] || '子智能体工作', project: projects.get(first.projectId || ''), executor: first.executor || 'internal',
        stage: workSessionStages[latest.status], status: workStatus[latest.status], at: latest.endedAt || latest.createdAt };
    }),
  ].sort((a, b) => b.at - a.at).slice(0, 6);
  const canSend = !!work.homeDraft.trim() && !work.homeSending && !!app.chatSource && !app.chatLoading;

  return <section className={styles.workHome} aria-label="Work 首页">
    <div className={styles.homeContent}>
      <h2>今天想完成什么？</h2>
      <form className={styles.homeComposer} aria-label="让 Being 安排任务" onSubmit={event => {
        event.preventDefault();
        if (canSend) void app.sendWorkHomeMessage().catch(app.toastError);
      }}>
        <textarea aria-label="描述要交给 Being 的任务" aria-describedby="work-home-mode" placeholder="描述你想完成的工作…" value={work.homeDraft} maxLength={15900}
          disabled={work.homeSending} onChange={event => { work.homeDraft = event.target.value; work.changed(); }}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }} />
        <div className={styles.homeComposerBar}>
          <div className={styles.homeComposerMeta}>
            <span id="work-home-mode" className={styles.homeWorkContext} title="默认使用 /work 任务上下文">
              <Icon name="rail-work" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" />/work
            </span>
            <span><Icon name="rail-chat" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" />Being 主对话</span>
          </div>
          <IconButton className={`${styles.homeSend} ${styles.primaryButton}`} type="submit"
            label={work.homeSending ? '正在交给 Being' : '发送给 Being'} disabled={!canSend}>
            <Icon name="chat-send" width="17" height="17" />
          </IconButton>
        </div>
      </form>
      {(!app.chatSource || app.chatLoading) && <p className={styles.homeConnection} role="status">Being 主对话正在连接。</p>}
      <section className={styles.homeRecent} aria-labelledby="work-home-recent">
        <header>
          <h3 id="work-home-recent" className={styles.detailSectionTitle}><Icon name="chat-clock" width="15" height="15" strokeWidth="1.5" />最近任务</h3>
          <button type="button" aria-label="查看全部任务" onClick={() => work.selectProject('')}>全部任务<Icon name="chat-chevron-right" width="13" height="13" /></button>
        </header>
        {recent.length ? <ul>{recent.map(task => <li key={task.id}>
          <button className={styles.homeTask} type="button" data-stage={task.stage} onClick={() => work.select(task.id)}>
            <WorkExecutorMark executor={task.executor} />
            <span className={styles.homeTaskName}><strong title={task.title}>{task.title}</strong>{task.project && <small><Icon name="lucide-folder" width="12" height="12" strokeWidth="1.5" /><span>{task.project}</span></small>}</span>
            <span className={styles.homeTaskState}><WorkStageMark stage={task.stage} />{task.status}</span>
            <time dateTime={new Date(task.at).toISOString()}>{taskDate.format(task.at)}</time>
            <Icon className={styles.homeTaskArrow} name="chat-chevron-right" width="14" height="14" />
          </button>
        </li>)}</ul> : <p className={styles.homeNoTasks}>暂无任务。你可以在上方把第一项工作交给 Being。</p>}
      </section>
    </div>
  </section>;
}
