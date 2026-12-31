import { t } from '../../locales/work';
import { t as subagentText } from '../../locales/subagent';
import { awaitingResult, rootTaskId } from '../queries/tasks';
import { pluginWorkQuestion } from '../plugin-views';
import { randomUUID } from 'node:crypto';
import { constants, copyFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { isActiveTaskStatus } from '../../../shared/subagent/tasks';
import { deliveryFileReference } from '../../../shared/files/local';
import {
  pendingDelivery,
  workArtifactFolders,
  workFileVersionKey,
} from '../../../shared/work/artifacts';
import type { WorkArtifactSource } from '../../../shared/work/types';
import { workRequestId } from '../../../shared/work/location';
import { normalizeTownDisplay, validTownIdentity } from '../../../shared/town/identity';
import {
  workDirectoryKey,
  workDispatchStatus,
  workRunQuestions,
  beingReviewState,
  workLatestDelivery,
  workReviewExecution,
  workRunScene,
  workQuestionMatchesRun,
  workStages,
  workVerdicts,
  type WorkDeliveryFile,
  type WorkItem,
  type WorkOrderGroup,
  type WorkQuestion,
  type WorkStage,
} from '../../../shared/work/domain';
import {
  archiveWorkDelivery,
  archiveWorkResult,
  DeliveryArchive,
  compareWorkFiles,
  executionFiles,
  inDeliveryScope,
  workDeliveryFileLimit,
} from '../deliveries';
import { AgentError } from '../../agent-bridge/protocol';
import { applyWorkOutcome, queueBlocker, setWorkStage, supplementWorkDelivery } from '../execution';
import { workSnapshot } from '../queries/snapshot';
import { reviewDelivery } from '../queries/results';
import { startItem } from '../runs/dispatch';
import { expireNativeRequest } from '../runs/checks';
import { checkClose, activeRunRoots, requireWorkPrerequisites } from '../runs/lifecycle';
import { applyAutomation } from '../runs/automation';
import { runGroupRequest } from './groups';
import { deletionBlocked, removeItems } from './projects';
import { portalCapability } from '../portal';
import type { WorkState } from '../runtime';
import { savePlan } from './plan';
import {
  checkWorkDependencyCycle,
  creationRequest,
  linkWorkGoal,
  reviewFollowUp,
  savedCreation,
} from '../items';
import { saveTask } from './save-task';
import { readItem } from './read-item';
import { choiceAnswers, choiceTarget, delegateChoice, isChoiceGrant } from '../delegation';
import { answerBlocker } from './blockers';

export async function itemRequest(
  ctx: WorkState,
  request: Request,
  pathname: string,
  endpoint: string,
  headers: Record<string, string>,
  local: boolean,
): Promise<Response> {
  const [, , , , id, action, requestId] = pathname.split('/');
  if (action === 'run-groups')
    return runGroupRequest(ctx, request, endpoint, id, requestId, headers);
  const query = new URL(request.url).searchParams;
  const overview = query.get('view') === 'overview';
  if (id?.startsWith('work_') && !action && request.method === 'DELETE') {
    const item = (await ctx.items.read(endpoint)).items.find((row) => row.id === id);
    if (!item) throw new AgentError(t('workItemNotFound'), 404);
    const nativeIds = item.runIds.filter((run) => run.startsWith('agent_'));
    const [internal, native] = await Promise.all([
      item.runIds.some((run) => run.startsWith('sub_')) ? ctx.host.readTasks() : undefined,
      nativeIds.length ? ctx.host.bridge?.snapshot(nativeIds) : undefined,
    ]);
    const activeRuns = activeRunRoots([...(internal?.tasks || []), ...(native?.tasks || [])]);
    await ctx.updateRequest(endpoint, request, (current) => {
      const saved = current.items.find((row) => row.id === id);
      if (!saved) throw new AgentError(t('workItemNotFound'), 404);
      if (deletionBlocked(ctx, endpoint, saved, current, activeRuns))
        throw new AgentError(t('waitBeforeDeleting'), 409);
      removeItems(current, [saved]);
    });
    return Response.json({ id }, { headers });
  }
  if (id === 'plan' && request.method === 'POST') return savePlan(ctx, request, endpoint, headers);
  if (id === 'order' && request.method === 'POST') {
    const input = await request.json();
    const anchorId = input?.before ?? input?.after;
    const stage: WorkStage | undefined = input?.stage;
    const group: WorkOrderGroup | undefined = input?.group;
    const scope = input?.scope as
      { field: 'none' | WorkOrderGroup['field']; value: string; parentId?: string } | undefined;
    if (
      typeof input?.id !== 'string' ||
      typeof anchorId !== 'string' ||
      input.id === anchorId ||
      (input.before !== undefined && input.after !== undefined) ||
      (stage !== undefined
        ? typeof stage !== 'string' ||
          !Object.hasOwn(workStages, stage) ||
          input.after !== undefined
        : !anchorId) ||
      (group !== undefined &&
        (!group ||
          !['projectId', 'stage', 'priority', 'dueDate'].includes(group.field) ||
          typeof group.value !== 'string'))
    )
      throw new AgentError(t('chooseAValidTaskPosition'), 400);
    if (
      scope !== undefined &&
      (!scope ||
        !stage ||
        group !== undefined ||
        !['none', 'stage', 'projectId', 'priority', 'dueDate'].includes(scope.field) ||
        typeof scope.value !== 'string' ||
        (scope.parentId !== undefined && typeof scope.parentId !== 'string'))
    )
      throw new AgentError(t('chooseAValidSortGroup'), 400);
    const inScope = (row: WorkItem) =>
      !scope ||
      ((scope.field === 'none' || row[scope.field] === scope.value) &&
        (scope.parentId === undefined || row.parentId === scope.parentId));
    const updated = await ctx.updateRequest(endpoint, request, async (current) => {
      const item = current.items.find((row) => row.id === input.id);
      const anchor = current.items.find(
        (row) =>
          row.id === anchorId &&
          (scope ? inScope(row) : stage === undefined || row.stage === stage),
      );
      if (
        !item ||
        (scope && (item.stage !== stage || !inScope(item))) ||
        (anchorId && !anchor) ||
        (group && (item[group.field] !== group.value || anchor?.[group.field] !== group.value))
      )
        throw new AgentError(t('dropPositionChanged'), 409);
      if (!scope && stage !== undefined && stage !== item.stage) {
        await checkClose(ctx, endpoint, [item], stage, current);
        delete item.dispatch;
        setWorkStage(item, stage);
      }
      current.items.splice(current.items.indexOf(item), 1);
      const index = anchor
        ? current.items.indexOf(anchor) + (input.after !== undefined ? 1 : 0)
        : current.items.length;
      current.items.splice(index, 0, item);
      return item;
    });
    return Response.json(updated, { headers });
  }
  if (id === 'batch' && request.method === 'POST') {
    const { ids, stage } = await request.json();
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      ids.length > 200 ||
      !ids.every((id) => typeof id === 'string') ||
      typeof stage !== 'string' ||
      !Object.hasOwn(workStages, stage)
    )
      throw new AgentError(t('batchStatusRequired'), 400);
    const wanted = new Set(ids);
    const updated = await ctx.updateRequest(endpoint, request, async (current) => {
      const items = current.items.filter((item) => wanted.has(item.id));
      if (items.length !== wanted.size) throw new AgentError(t('someTasksNoLongerExist'), 404);
      await checkClose(ctx, endpoint, items, stage as WorkStage, current);
      for (const item of items) {
        if (item.stage !== stage) delete item.dispatch;
        setWorkStage(item, stage as WorkStage);
      }
      return items;
    });
    return Response.json(updated, { headers });
  }
  if (request.method === 'GET')
    return readItem(ctx, endpoint, await ctx.items.read(endpoint), id, action, query, headers);
  if (!action && ((request.method === 'POST' && !id) || (request.method === 'PATCH' && id)))
    return saveTask(ctx, request, endpoint, id, headers, overview);
  if (action === 'goals') {
    if (request.method !== 'PATCH') return new Response(null, { status: 405, headers });
    const input = await request.json().catch(() => null);
    if (
      !input ||
      typeof input.add !== 'boolean' ||
      Object.keys(input).some((key) => key !== 'goalId' && key !== 'add')
    )
      throw new AgentError(t('goalRequired'), 400);
    return Response.json(
      await ctx.updateRequest(endpoint, request, (data) =>
        linkWorkGoal(data, id, input.goalId, input.add),
      ),
      {
        headers,
      },
    );
  }
  if (action === 'assignee') {
    if (request.method !== 'PATCH') return new Response(null, { status: 405, headers });
    const input = await request.json();
    const assignee = input?.assignee;
    if (
      assignee !== null &&
      (!validTownIdentity(assignee?.townId) || !assignee.townId.startsWith('t_'))
    )
      throw new AgentError(t('invalidAssignee'), 400);
    const updated = await ctx.updateRequest(endpoint, request, (current) => {
      const item = current.items.find((row) => row.id === id);
      if (!item) throw new AgentError(t('workItemNotFound'), 404);
      if (assignee === null) delete item.assignee;
      else
        item.assignee = {
          townId: assignee.townId,
          display: normalizeTownDisplay(assignee.display) || undefined,
        };
      item.updatedAt = Date.now();
      return item;
    });
    return Response.json(updated, { headers });
  }
  if (
    !action ||
    (request.method !== 'POST' && !(action === 'dispatch' && request.method === 'PATCH'))
  )
    return new Response(null, { status: 405, headers });
  const data = await ctx.items.read(endpoint);
  const item = data.items.find((row) => row.id === id);
  if (!item) throw new AgentError(t('workItemNotFound'), 404);
  const input = await request.json().catch(() => {
    throw new AgentError(t('submitAValidJsonBody'), 400);
  });
  if (action === 'retry-archive') {
    if (typeof input?.resultId !== 'string' || !input.resultId || Object.keys(input).length !== 1)
      throw new AgentError(t('archiveResultRequired'), 400);
    const target = (state: typeof data) => {
      const owner = state.items.find((row) => row.id === id);
      const run = owner?.executions?.at(-1);
      const result = state.results.find((row) => row.id === input.resultId);
      if (
        !owner ||
        owner.stage !== 'delivery_failed' ||
        !run?.deliveryError ||
        run.resultId !== input.resultId ||
        run.deliveryVersion ||
        result?.workItemId !== id ||
        result.status !== 'done' ||
        !result.deliveryError ||
        run.taskId !== result.taskId ||
        workRunQuestions(owner).length ||
        ctx.startingItems.has(endpoint + ':' + id) ||
        workDispatchStatus(owner) ||
        awaitingResult(owner, state)
      )
        throw new AgentError(t('deliveryStatusChanged'), 409);
      return { owner, run, result };
    };
    const original = target(data);
    // Copy outside the ledger lock. An overlapping retry, dispatch or cancellation
    // can win the race, so bind the manifest only after rechecking the same turn.
    await using batch = new DeliveryArchive();
    const archived = await archiveWorkResult(
      ctx.projectDirectory,
      original.result,
      original.owner,
      batch,
    );
    const applyRetry = (state: typeof data) => {
      const { owner, run, result } = target(state);
      if (archived.deliveryError) {
        result.deliveryError = run.deliveryError = archived.deliveryError;
        owner.updatedAt = Date.now();
        return { error: archived.deliveryError };
      }
      delete result.deliveryError;
      delete run.deliveryError;
      result.files = run.files = archived.files;
      result.deliveryVersion = run.deliveryVersion =
        (workLatestDelivery(owner)?.deliveryVersion ?? 0) + 1;
      applyWorkOutcome(state, result, owner);
      return {
        id,
        resultId: result.id,
        stage: owner.stage,
        deliveryVersion: run.deliveryVersion,
      };
    };
    const receipt = await ctx.updateRequest(endpoint, request, applyRetry, batch);
    return Response.json(receipt, { status: 'error' in receipt ? 409 : 200, headers });
  }
  // A note or question and its retry receipt must commit in the same WorkItems update.
  const appendRequest =
    input?.request_id !== undefined &&
    (action === 'notes' || (action === 'questions' && input.id === undefined))
      ? creationRequest(
          action,
          action === 'notes'
            ? { id, value: input.value }
            : { id, prompt: input.prompt, options: input.options, blocking: input.blocking },
          request.headers.get('X-Work-Scene') ?? undefined,
          undefined,
          input.request_id,
          undefined,
        )
      : undefined;
  if (action === 'questions') {
    if (input?.action === 'delegate') {
      if (!local || request.headers.has('X-Work-Scene') || overview)
        return new Response(null, { status: 403, headers });
      ctx.checkRequest(endpoint, request.signal);
      return Response.json(delegateChoice(ctx, endpoint, data, item, input.id), { headers });
    }
    const grantId = isChoiceGrant(input?.id) ? input.id : undefined;
    if (grantId) {
      const grant = ctx.choiceGrants.get(grantId);
      const scene = request.headers.get('X-Work-Scene');
      if (
        !grant ||
        grant.endpoint !== endpoint ||
        grant.itemId !== id ||
        grant.sceneId !== scene ||
        !ctx.host.sceneIds().includes(scene) ||
        input.action !== 'answer' ||
        overview
      )
        throw new AgentError(t('answerChanged'), 409);
      const target = choiceTarget(ctx, data, item, grant.questionId);
      if (!target || target.sceneId !== scene) throw new AgentError(t('answerChanged'), 409);
      const answers = choiceAnswers(target.questions, input.answer);
      if (!target.native)
        return answerBlocker(ctx, endpoint, request, headers, {
          id: grant.questionId,
          action: 'retry',
          answers,
        });
      input.id = grant.questionId;
      input.answer = answers[0];
    }
    if (
      input?.id === undefined &&
      input?.blocking === true &&
      (await portalCapability(ctx.current()).catch(() => undefined))?.questionCallbacks !== true
    )
      throw new AgentError(t('blockerReceiptsUnsupported'), 503);
    let sendAnswer: (() => Promise<boolean>) | undefined;
    const question = await ctx.updateRequest(endpoint, request, (state) => {
      const owner = state.items.find((row) => row.id === id);
      if (!owner) throw new AgentError(t('taskNotFound'), 404);
      const prior = savedCreation(state, appendRequest);
      if (prior) {
        const existing = owner.questions?.find((row) => row.id === prior);
        if (!existing) throw new AgentError(t('questionNotFound'), 404);
        return existing;
      }
      if (owner.stage === 'done' || owner.stage === 'cancelled')
        throw new AgentError(t('theTaskHasEnded'), 409);
      if (input?.id === undefined) {
        const options = input?.options ?? [];
        if (
          typeof input?.prompt !== 'string' ||
          !input.prompt.trim() ||
          input.prompt.length > 1000 ||
          (input.blocking !== undefined && typeof input.blocking !== 'boolean') ||
          !Array.isArray(options) ||
          options.length > 8 ||
          !options.every((v) => typeof v === 'string' && v.trim() && v.length <= 200)
        )
          throw new AgentError(t('questionOptions'), 400);
        const question: WorkQuestion = {
          id: randomUUID(),
          prompt: input.prompt.trim(),
          options: [...new Set<string>(options.map((v) => v.trim()))],
          status: 'open',
        };
        if (input.blocking) {
          if (owner.workflow && !owner.workflow.callback)
            throw new AgentError(t('questionDuringReview'), 409);
          const taskId = owner.activeRun?.taskId || owner.runIds.at(-1);
          const sceneId = workRunScene(owner, taskId);
          const source = request.headers.get('X-Work-Scene');
          if (
            !taskId ||
            !sceneId ||
            !ctx.host.sceneIds().includes(sceneId) ||
            (source && source !== sceneId)
          )
            throw new AgentError(t('questionSource'), 409);
          if (ctx.startingItems.has(endpoint + ':' + id))
            throw new AgentError(t('questionDuringStart'), 409);
          question.resume = { taskId, sceneId, submittedAt: owner.activeRun?.submittedAt };
          if (owner.stage === 'review') setWorkStage(owner, 'blocked');
        }
        (owner.questions ??= []).push(question);
        if (appendRequest)
          (state.creations ??= {})[appendRequest.key] = {
            id: question.id,
            fingerprint: appendRequest.fingerprint,
          };
        owner.updatedAt = Date.now();
        return question;
      }
      const question = owner.questions?.find((row) => row.id === input.id);
      if (!question) throw new AgentError(t('questionNotFound'), 404);
      if (grantId && (question.status !== 'open' || !ctx.choiceGrants.has(grantId)))
        throw new AgentError(t('answerChanged'), 409);
      const resume = question.resume;
      if (resume?.native) {
        const source = request.headers.get('X-Work-Scene');
        if (source && source !== resume.sceneId) throw new AgentError(t('questionSource'), 409);
        if (question.status !== 'answered' && !workQuestionMatchesRun(owner, resume))
          throw new AgentError(subagentText('nativeRequestExpired'), 409);
      }
      if (question.status === 'answered') {
        if (
          input.action === 'answer' &&
          typeof input.answer === 'string' &&
          input.answer.trim() === question.answer
        )
          return question;
        throw new AgentError(t('alreadyAnswered'), 409);
      }
      if (input.action === 'defer') question.status = 'deferred';
      else if (input.action === 'reopen') question.status = 'open';
      else if (
        input.action === 'answer' &&
        typeof input.answer === 'string' &&
        input.answer.trim() &&
        input.answer.length <= 2000
      ) {
        if (resume?.native) {
          const broker = ctx.host.bridge?.nativeRequests;
          if (!broker) throw new AgentError(subagentText('nativeRequestExpired'), 409);
          sendAnswer = broker.prepareAnswer(endpoint, owner.id, resume, input.answer.trim());
          // This reply continues the same native call. Do not schedule a second run.send.
          resume.resumedTaskId = resume.taskId;
        } else if (ctx.startingItems.get(endpoint + ':' + id)?.answersLocked)
          throw new AgentError(t('answerDuringDispatch'), 409);
        question.status = 'answered';
        question.answer = input.answer.trim();
      } else throw new AgentError(t('answerLength'), 400);
      owner.updatedAt = Date.now();
      return question;
    });
    if (sendAnswer && !(await sendAnswer())) {
      // The original call closed while the ledger was being written. Persist this
      // on its own endpoint even if the renderer disconnected in the meantime.
      const native = question.resume!.native!;
      await ctx.items.update(endpoint, (state) => {
        const owner = state.items.find((row) => row.id === id);
        if (owner) expireNativeRequest(owner, native);
      });
      throw new AgentError(subagentText('nativeRequestExpired'), 409);
    }
    if (grantId) return Response.json({ status: 'answered' }, { headers });
    return Response.json(overview ? pluginWorkQuestion(question) : question, {
      headers,
      status: input.id === undefined ? 201 : 200,
    });
  }
  if (action === 'review-start') {
    const scene = request.headers.get('X-Work-Scene');
    const receipt = await ctx.updateRequest(endpoint, request, (state) => {
      const owner = state.items.find((row) => row.id === id);
      const callback = owner?.handoff?.callback;
      if (
        !owner ||
        !scene ||
        owner.handoff?.sceneId !== scene ||
        !callback?.delivered ||
        owner.stage !== 'review' ||
        !ctx.host.sceneIds().includes(scene) ||
        !beingReviewState(owner, state.items) ||
        workLatestDelivery(owner)?.resultId !== callback.resultId ||
        callback.resultId !== input?.resultId ||
        (owner.planHistory?.at(-1)?.version ?? 1) !== input.expectedVersion
      )
        throw new AgentError(t('deliveryStatusChanged'), 409);
      if (!callback.startedAt) {
        owner.updatedAt = callback.startedAt = Date.now();
        callback.followUp = reviewFollowUp(callback.startedAt, input.expectedVersion);
      }
      return { resultId: callback.resultId, startedAt: callback.startedAt };
    });
    return Response.json(receipt, { headers });
  }
  if (action === 'criteria') {
    const review = await ctx.updateRequest(endpoint, request, (state) => {
      const owner = state.items.find((row) => row.id === id);
      if (!owner) throw new AgentError(t('taskNotFound'), 404);
      const run = workLatestDelivery(owner);
      if (
        !run ||
        run.resultId !== input?.resultId ||
        !run.planVersion ||
        run.planVersion !== input.planVersion ||
        owner.stage !== 'review'
      )
        throw new AgentError(t('deliveryStatusChanged'), 409);
      const plan = owner.planHistory?.find((plan) => plan.version === run.planVersion);
      if (
        !Number.isInteger(input.index) ||
        !plan?.acceptanceCriteria?.[input.index] ||
        typeof input.verdict !== 'string' ||
        !Object.hasOwn(workVerdicts, input.verdict) ||
        typeof input.evidence !== 'string' ||
        !input.evidence.trim() ||
        input.evidence.length > 2000
      )
        throw new AgentError(t('reviewEvidence'), 400);
      const reviews = (run.reviews ??= []);
      const entry = { index: input.index, verdict: input.verdict, evidence: input.evidence.trim() };
      const previous = reviews.find((row) => row.index === entry.index);
      if (previous) Object.assign(previous, entry);
      else reviews.push(entry);
      owner.updatedAt = Date.now();
      return entry;
    });
    return Response.json(review, { headers });
  }
  if (action === 'acceptance') {
    if (
      input?.acceptChangedInputs !== undefined &&
      (!local || request.headers.has('X-Work-Scene') || overview)
    )
      return new Response(null, { status: 403, headers });
    if (
      typeof input?.resultId !== 'string' ||
      !input.resultId ||
      (input.acceptChangedInputs !== undefined && typeof input.acceptChangedInputs !== 'string') ||
      !Number.isInteger(input.expectedVersion) ||
      input.expectedVersion < 1
    )
      throw new AgentError(t('acceptanceFieldsRequired'), 400);
    const receipt = await ctx.updateRequest(endpoint, request, async (state) => {
      const owner = state.items.find((row) => row.id === id);
      if (!owner) throw new AgentError(t('workItemNotFound'), 404);
      const latest = reviewDelivery(owner, state.results);
      if (latest?.status !== 'done' || latest.id !== input.resultId)
        throw new AgentError(t('deliveryChanged'), 409);
      if ((owner.planHistory?.at(-1)?.version || 1) !== input.expectedVersion)
        throw new AgentError(t('requirementsChanged'), 409);
      if (
        owner.stage !== 'done' ||
        owner.acceptedResultId !== latest.id ||
        (owner.acceptedPlanVersion ?? latest.planVersion ?? 1) !== input.expectedVersion
      ) {
        if (owner.stage !== 'review') throw new AgentError(t('noLongerInReview'), 409);
        const deliveryPlan = latest.planVersion ?? workReviewExecution(owner)?.planVersion ?? 1;
        if ((input.deliveryPlanVersion ?? input.expectedVersion) !== deliveryPlan)
          throw new AgentError(t('deliveryVersionMismatch'), 409);
        await checkClose(ctx, endpoint, [owner], 'done', state, {
          acceptChangedInputs: input.acceptChangedInputs,
        });
        setWorkStage(owner, 'done', {
          resultId: latest.id,
          deliveryVersion: latest.deliveryVersion,
          planVersion: input.expectedVersion,
          usedEarlierInputs: !!input.acceptChangedInputs,
        });
        delete owner.dispatch;
      }
      return {
        id: owner.id,
        stage: owner.stage,
        resultId: latest.id,
        acceptedDeliveryVersion: owner.acceptedDeliveryVersion,
      };
    });
    return Response.json(receipt, { headers });
  }
  if (action === 'file-diff' || action === 'file-copy') {
    const run = item.executions?.find((row) => row.resultId === input?.resultId);
    const file =
      run && executionFiles(data.results, run)?.find((row) => row.source === input?.source);
    if (!run?.deliveryVersion || !file) throw new AgentError(t('fileVersionNotFound'), 404);
    if (action === 'file-diff') {
      const previous = item.executions?.find(
        (row) => row.deliveryVersion && row.resultId === input.from,
      );
      const key = workFileVersionKey(run, file.source);
      const before =
        previous &&
        executionFiles(data.results, previous)?.find(
          (row) => workFileVersionKey(previous, row.source) === key,
        );
      if (input.from !== null && !before) throw new AgentError(t('comparisonVersionMissing'), 404);
      return Response.json(await compareWorkFiles(before, file), { headers });
    }
    const snapshot = await workSnapshot(ctx);
    const projectId = snapshot.items?.find((owner) => owner.id === id)?.projectId;
    const project = snapshot.projects.find((row) => row.id === projectId);
    const folder = await realpath(path.dirname(file.source)).catch(() => '');
    const directory =
      data.results.find((result) => result.id === run.resultId)?.workdir ||
      item.executionDirectory?.directory ||
      item.workspace?.directory ||
      (item.useWorkDirectory ? undefined : project?.directory);
    if (
      !directory ||
      !folder ||
      !inDeliveryScope(folder, directory, run.deliveryDirectory, ctx.projectDirectory)
    )
      throw new AgentError(t('originalFolderMoved'), 409);
    const { name, ext } = path.parse(file.source);
    const target = path.join(folder, name + '.v' + run.deliveryVersion + ext);
    ctx.checkRequest(endpoint, request.signal);
    await copyFile(file.path, target, constants.COPYFILE_EXCL).catch((error) => {
      if (error.code === 'EEXIST') throw new AgentError(t('versionCopyExists'), 409);
      throw error;
    });
    return Response.json({ path: target }, { headers, status: 201 });
  }
  if (action === 'dispatch' && request.method === 'PATCH') {
    const declined =
      typeof input?.error === 'string' && input.error.trim() && input.error.length <= 240;
    if (typeof input?.dispatch_id !== 'string' || (typeof input.queued !== 'boolean' && !declined))
      throw new AgentError(t('invalidTakeoverReceipt'), 400);
    await ctx.items.update(endpoint, (state) => {
      const owner = state.items.find((row) => row.id === id)!;
      const dispatch = owner.dispatch;
      const launch = owner.launches?.find((row) => row.id === input.dispatch_id);
      if (!dispatch || dispatch.id !== input.dispatch_id || (launch && launch.status !== 'failed'))
        return;
      if (declined) {
        if (dispatch.sceneId !== input.scene_id) throw new AgentError(t('reportInSourceChat'), 409);
        dispatch.error = input.error.trim();
        if (!launch) {
          (owner.launches ??= []).push({
            id: dispatch.id,
            sceneId: dispatch.sceneId,
            status: 'failed',
            error: dispatch.error,
          });
          queueBlocker(state, {
            title: owner.title,
            itemId: id,
            launchId: dispatch.id,
            sceneId: dispatch.sceneId,
            executor: owner.executor,
            reason: dispatch.error!,
          });
        }
      } else if (input.queued) {
        dispatch.queued = true;
        dispatch.expiresAt = Date.now() + 5 * 60_000;
      } else if (!dispatch.queued) dispatch.error = t('takeoverNotReceived');
    });
    return Response.json({ id }, { headers });
  }
  const preview = action === 'artifact-source';
  if (
    (preview || (action === 'artifacts' && input?.confirmed !== undefined)) &&
    (!local || request.headers.has('X-Work-Scene') || overview)
  )
    return new Response(null, { status: 403, headers });
  if (action === 'notes' || action === 'artifacts' || preview) {
    let value = typeof input?.value === 'string' ? input.value.trim() : '';
    if (!value || value.length > (action === 'notes' ? 8000 : 2048))
      throw new AgentError(t('enterValidContent'), 400);
    await using batch = new DeliveryArchive();
    let archive: WorkDeliveryFile | undefined;
    const delivery = pendingDelivery(item);
    if (
      action === 'artifacts' &&
      input.result_id !== undefined &&
      input.result_id !== delivery?.resultId
    )
      throw new AgentError(t('latestRunOnly'), 409);
    if (action === 'artifacts' || preview) {
      if (/^file:/i.test(value)) value = deliveryFileReference(value) || value;
      const url = path.isAbsolute(value) ? null : URL.parse(value);
      if (url) {
        if (
          preview ||
          input.confirmed !== undefined ||
          url.protocol !== 'https:' ||
          url.username ||
          url.password
        )
          throw new AgentError(t('invalidArtifact'), 400);
        value = url.href;
      } else {
        const snapshot = await workSnapshot(ctx);
        const owner = snapshot.items?.find((row) => row.id === id);
        if (!owner) throw new AgentError(t('workItemNotFound'), 404);
        const { directory, projectDirectory } = workArtifactFolders(owner, snapshot, data.results);
        if (!directory) throw new AgentError(t('artifactFolderRequired'), 400);
        const file = await realpath(path.resolve(directory, value)).catch(() => '');
        if (
          !file ||
          !inDeliveryScope(file, directory, delivery?.deliveryDirectory, ctx.projectDirectory) ||
          !(await stat(file)).isFile()
        )
          throw new AgentError(t('existingFileRequired'), 400);
        // The archive parser must not reinterpret a literal filename as a line reference.
        if (delivery && deliveryFileReference(file) !== file)
          throw new AgentError(t('invalidArtifact'), 400);
        ctx.checkRequest(endpoint, request.signal);
        const source: WorkArtifactSource = {
          directory,
          projectDirectory,
          source: file,
          resultId: delivery?.resultId ?? null,
        };
        if (preview) return Response.json(source, { headers });
        const confirmed = input.confirmed;
        if (confirmed !== undefined) {
          if (
            confirmed?.source !== file ||
            confirmed.directory !== directory ||
            confirmed.projectDirectory !== projectDirectory ||
            confirmed.resultId !== source.resultId
          )
            throw new AgentError(t('artifactSourceChanged'), 409);
        } else if (
          projectDirectory &&
          workDirectoryKey(projectDirectory) !== workDirectoryKey(directory) &&
          workDirectoryKey(value) !== workDirectoryKey(file)
        ) {
          // Non-interactive callers can identify the intended file by its absolute path.
          throw new AgentError(t('explicitArtifactSourceRequired'), 409);
        }
        value = file;
        if (delivery) {
          const files = executionFiles(data.results, delivery);
          if (
            files &&
            files.length >= workDeliveryFileLimit &&
            !files.some((saved) => saved.source === file)
          )
            throw new AgentError(
              t('deliveryFileLimit', { limit: workDeliveryFileLimit, files: value }),
              400,
            );
          archive = await archiveWorkDelivery(
            path.join(ctx.projectDirectory, 'deliveries'),
            directory,
            file,
            delivery.deliveryDirectory,
            batch,
          );
        }
      }
    }
    const applyAddition = (current: typeof data) => {
      const saved = current.items.find((row) => row.id === id);
      if (!saved) throw new AgentError(t('workItemNotFound'), 404);
      if (action === 'notes') {
        if (savedCreation(current, appendRequest)) return saved;
        saved.notes.push({ text: value, at: Date.now() });
        if (appendRequest)
          (current.creations ??= {})[appendRequest.key] = {
            id,
            fingerprint: appendRequest.fingerprint,
          };
      } else {
        // The file copy runs outside the ledger transaction. Check its target again before commit.
        if (
          input.confirmed !== undefined &&
          (saved.projectId !== item.projectId ||
            saved.executionDirectory?.directory !== item.executionDirectory?.directory ||
            pendingDelivery(saved)?.resultId !== delivery?.resultId)
        )
          throw new AgentError(t('artifactSourceChanged'), 409);
        if (archive || input.result_id !== undefined) {
          const pending = pendingDelivery(saved);
          if (
            ctx.startingItems.has(endpoint + ':' + id) ||
            saved.handoff?.status === 'starting' ||
            !pending ||
            pending.resultId !== delivery?.resultId
          )
            throw new AgentError(t('deliveryStatusChanged'), 409);
          if (archive) {
            const result = current.results.find((row) => row.id === pending.resultId);
            if (!result) throw new AgentError(t('deliveryStatusChanged'), 409);
            supplementWorkDelivery(current, saved, pending, result, archive);
          }
        }
        if (!saved.artifacts.includes(value)) saved.artifacts.push(value);
      }
      saved.updatedAt = Date.now();
      return saved;
    };
    const updated = await ctx.updateRequest(endpoint, request, applyAddition, batch);
    return Response.json(updated, { status: 201, headers });
  }
  if (action === 'automation') {
    const snapshot = await workSnapshot(ctx);
    const saved = await ctx.updateRequest(endpoint, request, (state) => {
      const current = state.items.find((row) => row.id === id);
      if (!current) throw new AgentError(t('workItemNotFound'), 404);
      applyAutomation(ctx, endpoint, current, input, snapshot, state);
      checkWorkDependencyCycle(current, state.items);
      return current;
    });
    return Response.json(overview ? { id: saved.id } : saved, { headers });
  }
  if (action !== 'dispatch' && action !== 'runs')
    return new Response(null, { status: 405, headers });
  if (typeof input?.scene_id !== 'string' || !ctx.host.sceneIds().includes(input.scene_id))
    throw new AgentError(t('sceneIdRequired'), 400);
  if (['workdir', 'directory', 'cwd'].some((key) => Object.hasOwn(input, key)))
    throw new AgentError(t('dispatchFolderOverride'), 400);
  if (action === 'dispatch') {
    if (typeof input.before !== 'string' || input.before === id)
      throw new AgentError(t('chooseAValidTaskPosition'), 400);
    const snapshot = await workSnapshot(ctx);
    const dispatch = await ctx.updateRequest(endpoint, request, (state) => {
      const saved = state.items.find((row) => row.id === id)!;
      if (
        ctx.startingItems.has(endpoint + ':' + id) ||
        saved.launches?.at(-1)?.status === 'queued' ||
        (saved.dispatch && !saved.dispatch.error && saved.dispatch.expiresAt > Date.now())
      )
        throw new AgentError(t('taskAlreadyRunning'), 409);
      if (['starting', 'unconfirmed'].includes(saved.launches?.at(-1)?.status || ''))
        throw new AgentError(t('unconfirmedDispatch'), 409);
      requireWorkPrerequisites(saved, state.items);
      const project = snapshot.projects.find((project) => project.id === saved.projectId);
      if (saved.projectId && !project) throw new AgentError(t('taskProjectUnavailable'), 409);
      const executor = saved.executor || project?.rules?.executor;
      if (
        !snapshot.agents?.some(
          (agent) =>
            agent.available && agent.canExecute !== false && (!executor || agent.id === executor),
        )
      )
        throw new AgentError(
          executor ? t('requestedExecutorUnavailable') : t('noExecutorsAvailable'),
          409,
        );
      const roots = new Set(saved.runIds);
      const byId = new Map(snapshot.tasks.map((task) => [task.id, task]));
      if (
        state.pending.some((row) => roots.has(row.taskId)) ||
        snapshot.tasks.some(
          (task) => isActiveTaskStatus(task.status) && roots.has(rootTaskId(task.id, byId)),
        )
      )
        throw new AgentError(t('runActive'), 409);
      saved.dispatch = {
        id: randomUUID(),
        sceneId: input.scene_id,
        before: input.before,
        expiresAt: Date.now() + 10_000,
      };
      return saved.dispatch;
    });
    return Response.json(dispatch, { status: 201, headers });
  }
  const { dispatch_id, executor, request_id, instruction, fallback_executor } = input;
  if (dispatch_id !== undefined && (typeof dispatch_id !== 'string' || executor === undefined))
    throw new AgentError(t('takeoverFieldsRequired'), 400);
  if (executor !== undefined && (typeof executor !== 'string' || !executor))
    throw new AgentError(t('chooseAValidExecutor'), 400);
  if (
    fallback_executor !== undefined &&
    (typeof fallback_executor !== 'string' || !/^[a-z][a-z0-9-]*$/.test(fallback_executor))
  )
    throw new AgentError(t('invalidFallbackExecutor'), 400);
  if (
    request_id !== undefined &&
    (dispatch_id !== undefined || typeof request_id !== 'string' || !workRequestId.test(request_id))
  )
    throw new AgentError(t('invalidRunRequestId'), 400);
  if (instruction !== undefined && typeof instruction !== 'string')
    throw new AgentError(t('instructionsMustBeText'), 400);
  return startItem(ctx, endpoint, id, input.scene_id, request.signal, headers, undefined, {
    dispatchId: dispatch_id,
    requestId: request_id,
    executor,
    instruction: instruction?.trim(),
    fallbackExecutor: fallback_executor,
  });
}
