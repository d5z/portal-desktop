import { marked } from "marked";
import { IntelligentAnswer } from "../../shared/intelligent-ui/answer";
import type { UIActions } from "../../shared/intelligent-ui/view";
import { Fragment, memo, type ComponentProps } from 'react';
import type { SceneTask } from '../../../shared/types';
import { splitSchedulingHint } from '../models/scheduling';
import { ChatMessageMarkdown } from '../../shared/components/markdown';
import { readWorkPlan, WorkPlan, WorkPlanLoading } from '../../shared/components/work-plan';
import { WorkConfirmation } from '../../shared/components/work-split';
import { submittedWorkSplits, type SubmittedWorkSplit, type WorkSceneProgress } from '../../../shared/work-split';
import { CommandMessageMarkdown } from './command-message';
import { placeFromURL, type PlaceTarget } from '../../shared/lib/navigation';

export const WorkGoalPlanActions = memo(function WorkGoalPlanActions({ text, open }: {
  text: string; open: (target: PlaceTarget) => void;
}) {
  if (!text.includes('beings://work/goal_')) return null;
  const goals = new Map<string, string>();
  marked.walkTokens(marked.lexer(text), token => {
    if (token.type !== 'link') return;
    const target = placeFromURL(token.href);
    if (target?.view === 'work' && target.id?.startsWith('goal_') && !goals.has(target.id))
      goals.set(target.id, token.text || target.id);
  });
  if (!goals.size) return null;
  return <div className="content" data-markdown-copy="exclude"><div className="chat-work-references">
    {Array.from(goals, ([id, title]) => <button key={id} type="button" className="chat-place-link"
      onClick={() => open({ view: 'work', id })}>
      {goals.size === 1 ? '编辑目标编排' : `编辑「${title}」的目标编排`}
    </button>)}
  </div></div>;
});

export function ScheduledMessage({ text, streaming, onPlace, intelligentUI = false, commandLabels = false, storageKey, onContinue, onSnapshot, onEdit, messageId, workScope, sendWorkPlan, workPlanReadOnlyMessage, planReceipts, planProgress }: UIActions & { planProgress?: WorkSceneProgress; planReceipts?: SubmittedWorkSplit[]; sendWorkPlan?: (text: string) => Promise<void>; workPlanReadOnlyMessage?: string; workScope?: () => string; text: string; streaming: boolean; messageId?: string; intelligentUI?: boolean; commandLabels?: boolean; onPlace?: ComponentProps<typeof ChatMessageMarkdown>['onPlace'] }) {
  const content = splitSchedulingHint(text);
  if (intelligentUI && content.text.includes('```work-plan')) {
    const blocks = marked.lexer(content.text);
    const parts = [];
    let prose = '';
    for (const [index, block] of blocks.entries()) {
      if (block.type === 'code' && block.lang === 'work-plan' && streaming) {
        parts.push(<Fragment key={index}>{prose.trim() && <ChatMessageMarkdown content={prose} className="content" onPlace={onPlace} />}
          <WorkPlanLoading /></Fragment>);
        prose = '';
        continue;
      }
      const plan = block.type === 'code' && block.lang === 'work-plan' && readWorkPlan(block.text);
      if (!plan) { prose += block.raw; continue; }
      const confirmed = planReceipts?.find(split => (split.body.match(/^【原草案名称】\n([^\n]+)/m)?.[1] || split.title) === plan.title.trim());
      parts.push(<Fragment key={index}>{prose.trim() && <ChatMessageMarkdown content={prose} className="content" onPlace={onPlace} />}
        <WorkPlan plan={plan} confirmed={confirmed} scope={workScope} send={sendWorkPlan} prepare={sendWorkPlan && onContinue}
          readOnlyMessage={workPlanReadOnlyMessage} /></Fragment>);
      prose = '';
    }
    if (parts.length) return <>{parts}{prose.trim() && <ChatMessageMarkdown content={prose} className="content" onPlace={onPlace} />}</>;
  }
  if (commandLabels && text.trimStart().startsWith('/work 我已确认')) {
    const splits = submittedWorkSplits(text);
    if (splits.length) return <>{splits.map((split, index) => {
      const record = planProgress?.records.find(row => row.title === split.title && row.body === split.body && row.scope === split.scope);
      return <WorkConfirmation key={index} split={split} record={record} overviews={record ? planProgress?.targets : undefined}
        open={onPlace && (id => onPlace({ view: 'work', id }))} />;
    })}</>;
  }
  if (intelligentUI) return <IntelligentAnswer messageId={messageId} text={content.text} streaming={streaming} onPlace={onPlace} storageKey={storageKey} onContinue={onContinue} onSnapshot={onSnapshot} onEdit={onEdit} />;
  if (commandLabels) return <CommandMessageMarkdown content={content.text} className="content" onPlace={onPlace} />;
  return <ChatMessageMarkdown content={content.text} className={`content${streaming ? ' stream-cursor' : ''}`} onPlace={onPlace} streaming={streaming} />;
}
const labels: Record<SceneTask['status'], string> = { queued: '等待执行', running: '后台执行中', done: '执行完成', failed: '执行失败', cancelled: '已取消', interrupted: '已中断', unknown: '状态同步中', budget_exhausted: '达到任务限额', timeout: '执行超时' };
export function SceneScheduling({ tasks, hint }: { tasks: SceneTask[]; hint: string }) {
  if (!tasks.length && !hint) return null;
  const active = tasks.filter(t => t.status === 'running' || t.status === 'queued').length;
  const failed = tasks.filter(t => ['failed', 'cancelled', 'interrupted', 'budget_exhausted', 'timeout'].includes(t.status)).length;
  const completed = tasks.filter(t => t.status === 'done').length;
  const unknown = tasks.filter(t => t.status === 'unknown').length;
  const summary = [active && `${active} 项进行中`, failed && `${failed} 项未完成`, unknown && `${unknown} 项状态待确认`, completed && `${completed}/${tasks.length} 项完成`].filter(Boolean).join(' · ') || '等待状态同步';
  return <section className="scene-scheduling scene-task-list" aria-label="对话调度">
    <header className="scene-task-header">
      <h4><span className={active ? 'scene-task-spinner' : ''} aria-hidden="true" />后台任务</h4>
      <span className={`scene-task-summary${failed ? ' has-failures' : ''}`} role="status">
        {summary}
      </span>
    </header>
    {hint && <pre>{hint}</pre>}
    {tasks.length > 0 && <p className="scene-task-note">任务在后台独立执行，结果会回到对应对话。</p>}
    <ul>{[...tasks].reverse().slice(0, 30).map(task => <li key={task.id} data-status={task.status}>
      <div className="scene-task-row">
        <span className="scene-task-status">{labels[task.status]}</span>
        <strong className="scene-task-brief">{task.brief || '后台子任务'}</strong>
        <time dateTime={new Date(task.createdAt).toISOString()}>{new Date(task.createdAt).toLocaleString()} · {task.id}{task.turns ? ` · ${task.turns} 轮` : ''}</time>
      </div>
      {task.error && <p className="scene-task-error">{task.error}</p>}
    </li>)}</ul>
  </section>;
}
