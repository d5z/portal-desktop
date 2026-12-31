import { t } from '../../locales/work';
import { WorkRequestTooLarge } from '../../../shared/work/request-size';
import type { DesktopAPI } from '../../../shared/types';
import { isActiveTaskStatus, type SceneTask } from '../../../shared/subagent/tasks';
import {
  WorkSubmissionRejected,
  workPlanVersionToken,
  workTitleFromMessage,
  type WorkModelSelection,
} from '../../../shared/work/domain';
import {
  WorkSessionStartError,
  WorkTurnChanged,
  workSessionTransport,
} from '../../../shared/work/transport';
import { checkWorkFiles } from '../../../shared/work/attachments';
import { withoutWorkReceiptInstructions } from '../../../shared/work/prompts';
import {
  missingReworkFeedback,
  reworkBoundary,
  reworkBullet,
  pendingReworkChecks,
  type ReworkCheck,
} from '../models/rework-context';
import type { SessionRunTarget, WorkModel } from '../models/work';

export class SessionRuns {
  constructor(private readonly work: WorkModel) {}
  private draftTurns = new Map<string, { id?: string }>();
  private attachmentDrafts: Record<string, File[]> = {};
  private reworkSources = new Map<string, ReturnType<typeof reworkBoundary>>();
  private reworkChecks = new Map<string, ReworkCheck[]>();
  private modelDrafts = new Map<string, WorkModelSelection | null>();
  pendingTask?: SceneTask;
  private stopTarget?: SessionRunTarget;
  private submission?: symbol;
  configure() {
    this.submission = undefined;
    this.work.sending = false;
    this.stopTarget = undefined;
    this.pendingTask = undefined;
    this.draftTurns.clear();
    this.attachmentDrafts = {};
    this.reworkSources.clear();
    this.reworkChecks.clear();
    this.modelDrafts.clear();
  }
  get sessionModel() {
    const key = this.draftKey;
    return this.modelDrafts.has(key)
      ? this.modelDrafts.get(key)
      : this.work.selected?.tasks.at(-1)?.modelSelection;
  }
  readonly selectSessionModel = (model: WorkModelSelection | null) => {
    const key = this.draftKey;
    if (!key || this.work.sending) return;
    this.modelDrafts.set(key, model);
    this.work.changed();
  };
  private beginSubmission() {
    const submission = Symbol();
    this.submission = submission;
    this.work.sending = true;
    this.work.error = '';
    this.work.changed();
    return submission;
  }
  private finishSubmission(submission: symbol) {
    if (submission !== this.submission) return;
    this.work.sending = false;
    this.work.changed();
  }
  reconcile(tasks: SceneTask[]) {
    if (this.stopTarget) {
      const target = this.stopTarget;
      const run = tasks.find((row) => row.id === target.taskId);
      if (
        run &&
        ((!isActiveTaskStatus(run.status) && run.status !== 'unknown') ||
          (target.turnId && run.latestTurnId && !run.latestTurnId.endsWith(':' + target.turnId)))
      )
        this.stopTarget = undefined;
    }
    if (tasks.some((task) => task.id === this.pendingTask?.id)) this.pendingTask = undefined;
  }
  private get draftKey() {
    return this.work.creating ? this.work.newDraftKey() : this.work.selected?.id || '';
  }
  // A Portal task is one turn. A native session keeps its task ID across turns.
  private get shownTurn() {
    const task = this.work.selected?.tasks.at(-1);
    return task?.executor
      ? this.work.details.find((row) => row.taskId === task.id)?.turns?.at(-1)?.task
      : task;
  }
  get shownTurnId() {
    // Keep actions bound to the opened result even when a continuation changes status.
    return this.work.resultTurnId || this.shownTurn?.id;
  }
  rememberDraftTurn() {
    const key = this.draftKey;
    const id = this.shownTurnId;
    if (!this.work.creating && id && !this.draftTurns.has(key) && this.work.drafts[key]?.trim())
      this.draftTurns.set(key, { id });
  }
  editDraft(key: string, text: string, turnId: string | undefined) {
    this.work.drafts[key] = text;
    const empty = !text.trim();
    if (empty) this.reworkChecks.delete(key);
    // Keep the original target across edits. A new object also distinguishes retyped text.
    if (empty && !this.attachmentDrafts[key]?.length) this.draftTurns.delete(key);
    else {
      const target = this.draftTurns.get(key);
      this.draftTurns.set(key, { id: target ? target.id : turnId });
    }
  }
  get needsTurnConfirmation() {
    const target = this.draftTurns.get(this.draftKey);
    return !!target && target.id !== this.shownTurnId;
  }
  confirmDraftTurn(key: string, turnId: string) {
    if (
      this.work.sending ||
      this.statusUnconfirmed ||
      key !== this.draftKey ||
      turnId !== this.shownTurnId
    )
      return;
    this.draftTurns.set(key, { id: turnId });
    this.work.changed();
  }
  hasNewDraft(projectId: string, executor: string) {
    const key = this.work.newDraftKey(projectId, executor);
    return !!(this.work.drafts[key]?.trim() || this.attachmentDrafts[key]?.length);
  }
  get draftAttachments(): readonly File[] {
    return this.attachmentDrafts[this.draftKey] || [];
  }
  appendReworkDraft(
    threadId: string,
    message: string,
    checks: ReworkCheck[] = [],
    serialize?: (markdown: string) => string,
  ) {
    const draft = this.work.drafts[threadId] || '';
    if (checks.length) {
      const { sources, pending } = pendingReworkChecks(
        draft,
        this.reworkChecks.get(threadId) || [],
        checks,
        serialize,
      );
      this.reworkChecks.set(threadId, sources);
      // File hints can arrive after the first draft or remain when a check changes.
      const present = new Set(draft.split('\n'));
      const paths = [...new Set(message.split('\n'))].filter((line) => !present.has(line));
      message = [paths.join('\n'), ...pending.map(reworkBullet)].filter(Boolean).join('\n\n');
      if (!message) return;
    }
    message = withoutWorkReceiptInstructions(message);
    if (!checks.length && draft.includes(message)) return;
    this.work.drafts[threadId] = [draft, message].filter(Boolean).join('\n\n');
    this.reworkSources.set(threadId, reworkBoundary(this.work.drafts[threadId]));
  }
  get missingReworkFeedback() {
    const selected = this.work.selected;
    if (this.work.creating || !selected) return false;
    return missingReworkFeedback(
      this.work.drafts[selected.id] || '',
      this.reworkSources.get(selected.id),
    );
  }
  addDraftAttachments(files: File[], target = { id: this.shownTurnId }) {
    if (!this.work.attachmentMode) throw new Error(t('executorAttachmentsUnsupported'));
    const attachments = [...this.draftAttachments, ...files];
    checkWorkFiles(this.work.attachmentMode, attachments);
    this.attachmentDrafts[this.draftKey] = attachments;
    if (!this.work.creating && !this.draftTurns.has(this.draftKey))
      this.draftTurns.set(this.draftKey, target);
    this.work.changed();
  }
  removeDraftAttachment(index: number) {
    this.attachmentDrafts[this.draftKey] = this.draftAttachments.filter(
      (_, position) => position !== index,
    );
    if (!this.draftAttachments.length && !this.work.drafts[this.draftKey]?.trim())
      this.draftTurns.delete(this.draftKey);
    this.work.changed();
  }
  private retryAction(submission: symbol, valid: () => boolean, retry: () => Promise<void>) {
    const canRetry = () =>
      this.work.submissionIssue?.canRetry === canRetry &&
      submission === this.submission &&
      this.work.ready &&
      !this.work.sending &&
      !this.statusUnconfirmed &&
      valid();
    return {
      canRetry,
      retry: async () => {
        if (!canRetry()) throw new Error(t('runStatusChanged'));
        await retry();
      },
    };
  }
  readonly createTask = async (
    sceneId: string,
    prepareDirectory?: DesktopAPI['prepareWorkSessionDirectory'],
  ) => {
    const project = this.work.draftProject;
    const draft = this.work.newDraft;
    const message = draft.trim();
    const files = this.draftAttachments;
    const draftKey = this.draftKey;
    const submittedFiles = this.attachmentDrafts[draftKey];
    const model = this.sessionModel;
    if (
      this.work.sending ||
      this.statusUnconfirmed ||
      !this.work.ready ||
      (!message && !files.length) ||
      !sceneId
    )
      return;
    if (files.length && !this.work.attachmentMode) throw new Error(t('attachmentsUnavailable'));
    const executor = this.work.executor;
    const endpoint = this.work.endpoint;
    const stillCreating = () =>
      this.work.creating &&
      this.work.draftProject?.id === project?.id &&
      this.work.executor === executor;
    const submission = this.beginSubmission();
    try {
      const directory =
        project?.directory || (await prepareDirectory?.(endpoint, sceneId, executor, project?.id));
      if (submission !== this.submission) return;
      if (this.work.refreshingSession || this.work.syncError)
        throw new Error(t('runStatusChanged'));
      if (directory === undefined) throw new Error(t('defaultFolderFailed'));
      const receipt = await workSessionTransport(executor, endpoint, sceneId).start(
        directory,
        message,
        model ?? undefined,
        files,
        !project?.directory,
      );
      if (submission !== this.submission) return;
      if (executor !== 'internal')
        this.pendingTask = {
          id: receipt.task_id,
          nativeId: receipt.task_id.slice(`agent_${executor}_`.length),
          executor,
          projectId: project?.id,
          workdir: directory || undefined,
          sceneId,
          brief: message || files[0]?.name,
          userMessage: message,
          status: 'queued',
          createdAt: Date.now(),
        };
      if (this.work.drafts[draftKey] === draft) delete this.work.drafts[draftKey];
      this.modelDrafts.delete(draftKey);
      if (this.attachmentDrafts[draftKey] === files) delete this.attachmentDrafts[draftKey];
      if (stillCreating()) {
        this.work.creating = false;
        this.work.projectId = project?.id || 'unassigned';
        this.work.filter = 'all';
        this.work.query = '';
        this.work.selectedId = receipt.task_id;
      }
      await this.work.refresh({ changed: true });
    } catch (error) {
      if (submission !== this.submission) return;
      if (error instanceof WorkSessionStartError) {
        const id = `agent_${executor}_${error.nativeId}`;
        this.work.drafts[id] = draft;
        this.attachmentDrafts[id] = files.slice();
        await this.work.refresh({ changed: true });
        if (submission !== this.submission) return;
        if (stillCreating()) this.work.select(id);
        throw new Error(t('firstMessageUnconfirmed'), { cause: error });
      }
      this.work.submissionIssue = {
        id: crypto.randomUUID(),
        executor,
        title: workTitleFromMessage(message) || project?.name || t('standaloneRunSession'),
        reason: (error as Error).message,
        sizeFailure: error instanceof WorkRequestTooLarge ? 'submission' : undefined,
        ...(error instanceof WorkSubmissionRejected &&
          this.retryAction(
            submission,
            () =>
              stillCreating() &&
              this.work.newDraft === draft &&
              this.attachmentDrafts[draftKey] === submittedFiles,
            () => this.createTask(sceneId, prepareDirectory),
          )),
      };
      throw error;
    } finally {
      this.finishSubmission(submission);
    }
  };
  get statusUnconfirmed() {
    if (this.work.refreshingSession || this.work.syncError) return true;
    if (this.work.creating) return false;
    const task = this.work.selected?.tasks.at(-1);
    if (!task) return false;
    if (this.work.detailLoading || this.work.detailFailed || task.status === 'unknown') return true;
    const shown = this.shownTurn;
    if (this.shownTurnId !== shown?.id) return true;
    if (!task.executor) return false;
    if (task.activeTurnId && task.activeTurnId !== shown?.id) return true;
    if (task.latestTurnId && task.latestTurnId !== shown?.id) return true;
    if (shown?.status === 'unknown') return true;
    if (
      (task.status === 'running' && this.work.currentAgent?.capabilities?.steer !== false) ||
      (!isActiveTaskStatus(task.status) && task.status !== 'done' && this.work.canRetryTurn(task))
    )
      return (
        !shown ||
        shown.status !== task.status ||
        !shown.id.startsWith(task.id + ':') ||
        !shown.id.slice(task.id.length + 1).trim()
      );
    return shown?.status === 'running' && !isActiveTaskStatus(task.status);
  }
  get sessionRunTarget(): SessionRunTarget | undefined {
    const selected = this.work.selected;
    const task = selected?.tasks.at(-1);
    if (!selected || !task || !isActiveTaskStatus(task.status)) return;
    const turnId =
      task.executor === 'codex'
        ? (task.activeTurnId || this.work.conversation.at(-1)?.task.id)?.split(':').at(-1)
        : undefined;
    if (task.executor === 'codex' && task.status === 'running' && (!turnId || turnId === task.id))
      return;
    return { sessionId: selected.id, taskId: task.id, turnId };
  }
  get awaitingStop() {
    return this.work.selected && this.stopTarget?.sessionId === this.work.selected.id
      ? this.stopTarget
      : undefined;
  }
  readonly stopSessionRun = async (target: SessionRunTarget, sceneId?: string) => {
    const current = this.sessionRunTarget;
    if (
      !current ||
      current.taskId !== target.taskId ||
      current.sessionId !== target.sessionId ||
      current.turnId !== target.turnId ||
      this.work.sending ||
      this.statusUnconfirmed ||
      this.awaitingStop
    )
      throw new Error(t('runStatusChanged'));
    this.stopTarget = target;
    await this.send(true, sceneId, target.turnId);
  };
  readonly send = async (cancel = false, sceneId?: string, turnId = this.shownTurnId) => {
    const selected = this.work.selected;
    if (!selected || this.work.creating || this.work.sending || this.statusUnconfirmed) return;
    const task = selected.tasks.at(-1)!;
    const submittedDraft = this.work.drafts[selected.id] || '';
    const source = this.reworkSources.get(selected.id);
    const draft =
      source && submittedDraft.startsWith(source.before + source.placeholder)
        ? (
            source.before +
            submittedDraft.slice(source.before.length + source.placeholder.length).trimStart()
          ).trim()
        : submittedDraft.trim();
    const files = this.draftAttachments;
    const steering = !cancel && task.status === 'running';
    if (
      !cancel &&
      (turnId !== this.shownTurnId ||
        this.needsTurnConfirmation ||
        this.missingReworkFeedback ||
        (!draft && !files.length) ||
        task.status === 'queued' ||
        (steering && (!this.work.ready || this.work.currentAgent?.capabilities?.steer === false)))
    )
      return;
    if (!cancel && files.length && !this.work.attachmentMode)
      throw new Error(t('attachmentDraftSaved'));
    this.rememberDraftTurn();
    const target = this.draftTurns.get(selected.id);
    const submittedFiles = this.attachmentDrafts[selected.id];
    const stillTargeted = () => {
      const latest = this.work.selected?.tasks.at(-1);
      return (
        latest?.id === task.id &&
        latest.status === task.status &&
        (!steering || this.work.currentAgent?.capabilities?.steer !== false) &&
        (!files.length || !!this.work.attachmentMode) &&
        this.shownTurnId === turnId &&
        this.draftTurns.get(selected.id) === target &&
        this.attachmentDrafts[selected.id] === submittedFiles &&
        (this.work.drafts[selected.id] || '') === submittedDraft
      );
    };
    const item = !cancel && !steering ? this.work.item : undefined;
    const goal = this.work.goalForProject(item?.projectId);
    const version = item
      ? workPlanVersionToken(item.planHistory?.at(-1)?.version || 1, goal)
      : undefined;
    const endpoint = this.work.endpoint;
    const submission = this.beginSubmission();
    try {
      await workSessionTransport(
        task.runtimeExecutor || task.executor || 'internal',
        endpoint,
        task.sceneId || sceneId,
        // Reading or uploading an attachment can outlive the view that started the send.
        (url, init) => {
          if (
            !cancel &&
            url !== 'beings://codex/thread/unsubscribe' &&
            (submission !== this.submission || this.statusUnconfirmed || !stillTargeted())
          )
            throw new WorkTurnChanged(t('runStatusChanged'));
          return fetch(url, init);
        },
      ).send(task, draft, {
        action: cancel ? 'cancel' : steering ? 'steer' : 'messages',
        modelSelection: this.modelDrafts.get(selected.id),
        files,
        planVersion: version,
        turnId,
      });
      if (submission !== this.submission) return;
      if (!cancel && !steering) this.modelDrafts.delete(selected.id);
      if (
        !cancel &&
        this.work.drafts[selected.id] === submittedDraft &&
        this.draftTurns.get(selected.id) === target
      ) {
        this.draftTurns.delete(selected.id);
        this.work.drafts[selected.id] = '';
        this.reworkSources.delete(selected.id);
        this.reworkChecks.delete(selected.id);
      }
      if (!cancel && this.attachmentDrafts[selected.id] === files)
        delete this.attachmentDrafts[selected.id];
      await this.work.refresh({ changed: true });
    } catch (error) {
      if (submission !== this.submission) return;
      if (cancel) {
        this.stopTarget = undefined;
        throw error;
      }
      if (error instanceof WorkTurnChanged) {
        if (this.work.selected?.id === selected.id && !this.statusUnconfirmed)
          await this.work.refresh({ session: true }).catch(() => {
            // SnapshotSync exposes the read failure. Keep the original rejection for the caller.
          });
        if (submission !== this.submission) return;
        throw error;
      }
      this.work.submissionIssue = {
        id: crypto.randomUUID(),
        executor: task.runtimeExecutor || task.executor || 'internal',
        title: this.work.item?.title || task.brief || t('runSessions'),
        taskId: task.id,
        inputTurnId: task.executor ? turnId : undefined,
        reason: (error as Error).message,
        sizeFailure: error instanceof WorkRequestTooLarge ? 'submission' : undefined,
        ...(error instanceof WorkSubmissionRejected &&
          this.retryAction(submission, stillTargeted, () => this.send(false, sceneId, turnId))),
      };
      throw error;
    } finally {
      this.finishSubmission(submission);
    }
  };
  readonly retry = async (task: SceneTask, sceneId: string, turnId = task.latestTurnId) => {
    if (this.work.sending) return;
    const selected = this.work.selected;
    const latest = selected?.tasks.at(-1);
    if (this.statusUnconfirmed || latest?.id !== task.id || latest.status !== task.status)
      throw new Error(t('runStatusChanged'));
    if (!this.work.canRetryTurn(latest)) throw new Error(t('retryUnavailable'));
    if (task.executor) {
      // Native sessions reuse one task ID. Some executors identify the turn only in history.
      const shown = this.shownTurnId;
      if (task === latest) turnId ??= shown;
      if (!turnId || (latest.latestTurnId && latest.latestTurnId !== turnId) || shown !== turnId)
        throw new Error(t('runStatusChanged'));
    }
    const sessionId = task.executor ? undefined : selected?.id;
    const submission = this.beginSubmission();
    try {
      const modelSelection = sessionId ? this.modelDrafts.get(sessionId) : undefined;
      await this.work.request(
        `/${task.id}/retry`,
        { modelSelection, input_turn_id: task.executor ? turnId : undefined },
        'tasks',
        sceneId || undefined,
      );
      if (submission !== this.submission) return;
      if (sessionId) this.modelDrafts.delete(sessionId);
      await this.work.refresh({ changed: true });
    } catch (error) {
      if (submission !== this.submission) return;
      this.work.submissionIssue = {
        id: crypto.randomUUID(),
        ...(error instanceof WorkSubmissionRejected &&
          this.retryAction(
            submission,
            () => {
              const current = this.work.selected?.tasks.at(-1);
              return (
                current?.id === task.id &&
                current.status === task.status &&
                this.work.canRetryTurn(current) &&
                (!task.executor || this.shownTurnId === turnId)
              );
            },
            () => this.retry(task, sceneId, turnId),
          )),
        executor: task.runtimeExecutor || task.executor || 'internal',
        title: this.work.item?.title || task.brief || t('runSessions'),
        taskId: task.id,
        inputTurnId: task.executor ? turnId : undefined,
        reason: (error as Error).message,
        sizeFailure: error instanceof WorkRequestTooLarge ? 'submission' : undefined,
      };
      throw error;
    } finally {
      this.finishSubmission(submission);
    }
  };
}
