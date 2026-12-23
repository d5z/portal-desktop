import type { SceneTask } from '../../../shared/subagent/tasks';
import type { WorkProject } from '../../../shared/work/types';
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

export async function launchNativeSession(ctx: WorkState, task?: SceneTask) {
  if (!task?.executor || !task.nativeId) throw new AgentError(t('runSessionNotFound'), 404);
  const adapter = ctx.host.bridge!.adapter(task.executor);
  if (!adapter.nativeSessionLaunch) throw new AgentError(t('nativeSessionUnsupported'), 409);
  const launch = await adapter.nativeSessionLaunch(task.nativeId);
  if (launch.kind === 'work') return { task_id: task.id, openInWork: true, detail: launch.detail };
  if (!ctx.host.openNativeSession) throw new AgentError(t('nativeAppUnsupported'), 501);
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
  // A dispatch may just have created a worktree. Authorize against the current project list.
  const snapshot = await workSnapshot(ctx);
  if (snapshot.endpoint !== runtime.endpoint || ctx.current().endpoint !== runtime.endpoint)
    throw new AgentError(t('beingChanged'), 409);
  if (!input.brief.trim() || !ctx.host.sceneIds().includes(input.scene_id))
    throw new AgentError(t('sessionFieldsRequired'), 400);
  const modelSelection = await workModelSelection(
    ctx,
    runtime.endpoint,
    model,
    executor || 'internal',
    snapshot.agents,
  );
  // Only a new internal task with no explicit location uses the host's current default.
  const defaultFolder =
    !input.workdir && (!executor || executor === 'internal') ? runtime.workspace : undefined;
  const workdir = defaultFolder
    ? await resolveExecutionDirectory(defaultFolder)
    : await executionDirectory(
        ctx,
        runtime.endpoint,
        input.workdir ?? (await ctx.projects.allocateExecutionDirectory(runtime.endpoint)),
        snapshot.projects,
      );
  const managed = ctx.projects.isManagedDirectory(workdir);
  if (ctx.current().endpoint !== runtime.endpoint) throw new AgentError(t('beingChanged'), 409);
  if (executor && executor !== 'internal') {
    if (input.attachments !== undefined || input.file_receipts !== undefined)
      return Response.json({ error: t('useNativeAttachments') }, { status: 400, headers });
    const submittedAt = Date.now();
    const receipt = await ctx.host
      .bridge!.start(
        executor,
        workdir,
        input.brief,
        modelSelection ?? undefined,
        async (nativeId) => {
          await launch?.onCreated?.(nativeId);
          await ctx.items.rememberNative(runtime.endpoint, agentTaskId(executor, nativeId));
        },
        managed,
      )
      .catch((error) => {
        if (error instanceof JsonRpcError) launch?.onRejected?.();
        throw error;
      });
    await ctx.items.rememberNative(runtime.endpoint, receipt.task_id, {
      sceneId: input.scene_id,
      submittedAt,
      message: input.brief,
      planVersion: launch?.planVersion,
      goalRevision: launch?.goalRevision,
      deferCallback: launch?.deferCallback,
    });
    return Response.json(receipt, { status: 201, headers });
  }
  if (!managed && !defaultFolder) {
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
  return portalRequest(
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
}
