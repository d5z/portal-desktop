import { PendingRuns } from './pending-runs';
import { t } from '../../locales/work';
import type { DesktopAPI } from '../../../shared/types';
import { isActiveTaskStatus, type SceneTask } from '../../../shared/subagent/tasks';
import {
  WorkSubmissionRejected,
  workPlanVersionToken,
  type WorkModelSelection,
} from '../../../shared/work/domain';
import { WorkSessionStartError, workSessionTransport } from '../../../shared/work/transport';
import { checkWorkFiles } from '../../../shared/work/attachments';
import { missingReworkFeedback, reworkBoundary } from '../models/rework-context';
import type { SessionRunTarget, WorkModel } from '../models/work';

export class SessionRuns {
  constructor(private readonly work: WorkModel) {}
  private attachmentDrafts: Record<string, File[]> = {};
  private reworkSources = new Map<string, ReturnType<typeof reworkBoundary>>();
  private modelDrafts = new Map<string, WorkModelSelection | null>();
  pendingTask?: SceneTask;
  private stopTarget?: SessionRunTarget;
  private submission?: symbol;
  pending?: PendingRuns;
  configure(scope?: string) {
    this.pending =
      scope && typeof indexedDB !== 'undefined'
        ? new PendingRuns(scope, () => this.work.changed())
        : undefined;
    this.submission = undefined;
    this.work.sending = false;
    this.stopTarget = undefined;
    this.pendingTask = undefined;
    this.attachmentDrafts = {};
    this.reworkSources.clear();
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
  hasNewDraft(projectId: string, executor: string) {
    const key = this.work.newDraftKey(projectId, executor);
    return !!(this.work.drafts[key]?.trim() || this.attachmentDrafts[key]?.length);
  }
  get attachmentKey() {
    return this.draftKey;
  }
  get unconfirmed() {
    const key = this.attachmentKey;
    return (
      this.pending?.rows.filter(
        (row) => row.target === key || (this.work.creating && row.creating),
      ) || []
    );
  }
  restoreDraft(id: string) {
    const row = this.unconfirmed.find((entry) => entry.id === id);
    if (!row || this.work.sending || row.target !== this.attachmentKey) return;
    if (this.work.creating) this.work.newDraft = row.text;
    else this.work.drafts[row.target] = row.text;
    this.attachmentDrafts[row.target] = [...row.files];
    this.work.changed();
  }
  get draftAttachments(): readonly File[] {
    return this.attachmentDrafts[this.draftKey] || [];
  }
  appendReworkDraft(threadId: string, message: string) {
    const draft = this.work.drafts[threadId] || '';
    if (draft.includes(message)) return;
    this.work.drafts[threadId] = [draft, message].filter(Boolean).join('\n\n');
    this.reworkSources.set(threadId, reworkBoundary());
  }
  get missingReworkFeedback() {
    const selected = this.work.selected;
    if (this.work.creating || !selected) return false;
    return missingReworkFeedback(
      this.work.drafts[selected.id] || '',
      this.reworkSources.get(selected.id),
    );
  }
  addDraftAttachments(files: File[]) {
    if (!this.work.attachmentMode) throw new Error(t('executorAttachmentsUnsupported'));
    const attachments = [...this.draftAttachments, ...files];
    checkWorkFiles(this.work.attachmentMode, attachments);
    this.attachmentDrafts[this.draftKey] = attachments;
    this.work.changed();
  }
  removeDraftAttachment(index: number) {
    this.attachmentDrafts[this.draftKey] = this.draftAttachments.filter(
      (_, position) => position !== index,
    );
    this.work.changed();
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
    const model = this.sessionModel;
    if (this.work.sending || !this.work.ready || (!message && !files.length) || !sceneId) return;
    if (files.length && !this.work.attachmentMode) throw new Error(t('attachmentsUnavailable'));
    const executor = this.work.executor;
    const endpoint = this.work.endpoint;
    const revision = this.work.snapshot?.connectionRevision;
    const stillCreating = () =>
      this.work.creating &&
      this.work.draftProject?.id === project?.id &&
      this.work.executor === executor;
    const submission = this.beginSubmission();
    try {
      const directory =
        project?.directory || (await prepareDirectory?.(endpoint, sceneId, executor, project?.id));
      if (submission !== this.submission) return;
      if (directory === undefined) throw new Error(t('defaultFolderFailed'));
      const start = () =>
        workSessionTransport(executor, endpoint, sceneId).start(
          directory,
          message,
          model ?? undefined,
          files,
          !project?.directory,
        );
      const receipt = this.pending
        ? await this.pending.submit(
            {
              executor,
              target: draftKey,
              creating: true,
              text: draft,
              files,
              sceneId,
              destination: [executor, directory].filter(Boolean).join(' · '),
            },
            () =>
              submission === this.submission &&
              stillCreating() &&
              this.work.snapshot?.connectionRevision === revision &&
              this.work.draftProject?.directory === project?.directory &&
              this.work.newDraft === draft &&
              this.sessionModel === model &&
              this.draftAttachments.length === files.length &&
              files.every((file, index) => this.draftAttachments[index] === file),
            start,
          )
        : await start();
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
        title: draft.trim().split('\n')[0] || project?.name || t('standaloneRunSession'),
        reason: (error as Error).message,
        retry:
          error instanceof WorkSubmissionRejected
            ? async () => {
                if (
                  submission !== this.submission ||
                  !stillCreating() ||
                  this.work.newDraft !== draft ||
                  !this.work.ready
                )
                  throw new Error(t('draftOrExecutorChanged'));
                await this.createTask(sceneId, prepareDirectory);
              }
            : undefined,
      };
      throw error;
    } finally {
      this.finishSubmission(submission);
    }
  };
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
      this.work.syncError ||
      this.awaitingStop
    )
      throw new Error(t('runStatusChanged'));
    this.stopTarget = target;
    await this.send(true, sceneId, target.turnId);
  };
  readonly send = async (cancel = false, sceneId?: string, turnId?: string) => {
    const selected = this.work.selected;
    if (!selected || this.work.sending) return;
    const task = selected.tasks.at(-1)!;
    const revision = this.work.snapshot?.connectionRevision;
    const submittedDraft = this.work.drafts[selected.id] || '';
    const draft = submittedDraft.trim();
    const files = this.draftAttachments;
    const steering = !cancel && task.status === 'running';
    if (
      !cancel &&
      (this.missingReworkFeedback ||
        (!draft && !files.length) ||
        task.status === 'queued' ||
        task.status === 'unknown')
    )
      return;
    if (!cancel && files.length && !this.work.attachmentMode)
      throw new Error(t('attachmentDraftSaved'));
    const item = !cancel && !steering ? this.work.item : undefined;
    const goal = this.work.goalForProject(item?.projectId);
    const version = item
      ? workPlanVersionToken(item.planHistory?.at(-1)?.version || 1, goal)
      : undefined;
    const endpoint = this.work.endpoint;
    const submission = this.beginSubmission();
    try {
      const submit = () =>
        workSessionTransport(task.executor || 'internal', endpoint, task.sceneId || sceneId).send(
          task,
          draft,
          {
            action: cancel ? 'cancel' : steering ? 'steer' : 'messages',
            modelSelection: this.modelDrafts.get(selected.id),
            files,
            planVersion: version,
            turnId: turnId ?? this.work.conversation.at(-1)?.task.id.split(':')[1],
          },
        );
      if (this.pending && !cancel)
        await this.pending.submit(
          {
            executor: task.executor || 'internal',
            target: selected.id,
            creating: false,
            text: submittedDraft,
            files,
            sceneId: task.sceneId || sceneId,
            destination: [task.executor || 'internal', task.id, task.workdir]
              .filter(Boolean)
              .join(' · '),
          },
          () =>
            submission === this.submission &&
            this.work.snapshot?.connectionRevision === revision &&
            this.work.selected?.tasks.at(-1)?.id === task.id &&
            this.draftAttachments.length === files.length &&
            files.every((file, index) => this.draftAttachments[index] === file) &&
            (this.work.drafts[selected.id] || '') === submittedDraft,
          submit,
        );
      else await submit();
      if (submission !== this.submission) return;
      if (!cancel && !steering) this.modelDrafts.delete(selected.id);
      if (!cancel && this.work.drafts[selected.id] === submittedDraft) {
        this.work.drafts[selected.id] = '';
        this.reworkSources.delete(selected.id);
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
      this.work.submissionIssue = {
        id: crypto.randomUUID(),
        executor: task.executor || 'internal',
        title: this.work.item?.title || task.brief || t('runSessions'),
        taskId: task.id,
        reason: (error as Error).message,
        retry:
          error instanceof WorkSubmissionRejected
            ? async () => {
                if (
                  submission !== this.submission ||
                  this.work.selected?.tasks.at(-1)?.id !== task.id ||
                  this.work.drafts[selected.id] !== submittedDraft
                )
                  throw new Error(t('draftOrSessionChanged'));
                await this.send(false, sceneId);
              }
            : undefined,
      };
      throw error;
    } finally {
      this.finishSubmission(submission);
    }
  };
  readonly moveWorkspace = async (task: SceneTask, choice?: { key: string; message: string }) => {
    const work = this.work;
    if (
      work.sending ||
      work.syncError ||
      work.selected?.tasks.at(-1)?.id !== task.id ||
      !task.canMoveWorkspace ||
      !!choice !== (task.status === 'interrupted')
    )
      throw new Error(t('runStatusChanged'));
    const submission = this.beginSubmission();
    try {
      if (!choice) this.stopTarget = this.sessionRunTarget;
      const item = work.item;
      const planVersion =
        item && choice
          ? workPlanVersionToken(
              item.planHistory?.at(-1)?.version || 1,
              work.goalForProject(item.projectId),
            )
          : undefined;
      await work.request(
        '/' + task.id + (choice ? '/messages' : '/pause'),
        choice ? { workspaceChoice: choice.key, message: choice.message } : {},
        'tasks',
        task.sceneId,
        { planVersion },
      );
      if (this.submission === submission) await work.refresh({ changed: true });
    } catch (error) {
      if (this.submission === submission) this.stopTarget = undefined;
      throw error;
    } finally {
      this.finishSubmission(submission);
    }
  };
  readonly retry = async (task: SceneTask, sceneId: string) => {
    if (this.work.sending) return;
    const selected = this.work.selected;
    const sessionId =
      !task.executor && selected?.tasks.at(-1)?.id === task.id ? selected.id : undefined;
    const submission = this.beginSubmission();
    try {
      const modelSelection = sessionId ? this.modelDrafts.get(sessionId) : undefined;
      await this.work.request(
        `/${task.id}/retry`,
        { modelSelection },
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
        retry:
          error instanceof WorkSubmissionRejected
            ? async () => {
                if (submission !== this.submission) throw new Error(t('runStatusChanged'));
                await this.retry(task, sceneId);
              }
            : undefined,
        executor: task.executor || 'internal',
        title: this.work.item?.title || task.brief || t('runSessions'),
        taskId: task.id,
        reason: (error as Error).message,
      };
      throw error;
    } finally {
      this.finishSubmission(submission);
    }
  };
}
