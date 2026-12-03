import { ChatCollaboration } from '../../shared/components/work-collaboration';
import { Icon } from '../../shared/icons/icon';
import { IntelligentAnswer } from "../../shared/intelligent-ui/answer";
import type { UIActions } from "../../shared/intelligent-ui/view";
import { type ComponentProps } from 'react';
import type { SceneTask } from '../../../shared/types';
import { splitSchedulingHint } from '../models/scheduling';
import { ChatMessageMarkdown } from '../../shared/components/markdown';
import { readWorkPlan, WorkPlan } from '../../shared/components/work-plan';
import { WorkConfirmation } from '../../shared/components/work-split';
import { submittedWorkSplits, type WorkSplitView } from '../../../shared/work-split';
import { CommandMessageMarkdown } from './command-message';

const workFences = new Set(['work-plan', 'work-suggestion', 'work-handoff']);

export function ScheduledMessage({ text, streaming, onPlace, intelligentUI = false, commandLabels = false, storageKey, onContinue, onSnapshot, onEdit, messageId, workScope, collaborationOrigin, legacyPlan, splitRecords }: UIActions & { workScope?: () => string; legacyPlan?: { send?: (message: string) => Promise<void>; proposalSeq?: number; submitted?: boolean }; splitRecords?: WorkSplitView[]; collaborationOrigin?: { endpoint: string; sceneId: string }; text: string; streaming: boolean; messageId?: string; intelligentUI?: boolean; commandLabels?: boolean; onPlace?: ComponentProps<typeof ChatMessageMarkdown>['onPlace'] }) {
  const content = splitSchedulingHint(text);
  if (commandLabels && text.trimStart().startsWith('/work 我已确认')) {
    const splits = submittedWorkSplits(text);
    if (splits.length) return <>{splits.map((split, index) => <WorkConfirmation key={index} split={split}
      targets={splitRecords?.find(record => record.title === split.title && record.body === split.body && record.scope === split.scope)?.targets}
      open={onPlace && (id => onPlace({ view: 'work', id }))} />)}</>;
  }
  if (intelligentUI) {
    const extensions = /work-(?:plan|suggestion|handoff)/.test(content.text) ? workFences : undefined;
    return <IntelligentAnswer messageId={messageId} text={content.text} streaming={streaming} onPlace={onPlace} storageKey={storageKey}
      onContinue={onContinue} onSnapshot={onSnapshot} onEdit={onEdit} extensions={extensions}
      renderExtension={extensions && ((language, source) => {
        if (streaming || language === 'work-handoff') return null;
        if (language === 'work-suggestion') return collaborationOrigin && /^[0-9a-f]{32}$/.test(source.trim())
          ? <ChatCollaboration {...collaborationOrigin} id={source.trim()} openTask={onPlace && (id => onPlace({ view: 'work', id }))} /> : null;
        const plan = readWorkPlan(source);
        return plan ? <WorkPlan plan={plan} scope={workScope} prepare={onEdit && onContinue} {...legacyPlan} /> : <ChatMessageMarkdown content={source} />;
      })} />;
  }
  if (commandLabels) return <CommandMessageMarkdown content={content.text} className="content" onPlace={onPlace} />;
  return <ChatMessageMarkdown content={content.text} className={`content${streaming ? ' stream-cursor' : ''}`} onPlace={onPlace} streaming={streaming} />;
}
const labels: Record<SceneTask['status'], string> = { queued: '排队中', running: '正在执行', done: '执行完成', failed: '执行失败', cancelled: '已取消', interrupted: '已中断', unknown: '状态待核对', budget_exhausted: '达到任务限额', timeout: '执行超时' };
export function SubagentReceipt({ task, hasLaterReply, onOpen }: { task: SceneTask; hasLaterReply: boolean; onOpen?: () => void }) {
  const delivery = !task.sceneId ? '原派发记录缺少场景，可按任务 ID 查看结果' : task.callback === 'sent' ? 'Heart 已接收' :
    task.callback === 'pending' ? '正在回传 Heart' : 'Heart 回传未确认';
  const preview = task.error || task.resultPreview;
  const quietOutput = hasLaterReply && task.status === 'done' && task.callback === 'sent';
  return <div className="work-collaboration-receipt" aria-label="后台任务回执">
    <div className="work-receipt-line">
      <Icon name="terminal" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" />
      {onOpen ? <button type="button" className="work-receipt-link" title="查看执行详情" onClick={onOpen}>{task.brief?.split('\n')[0] || '后台子任务'}</button>
        : <strong>{task.brief?.split('\n')[0] || '后台子任务'}</strong>}
      <small>{labels[task.status]}</small>
      <details className="work-receipt-disclosure"><summary>执行回执</summary>
        {quietOutput && preview && <p>{preview}</p>}<p>{delivery}</p>
      </details>
    </div>
    {!quietOutput && preview && <p>{preview}</p>}
  </div>;
}

export function SceneScheduling({ tasks, hint }: { tasks: SceneTask[]; hint: string }) {
  if (!tasks.length && !hint) return null;
  const active = tasks.filter(t => t.status === 'running' || t.status === 'queued').length;
  const failed = tasks.filter(t => ['failed', 'cancelled', 'interrupted', 'budget_exhausted', 'timeout'].includes(t.status)).length;
  const completed = tasks.filter(t => t.status === 'done').length;
  const unknown = tasks.filter(t => t.status === 'unknown').length;
  const summary = [active && `${active} 项进行中`, failed && `${failed} 项未完成`, unknown && `${unknown} 项状态待确认`, completed && `${completed}/${tasks.length} 项完成`].filter(Boolean).join(' · ') || '等待状态同步';
  return <section className="scene-scheduling scene-task-list" aria-label="场景调度">
    <header className="scene-task-header">
      <h4><span className={active ? 'scene-task-spinner' : ''} aria-hidden="true" />后台任务</h4>
      <span className={`scene-task-summary${failed ? ' has-failures' : ''}`} role="status">
        {summary}
      </span>
    </header>
    {hint && <pre>{hint}</pre>}
    {tasks.length > 0 && <p className="scene-task-note">任务在后台独立执行，结果会回到对应场景。</p>}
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
