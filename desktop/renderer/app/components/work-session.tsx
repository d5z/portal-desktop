import { memo, useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { AppModel } from '../models/app';
import type { SceneTask, SubagentStep } from '../../../shared/types';
import { workImageAccept } from '../../../shared/work-attachments';
import { workActive, workTurnRequest, type WorkModel } from '../models/work';
import { workRoundEnd, workStartButton } from '../models/work-board';
import { Icon } from '../../shared/icons/icon';
import { IconButton } from '../../shared/components/icon-button';
import { cleanContent } from '../../shared/lib/clean-content';
import { ChatMessageMarkdown } from '../../shared/components/markdown';
import type { PlaceTarget } from '../../shared/lib/navigation';
import { LocalFileDirectory } from '../../shared/components/local-file-link';
import { RichComposer, type ComposerHandle } from '../../shared/components/rich-composer';
import { WorkspaceDrawer } from '../../shared/components/workspace-drawer';
import { ChatActivity } from '../../chat/components/messages';
import type { ActivityEntry } from '../../chat/models/chat';
import StatusMark from '../../shared/components/react-bits/status-mark/StatusMark';
import { WorkExecutorMark } from './work-executor-mark';
import { WorkModelPicker } from './work-model-picker';
import { WorkAttachmentTile } from './work-attachment';
import styles from './work.module.scss';

const WorkTurn = memo(function WorkTurn({ task, steps, request, detail, endpoint, onPlace }: { task: SceneTask; steps: SubagentStep[]; request?: string; detail: boolean; endpoint: string; onPlace: (target: PlaceTarget) => void }) {
  const outcomes = new Map(steps.filter(step => step.kind === 'tool-result').map(step => [step.callId, step]));
  const lastToolIndex = steps.map(step => step.kind).lastIndexOf('tool');
  const codex = task.executor === 'codex';
  const firstUserIndex = codex ? steps.findIndex(step => step.kind === 'started') : -1;
  const active = workActive(task);
  const statusUnknown = task.status === 'unknown';
  const renderLocalImage = useCallback((reference: string, alt: string) => {
    const path = task.workdir && !/^(?:[\\/]|[a-z]:[\\/]|~\/)/i.test(reference) ? `${task.workdir.replace(/[\\/]$/, '')}/${reference}` : reference;
    return <WorkAttachmentTile source={{ type: 'localImage', path, name: alt || reference.split(/[\\/]/).pop()! }} endpoint={endpoint} inline />;
  }, [task.workdir, endpoint]);
  const userMessage = (text?: string, attachments: NonNullable<SubagentStep['attachments']> = [], key?: number) => (
    <div key={key} className={styles.userMessage} aria-label="你的消息">
      {attachments.length > 0 && <div className={styles.historyAttachments} role="group" aria-label="消息附件">
        {attachments.map((source, index) => <WorkAttachmentTile key={index} source={source} endpoint={endpoint} executor={task.executor} sessionId={task.nativeId} />)}
      </div>}
      {text && <ChatMessageMarkdown sent content={text} className={styles.bubble} onPlace={onPlace} />}
    </div>
  );
  const activity = <ChatActivity run={{
    kind: 'run', id: task.id, start: task.createdAt, end: active || statusUnknown ? undefined : task.endedAt || steps.at(-1)?.at || task.createdAt,
    label: task.status === 'running' ? '思考中' : `这一轮${workRoundEnd[task.status]}`, hint: '', arg: '',
    waitingForReply: statusUnknown,
    status: statusUnknown ? 'waiting' : active ? (task.status === 'queued' ? 'queued' : 'thinking') : task.status === 'done' ? 'done' : task.status === 'cancelled' || task.status === 'interrupted' ? 'stopped' : 'error',
    entries: steps.flatMap<ActivityEntry>((step, index) => {
      if (step.kind === 'thinking' || (!codex && step.kind === 'message' && (active || index < lastToolIndex))) {
        const text = cleanContent(step.output || '');
        return text ? [{ type: 'think', text }] : [];
      }
      if (step.kind !== 'tool') return [];
      const outcome = outcomes.get(step.callId);
      return [{ type: 'tool', toolCallId: step.callId, name: step.name, arg: step.input?.split('\n')[0], inputDetail: step.input, resultDetail: outcome?.output, done: !!outcome, error: outcome?.failed }];
    }),
  }} />;
  const messages = steps.map((step, index) => {
    if (codex && step.kind === 'started' && index !== firstUserIndex)
      return userMessage(step.input, step.attachments, index);
    if (step.kind !== 'message' || (!codex && (active || index < lastToolIndex))) return null;
    const text = cleanContent(step.output || '');
    if (!text) return null;
    const reply = <ChatMessageMarkdown key={index} content={text} className={styles.bubble} onPlace={onPlace} renderLocalImage={renderLocalImage} />;
    return codex ? <div key={index} className={styles.assistantMessage} aria-label="执行器的消息">{reply}</div> : reply;
  });
  const notice = <>
    {task.error && <p className={styles.error} role="alert">{task.error}</p>}
    {!active && !statusUnknown && task.status !== 'done' && !task.error && <p className={styles.hint}>这一轮{workRoundEnd[task.status]}。</p>}
    {detail && !active && !statusUnknown && !steps.some(step => step.kind === 'message') && <p className={styles.hint}>这一轮没有回复，可以继续发消息。</p>}
  </>;
  return <LocalFileDirectory.Provider value={task.workdir}>
    <article className={styles.turn} aria-label="对话轮次" data-turn-id={task.id} tabIndex={-1}>
      {userMessage(request, codex ? steps[firstUserIndex]?.attachments : steps.flatMap(step => step.attachments || []))}
      {codex ? <div className={styles.codexHistory}>{activity}{messages}{notice}</div>
        : <div className={styles.assistantMessage} aria-label="执行器的消息">{activity}{messages}{notice}</div>}
    </article>
  </LocalFileDirectory.Provider>;
}, (previous, next) => previous.steps === next.steps && previous.request === next.request && previous.detail === next.detail && previous.endpoint === next.endpoint && previous.onPlace === next.onPlace && JSON.stringify(previous.task) === JSON.stringify(next.task));

/** The conversation of one execution, and the composer that starts or continues it. */
export function WorkSession({ app, work, endpoint, sceneId, onPlace, showProperties, closeProperties, refreshed }: {
  app: AppModel; work: WorkModel; endpoint: string; sceneId: string; onPlace: (target: PlaceTarget) => void;
  showProperties: boolean; closeProperties: () => void;
  /** Changes each time the reader asks for a fresh read, so the view returns to the latest round. */
  refreshed: number;
}) {
  const selected = work.selectedId ? work.selected : undefined;
  const latest = selected?.tasks.at(-1);
  const item = selected && (work.item || work.snapshot?.items?.find(row => row.runIds.includes(selected.id)));
  const projectId = work.creating ? work.newProjectId : selected?.tasks[0].projectId;
  const currentProject = work.projects.find(row => row.id === projectId);
  const workdir = latest?.workdir || currentProject?.directory;
  const structured = !!(work.goalForProject(projectId) || item?.goal || item?.specification || item?.acceptanceCriteria?.length);
  const composerRef = useRef<ComposerHandle>(null);
  const attachmentInput = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const followBottom = useRef(true);
  const conversationKey = work.creating ? 'new' : selected?.id;
  const [historyWindow, setHistoryWindow] = useState<{ id?: string; count: number }>({ count: 20 });
  const historyAnchor = useRef<{ height: number; top: number } | undefined>(undefined);
  const focusedResult = useRef('');
  const conversation = work.conversation;
  const resultIndex = work.resultTurnId ? conversation.findIndex(row => row.task.id === work.resultTurnId) : -1;
  const defaultHistoryStart = Math.max(0, conversation.length - (historyWindow.id === conversationKey ? historyWindow.count : 20));
  const historyEnd = resultIndex < 0 ? conversation.length : Math.min(conversation.length, resultIndex + 20);
  const historyStart = resultIndex < 0 ? defaultHistoryStart : Math.max(0, Math.min(resultIndex, historyEnd - 20));
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const anchor = historyAnchor.current;
    if (el && anchor) { el.scrollTop = anchor.top + el.scrollHeight - anchor.height; historyAnchor.current = undefined; }
  }, [historyStart]);
  useLayoutEffect(() => { followBottom.current = true; if (!work.resultTurnId) composerRef.current?.focus(); }, [conversationKey]);
  useLayoutEffect(() => { followBottom.current = true; }, [refreshed]);
  useLayoutEffect(() => {
    if (resultIndex >= 0 && focusedResult.current !== work.resultTurnId) {
      const turn = scrollRef.current?.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(work.resultTurnId)}"]`);
      if (turn) {
        focusedResult.current = work.resultTurnId;
        followBottom.current = false;
        turn.scrollIntoView({ block: 'start' });
        turn.focus({ preventScroll: true });
      }
      return;
    }
    if (!work.resultTurnId) focusedResult.current = '';
    if (followBottom.current && scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [conversationKey, resultIndex, work.resultTurnId, work.details, work.sending, showProperties, refreshed]);
  const draft = work.creating ? work.newDraft : selected ? work.drafts[selected.id] || '' : '';
  const draftAttachments = work.draftAttachments;
  const addAttachments = (files: FileList) => {
    if (!files.length || work.sending) return;
    try { work.addDraftAttachments(Array.from(files)); }
    catch (error) { app.toastError(error); }
  };
  const steering = latest?.status === 'running';
  // The task service is still filing the last round's result; a new message now would race it.
  const collecting = !work.creating && structured && !!item?.activeRun && latest && !workActive(latest);
  const canSubmit = !work.sending && !collecting && (!!draft.trim() || draftAttachments.length > 0) &&
    (!draftAttachments.length || !!work.attachmentMode) && (!steering || work.currentAgent?.capabilities?.steer !== false) &&
    work.ready && (work.creating ? !!work.newProjectId && !!sceneId : latest?.status !== 'queued');

  return <div className={styles.sessionLayout}>
    <div className={styles.sessionChat} data-composing={work.creating || undefined}>
      {!work.creating && <div className={styles.conversation} ref={scrollRef} onScroll={event => { const el = event.currentTarget; followBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
        <div className={styles.document}>
          {work.detailLoading && <p role="status" className={styles.hint}>正在读取对话…</p>}
          {historyStart > 0 && !work.resultTurnId && <button className={styles.loadHistory} onClick={() => {
            const el = scrollRef.current;
            historyAnchor.current = el ? { height: el.scrollHeight, top: el.scrollTop } : undefined;
            followBottom.current = false;
            setHistoryWindow(current => ({ id: conversationKey, count: current.id === conversationKey ? current.count + 20 : 40 }));
          }}>显示更早的对话（还有 {historyStart} 轮）</button>}
          {conversation.slice(historyStart, historyEnd).map(({ task, steps }, index) => {
            const input = task.userMessage || steps.find(step => step.kind === 'started')?.input || task.brief;
            const firstRunId = historyStart + index === 0 ? selected?.id : undefined;
            return <WorkTurn key={task.id} task={task} steps={steps} request={workTurnRequest(input, item, firstRunId, work.goals)} detail={!work.detailLoading} endpoint={endpoint} onPlace={onPlace} />;
          })}
          {work.resultTurnId && <button className={styles.loadHistory} onClick={() => {
            work.resultTurnId = ''; followBottom.current = true; work.changed();
          }}>返回最近轮次</button>}
          {work.sending && (draft || draftAttachments.length > 0) && (!latest || !workActive(latest)) && <div className={styles.turn}>{draft && <div className={styles.userMessage}><ChatMessageMarkdown sent content={draft} className={styles.bubble} onPlace={onPlace} /></div>}<div className={styles.progress} role="status"><StatusMark status="running" size={14} color="currentColor" fillOpacity={0} /><span>正在发送…</span></div></div>}
        </div>
      </div>}
      <div className={styles.composerDock}>
        {work.creating && <h2 className={styles.newConversation}>直接开一次执行，不建任务</h2>}
        <div className={styles.composerContext}>
          <Icon name="lucide-folder" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" />
          {work.creating && work.projects.length > 0 ? <select aria-label="在哪个项目里做" value={work.newProjectId} disabled={work.sending} onChange={event => work.selectDraftProject(event.target.value)}>{work.projects.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select>
            : <span title={currentProject?.directory || latest?.workdir}>{currentProject?.name || (work.creating ? '还没有选项目' : '没有项目')}</span>}
          {work.creating && <IconButton label="添加项目目录" disabled={work.addingProject || work.sending} onClick={() => void work.addProject(app.api).catch(app.toastError)}><Icon name="chat-plus" width="15" height="15" /></IconButton>}
        </div>
        <form className={styles.composer} onPasteCapture={event => {
          if (!event.clipboardData.files.length) return;
          event.preventDefault();
          event.stopPropagation();
          addAttachments(event.clipboardData.files);
        }} onDragOver={event => {
          if (event.dataTransfer.types.includes('Files')) event.preventDefault();
        }} onDrop={event => {
          if (!event.dataTransfer.files.length) return;
          event.preventDefault();
          addAttachments(event.dataTransfer.files);
        }} onSubmit={event => {
          event.preventDefault();
          if (canSubmit) void (work.creating ? work.createTask(sceneId) : work.send(false, sceneId)).catch(app.toastError);
        }}>
          {draftAttachments.length > 0 && <div className={styles.draftAttachments} role="group" aria-label="待发送附件">
            {draftAttachments.map((source, index) => <WorkAttachmentTile key={index} source={source} endpoint={endpoint} disabled={work.sending}
              remove={() => work.removeDraftAttachment(index)} />)}
          </div>}
          <RichComposer key={conversationKey} textareaRef={composerRef} id="work-message" aria-label={work.creating ? '发消息开始执行' : '继续和执行器对话'} placeholder={steering ? '向这一轮追加要求' : work.creating ? '描述你想完成的工作…' : '继续这项工作…'} value={draft} disabled={work.sending} onChange={value => { if (work.creating) work.newDraft = value; else if (selected) work.drafts[selected.id] = value; work.changed(); }} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.closest('form')?.requestSubmit(); } }} />
          <div className={styles.composerActions}>{work.creating ? <div className={styles.composerSelectors}>
            <select aria-label="执行器" value={work.currentExecutor} disabled={work.sending} onChange={event => { work.executor = event.target.value; work.newModel = null; work.changed(); }}>
              {!work.currentExecutor && <option value="" disabled hidden>选择可用执行器</option>}
              {work.executorChoices.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
            </select>
            {work.currentAgent?.capabilities?.models && <WorkModelPicker key={work.executor} endpoint={endpoint}
              executor={work.executor} value={work.newModel} disabled={work.sending} onChange={model => { work.newModel = model; work.changed(); }} />}
          </div> : <WorkExecutorMark executor={work.currentExecutor} showName />}<div className={styles.runActions}>
            {work.attachmentMode && <>
              <input ref={attachmentInput} aria-label="选择附件" type="file" multiple hidden accept={work.attachmentMode === 'image' ? workImageAccept : undefined}
                onChange={event => {
                  if (event.currentTarget.files) addAttachments(event.currentTarget.files);
                  event.currentTarget.value = '';
                }} />
              <IconButton label={work.attachmentMode === 'image' ? '添加图片' : '添加附件'} disabled={work.sending} onClick={() => attachmentInput.current?.click()}>
                <Icon name="lucide-paperclip" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </IconButton>
            </>}
            {latest && workActive(latest) && <IconButton type="button" label="停下这一轮" disabled={work.sending} onClick={() => void work.send(true).catch(app.toastError)}><Icon name="chat-stop" width="17" height="17" /></IconButton>}
            {latest && !workActive(latest) && latest.status !== 'done' && latest.status !== 'unknown' && <button type="button" disabled={work.sending || !work.ready || collecting} onClick={() => void work.retry(latest, sceneId).catch(app.toastError)}>{workStartButton(true)}</button>}
            {(!latest || !workActive(latest) || steering) && <IconButton className={`${styles.send} ${styles.primaryButton}`} type="submit" label={work.sending ? '正在发送' : steering ? '追加指令' : '发送'} disabled={!canSubmit}><Icon name="chat-send" width="17" height="17" /></IconButton>}
          </div></div>
        </form>
        {work.creating && work.sending && <p role="status" className={styles.hint}>正在发送…</p>}
        {collecting && <p role="status" className={styles.hint}>正在收上一轮的成果，收完可以继续。</p>}
        {!work.ready && <p className={styles.hint}>{work.currentAgent?.message || '执行器还没有准备好。'}{work.currentExecutor === 'internal' && <button type="button" onClick={() => app.openSubagentSettings()}>查看配置</button>}{work.currentAgent?.capabilities?.connect && !work.currentAgent.available && <button type="button" onClick={() => void work.connectAgent(work.currentExecutor)}>连接 {work.currentAgent.name}</button>}</p>}
        {work.connectionNotice && <p role="status" className={styles.hint}>{work.connectionNotice}</p>}
      </div>
    </div>
    {selected && latest && <WorkspaceDrawer as="aside" id="work-task-properties" className={styles.properties} aria-label="这次执行的信息" open={showProperties}>
      <header><h2>这次执行</h2><IconButton label="收起这次执行的信息" onClick={closeProperties}><Icon name="chat-close" width="15" height="15" /></IconButton></header>
      <dl>
        <div><dt>最近一轮</dt><dd>{workRoundEnd[latest.status]}</dd></div>
        <div><dt>执行器</dt><dd><WorkExecutorMark executor={work.currentExecutor} showName /></dd></div>
        <div><dt>项目</dt><dd><Icon name="lucide-folder" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" />{currentProject?.name || '没有项目'}</dd></div>
        <div><dt>对话</dt><dd>{work.detailLoading ? '读取中…' : `${conversation.length} 轮`}</dd></div>
      </dl>
      {workdir && <section><h3>工作目录</h3><p title={workdir}>{workdir.split(/[\\/]/).filter(Boolean).pop() || workdir}</p></section>}
      <details><summary>编号</summary><h3>这一轮的编号</h3><code>{latest.id}</code>{latest.session && <><h3>对话编号</h3><code>{latest.session}</code></>}</details>
    </WorkspaceDrawer>}
  </div>;
}
