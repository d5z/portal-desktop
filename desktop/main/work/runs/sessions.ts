import type { SceneTask } from '../../../shared/subagent/tasks';
import type { WorkProject, WorkSnapshot } from '../../../shared/work/types';
import { workDirectoryKey } from '../../../shared/work/domain';
import { JsonRpcError } from '../../agent-bridge/json-rpc';
import { directoryProject } from '../../agent-bridge/project-identity';
import { AgentError, agentTaskId } from '../../agent-bridge/protocol';
import { t } from '../../locales/work';
import { workModelSelection } from '../model-selection';
import { portalRequest } from '../portal';
import { resolveExecutionDirectory } from '../projects';
import { workSnapshot } from '../queries/snapshot';
import type { WorkEndpoint, LaunchTransport, WorkState } from '../runtime';

export async function executionDirectory(
  ctx: WorkState,
  endpoint: string,
  value: string,
  projects?: WorkProject[],
) {
  const directory = await resolveExecutionDirectory(value);
  if (ctx.projects.isManagedDirectory(value) || ctx.projects.isManagedDirectory(directory)) {
    if (
      !ctx.projects.ownsExecutionDirectory(endpoint, directory) ||
      workDirectoryKey(value) !== workDirectoryKey(directory)
    )
      throw new AgentError(t('defaultDirectoryMismatch'), 403);
  } else if (!directoryProject(projects ?? (await workSnapshot(ctx)).projects, directory)) {
    throw new AgentError(t('addThisProjectFolderFirst'), 403);
  }
  return directory;
}

export async function launchNativeSession(ctx: WorkState, task?: SceneTask, signal?: AbortSignal) {
  if (!task?.executor || !task.nativeId) throw new AgentError(t('runSessionNotFound'), 404);
  const adapter = ctx.host.bridge!.adapter(task.executor);
  if (!adapter.nativeSessionLaunch) throw new AgentError(t('nativeSessionUnsupported'), 409);
  const launch = await adapter.nativeSessionLaunch(task.nativeId);
  if (launch.kind === 'work') return { task_id: task.id, openInWork: true, detail: launch.detail };
  if (!ctx.host.openNativeSession) throw new AgentError(t('nativeAppUnsupported'), 501);
  signal?.throwIfAborted();
  await ctx.host.openNativeSession(launch);
  return { task_id: task.id };
}

type SessionStart = {
  brief: string;
  scene_id: string;
  workdir?: string;
  executor?: string;
  modelSelection?: unknown;
  attachments?: unknown;
  file_receipts?: unknown;
};

export async function startSession(
  ctx: WorkState,
  runtime: WorkEndpoint,
  { executor, modelSelection: model, ...input }: SessionStart,
  signal: AbortSignal,
  headers: Record<string, string>,
  launch?: LaunchTransport,
) {
  if (ctx.current().endpoint !== runtime.endpoint) throw new AgentError(t('beingChanged'), 409);
  if (!input.brief.trim() || !ctx.host.sceneIds().includes(input.scene_id))
    throw new AgentError(t('sessionFieldsRequired'), 400);
  const selected =
    model && executor && executor !== 'internal'
      ? await ctx.host.bridge?.descriptor(executor)
      : undefined;
  const modelSelection = await workModelSelection(
    ctx,
    runtime.endpoint,
    model,
    executor || 'internal',
    selected ? [selected] : undefined,
  );
  const requested =
    input.workdir ?? (await ctx.projects.allocateExecutionDirectory(runtime.endpoint));
  // Recheck local authorization after worktree creation. Only imported directories need discovery.
  let snapshot: Pick<WorkSnapshot, 'projects' | 'items'> = { projects: [] };
  if (!ctx.projects.isManagedDirectory(requested)) {
    const data = await ctx.items.read(runtime.endpoint);
    const projects = await ctx.projects.list(runtime.endpoint, data);
    if (directoryProject(projects, requested)) snapshot = { projects, items: data.items };
    else {
      const imported = await workSnapshot(ctx);
      if (imported.endpoint !== runtime.endpoint) throw new AgentError(t('beingChanged'), 409);
      snapshot = imported;
    }
  }
  const workdir = await executionDirectory(ctx, runtime.endpoint, requested, snapshot.projects);
  const managed = ctx.projects.isManagedDirectory(workdir);
  if (ctx.current().endpoint !== runtime.endpoint) throw new AgentError(t('beingChanged'), 409);
  if (executor && executor !== 'internal') {
    if (
      input.attachments !== undefined ||
      (input.file_receipts !== undefined && ctx.host.bridge?.hasNative(executor))
    )
      return Response.json({ error: t('useNativeAttachments') }, { status: 400, headers });
    if (signal.aborted) throw new AgentError(t('cancelledOrChanged'), 409);
    const submittedAt = Date.now();
    let runPolicy: SceneTask['runPolicy'];
    const receipt = await ctx.uploads.submit(
      runtime.endpoint,
      input.scene_id,
      executor,
      input.file_receipts,
      async (files) => {
        await launch?.submission?.admit();
        return ctx.host
          .bridge!.start(
            executor,
            workdir,
            input.brief,
            modelSelection ?? undefined,
            async (nativeId, policy) => {
              runPolicy = policy;
              await launch?.onCreated?.(nativeId);
              await ctx.items.rememberNative(
                runtime.endpoint,
                agentTaskId(executor, nativeId),
                undefined,
                launch?.submission,
              );
            },
            managed,
            files,
          )
          .catch((error) => {
            if (error instanceof JsonRpcError) launch?.onRejected?.();
            throw error;
          });
      },
    );
    await ctx.items.rememberNative(
      runtime.endpoint,
      receipt.task_id,
      {
        runPolicy,
        sceneId: input.scene_id,
        submittedAt,
        message: input.brief,
        deliveryDirectory: launch?.deliveryDirectory,
        planVersion: launch?.planVersion,
        goalRevision: launch?.goalRevision,
        deferCallback: launch?.deferCallback,
      },
      launch?.submission,
    );
    return Response.json(receipt, { status: 201, headers });
  }
  if (!managed) {
    // Explicit submission authorizes the imported directory for the internal runtime.
    const directoryKey = workDirectoryKey(workdir);
    const workspaceOwner = snapshot.items?.find(
      (item) => item.workspace && workDirectoryKey(item.workspace.directory) === directoryKey,
    );
    const ownerProject = workspaceOwner
      ? snapshot.projects.find((row) => row.id === workspaceOwner.projectId)
      : snapshot.projects.find(
          (row) => row.directory && workDirectoryKey(row.directory) === directoryKey,
        );
    await ctx.projects.add(
      runtime.endpoint,
      { directory: ownerProject?.directory || workdir },
      undefined,
      ownerProject?.id,
    );
  }
  const response = await portalRequest(
    ctx,
    runtime,
    '/api/subagent/tasks',
    {
      ...input,
      workdir,
      ...(modelSelection && { modelSelection }),
      ...(launch?.deferCallback && { defer_callback: true }),
    },
    signal,
    headers,
    launch,
  );
  const submission = launch?.submission;
  if (submission && response.ok) {
    const receipt = await response.clone().json();
    if (typeof receipt.task_id !== 'string' || !receipt.task_id)
      throw new AgentError(t('missingTurnId'), 502);
    await ctx.items.update(
      runtime.endpoint,
      (data) => submission.record(data, receipt.task_id, true),
      false,
    );
  }
  return response;
}
