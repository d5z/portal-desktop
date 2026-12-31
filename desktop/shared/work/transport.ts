import { t } from '../locales/work';
import { requestSizeDetails, WorkRequestTooLarge } from './request-size';
import type { WorkModelGroup } from './types';
import { isUnsupportedCodexMethod } from './executor';
import {
  workDirectoryKey,
  workFailureReason,
  workFailure,
  workPreparationIdHeader,
  workTurnIdHeader,
  WorkSubmissionRejected,
  workPlanVersionHeader,
  type WorkModelSelection,
} from './domain';
import {
  checkWorkFiles,
  deepseekUploadPath,
  sessionPromptError,
  subagentUploadPath,
  workImageMime,
} from './attachments';
import type { SceneTask } from '../subagent/tasks';

export async function workAgentRequest<T>(
  endpoint: string,
  resource = '',
  options: RequestInit = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set('X-Being-Endpoint', endpoint);
  const response = await fetch(`beings://desktop/api/work/agents${resource}`, {
    ...options,
    headers,
  });
  if (!response.ok)
    throw new Error(
      (await workFailureReason(response)) ||
        t('connectionRequestFailed', { status: response.status }),
    );
  return response.json();
}

export class WorkTurnChanged extends Error {}

export class WorkSessionStartError extends Error {
  constructor(
    readonly nativeId: string,
    cause: unknown,
  ) {
    super((cause as Error).message, { cause });
  }
}

/** Executor transports preserve each native API's method, resource path and request body. */
export interface WorkExecutorTransport {
  models(signal: AbortSignal): Promise<WorkModelGroup[]>;
  start(
    directory: string,
    message: string,
    modelSelection?: WorkModelSelection,
    files?: readonly File[],
    managedWorkspace?: boolean,
  ): Promise<string>;
  send(
    id: string,
    message: string,
    options?: { planVersion?: string; files?: readonly File[]; turnId?: string },
  ): Promise<void>;
  steer(id: string, message: string, files: readonly File[], turnId?: string): Promise<void>;
  readImage?(id: string, reference: unknown, signal: AbortSignal): Promise<string | null>;
  cancel(id: string, turnId?: string): Promise<void>;
}
function attachmentDataURL(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error(t('couldNotReadAttachmentName', { name: file.name })));
    reader.readAsDataURL(file);
  });
}
export function workPromptImages(files: readonly File[], dataURL = attachmentDataURL) {
  return Promise.all(
    files.map(async (file) => ({
      name: file.name,
      mediaType: file.type,
      data: (await dataURL(file)).split(',', 2)[1],
    })),
  );
}
export function workExecutors(
  endpoint: string,
  sceneId?: string,
  transport: typeof fetch = fetch,
  dataURL = attachmentDataURL,
): Record<string, WorkExecutorTransport> {
  const call = async (
    agent: string,
    method: string,
    body: object,
    {
      signal,
      planVersion,
      turnId,
      preparationId,
    }: {
      signal?: AbortSignal;
      planVersion?: string;
      turnId?: string;
      preparationId?: string;
    } = {},
  ) => {
    const upload = body instanceof Blob;
    const response = await transport(
      `beings://${agent}/${agent === 'deepseek' ? 'api/' : ''}${method}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': upload ? 'application/octet-stream' : 'application/json',
          'X-Being-Endpoint': endpoint,
          ...(sceneId ? { 'X-Work-Scene': sceneId } : {}),
          ...(planVersion ? { [workPlanVersionHeader]: planVersion } : {}),
          ...(turnId ? { [workTurnIdHeader]: encodeURIComponent(turnId) } : {}),
          ...(preparationId ? { [workPreparationIdHeader]: preparationId } : {}),
        },
        body: upload ? body : JSON.stringify(body),
        signal,
      },
    );
    if (!response.ok) {
      if (
        agent === 'codex' &&
        response.status === 502 &&
        ['project/list', 'project/create'].includes(method) &&
        isUnsupportedCodexMethod(
          method,
          await response
            .clone()
            .json()
            .catch(() => undefined),
        )
      )
        return null;
      const { reason: body, turnChanged } = await workFailure(response);
      if (turnChanged) throw new WorkTurnChanged(body);
      if (
        agent === 'codex' &&
        method === 'thread/resume' &&
        response.status === 502 &&
        body.includes('already has an active writer')
      ) {
        throw new WorkSubmissionRejected(t('sessionInUse'));
      }
      const message = t('agentRequestFailed', { agent, status: response.status, body });
      if ([401, 402, 403, 404, 429].includes(response.status))
        throw new WorkSubmissionRejected(message);
      throw new Error(message);
    }
    return response.json();
  };
  const codex = (method: string, body: object, options?: Parameters<typeof call>[3]) =>
    call('codex', method, body, options);
  const deepseek = async (
    method: string,
    request?: object,
    signal?: AbortSignal,
    planVersion?: string,
    turnId?: string,
  ) => {
    const value = await call(
      'deepseek',
      method,
      {
        type: 'client-request',
        rpcId: crypto.randomUUID(),
        method,
        payload: { args: request ? { request } : {} },
      },
      { signal, planVersion, turnId },
    );
    if (!value.result.ok) throw new WorkSubmissionRejected(value.result.error.message);
    return value.result.value;
  };
  const codexInput = async (message: string, files: readonly File[]) => [
    ...(message ? [{ type: 'text', text: message }] : []),
    ...(await Promise.all(
      files.map(async (file) => ({ type: 'image' as const, url: await dataURL(file) })),
    )),
  ];
  const codexSend = async (
    threadId: string,
    input: Awaited<ReturnType<typeof codexInput>>,
    preparationId: string,
    planVersion?: string,
    turnId?: string,
  ) => {
    try {
      await codex('turn/start', { threadId, input }, { preparationId, planVersion, turnId });
    } catch (error) {
      // The view can reject the send before turn/start ever reaches the host.
      await codex('thread/unsubscribe', { threadId }, { preparationId }).catch(() => {});
      throw error;
    }
  };
  const deepseekSend = async (
    id: string,
    message: string,
    files: readonly File[],
    mode: 'queue' | 'steer',
    planVersion?: string,
    turnId?: string,
  ) => {
    const content: ({ type: 'text'; text: string } | { type: 'file'; receiptId: string })[] =
      message ? [{ type: 'text', text: message }] : [];
    for (const file of files) {
      const query = new URLSearchParams({ sessionId: id, name: file.name });
      if (workImageMime.test(file.type)) query.set('mediaType', file.type);
      const uploaded = await call(
        'deepseek',
        deepseekUploadPath.slice('/api/'.length) + '?' + query,
        file,
        { turnId },
      );
      if (!uploaded.ok) throw new Error(uploaded.error.message);
      content.push({ type: 'file', receiptId: uploaded.value.receiptId });
    }
    await deepseek(
      'session/prompt',
      { sessionId: id, requestId: crypto.randomUUID(), mode, content },
      undefined,
      planVersion,
      turnId,
    );
  };
  return {
    codex: {
      async models(signal) {
        const models: WorkModelGroup['models'] = [];
        let cursor: string | null = null;
        do {
          const page: {
            data: { model: string; displayName: string; hidden: boolean }[];
            nextCursor: string | null;
          } = await codex('model/list', { cursor, limit: 100 }, { signal });
          models.push(
            ...page.data
              .filter((model) => !model.hidden)
              .map((model) => ({ id: model.model, name: model.displayName })),
          );
          cursor = page.nextCursor;
        } while (cursor);
        return [{ id: '', name: 'Codex', models }];
      },
      async start(directory, message, modelSelection, files = [], managedWorkspace = false) {
        const input = await codexInput(message, files);
        let projectId: string | undefined;
        if (!managedWorkspace) {
          let hasProjectAPI = true;
          const key = workDirectoryKey(directory);
          let cursor: string | null = null;
          do {
            const page = await codex('project/list', { limit: 100, cursor });
            if (page === null) {
              hasProjectAPI = false;
              break;
            }
            projectId = page.data.find((p: { roots: { path: string }[] }) =>
              p.roots.some((root) => workDirectoryKey(root.path) === key),
            )?.id;
            cursor = page.nextCursor;
          } while (!projectId && cursor);
          if (!projectId && hasProjectAPI)
            projectId = (
              await codex('project/create', {
                name: directory.split(/[\\/]/).at(-1) || directory,
                roots: [{ path: directory }],
                idempotencyKey: `town:${key}`,
              })
            )?.project.id;
        }
        const preparationId = crypto.randomUUID();
        const { thread } = await codex(
          'thread/start',
          {
            cwd: directory,
            ...(projectId && { projectId }),
            ephemeral: false,
            model: modelSelection?.model,
          },
          { preparationId },
        );
        try {
          await codexSend(thread.id, input, preparationId);
        } catch (error) {
          throw new WorkSessionStartError(thread.id, error);
        }
        return thread.id;
      },
      async send(id, message, { planVersion, files = [], turnId } = {}) {
        const input = await codexInput(message, files);
        const preparationId = crypto.randomUUID();
        await codex('thread/resume', { threadId: id }, { preparationId });
        await codexSend(id, input, preparationId, planVersion, turnId);
      },
      async steer(id, message, files, turnId) {
        if (!turnId) throw new Error(t('refreshBeforeAttaching'));
        await codex('turn/steer', {
          threadId: id,
          expectedTurnId: turnId,
          input: await codexInput(message, files),
        });
      },
      async cancel(id, turnId) {
        if (!turnId) throw new Error(t('refreshBeforeStopping'));
        await codex('turn/interrupt', { threadId: id, turnId });
      },
    },
    deepseek: {
      async models(signal) {
        const { groups } = await deepseek('session/modelCatalog', undefined, signal);
        return groups;
      },
      async start(directory, message, modelSelection, files = []) {
        const { workspace } = await deepseek('workspace/create', { path: directory });
        const { sessionId } = await deepseek('session/create', {
          workspaceId: workspace.workspaceId,
        });
        try {
          if (modelSelection)
            await deepseek('session/selectModel', { sessionId, ...modelSelection });
          await deepseekSend(sessionId, message, files, 'queue');
        } catch (error) {
          throw new WorkSessionStartError(sessionId, error);
        }
        return sessionId;
      },
      send: (id, message, { planVersion, files = [], turnId } = {}) =>
        deepseekSend(id, message, files, 'queue', planVersion, turnId),
      async steer(id, message, files, turnId) {
        if (!turnId) throw new WorkTurnChanged(t('turnChanged'));
        await deepseekSend(id, message, files, 'steer', undefined, turnId);
      },
      async readImage(sessionId, attachment, signal) {
        const image = await deepseek('session/attachment', { sessionId, attachment }, signal);
        return workImageMime.test(image.attachment.mediaType)
          ? `data:${image.attachment.mediaType};base64,${image.data}`
          : null;
      },
      async cancel(id) {
        await deepseek('session/cancel', { sessionId: id });
      },
    },
  };
}

/** Work sessions share one submission boundary. Native transports keep their resource names and payloads. */
export function workSessionTransport(
  executor: string,
  endpoint: string,
  sceneId?: string,
  transport: typeof fetch = fetch,
  dataURL = attachmentDataURL,
) {
  const transports = workExecutors(endpoint, sceneId, transport, dataURL);
  const native = Object.hasOwn(transports, executor) ? transports[executor] : undefined;
  const headers = { 'X-Being-Endpoint': endpoint, ...(sceneId ? { 'X-Work-Scene': sceneId } : {}) };
  const prepareAttachments = async (
    files: readonly File[],
    action: 'start' | 'steer' | 'messages',
    message: string,
  ) => {
    const images = files.filter((file) => workImageMime.test(file.type));
    const internal = executor === 'internal';
    const uploads = internal ? files.filter((file) => !workImageMime.test(file.type)) : files;
    checkWorkFiles('file', files);
    checkWorkFiles('image', images);
    const error = sessionPromptError(action, new TextEncoder().encode(message).byteLength, uploads);
    if (error) throw new Error(t('workRequestFailed', { status: 400, value: error }));
    const attachments = internal ? await workPromptImages(images, dataURL) : [];
    const fileReceipts: string[] = [];
    for (const file of uploads) {
      const query = new URLSearchParams({ filename: file.name, scene_id: sceneId ?? '' });
      if (!internal) {
        query.set('executor', executor);
        if (workImageMime.test(file.type)) query.set('mediaType', file.type);
      }
      const response = await transport(`beings://desktop${subagentUploadPath}?${query}`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/octet-stream' },
        body: file,
      });
      if (response.status === 413)
        throw new WorkRequestTooLarge(
          t('uploadTooLarge', {
            name: file.name,
            details: requestSizeDetails((await response.text()).trim()),
          }),
        );
      if (!response.ok)
        throw new WorkSubmissionRejected(
          t('attachmentUploadFailed', {
            name: file.name,
            status: response.status,
            value: await workFailureReason(response),
          }),
        );
      const { receipt_id } = await response.json();
      fileReceipts.push(receipt_id);
    }
    return {
      ...(attachments.length && { attachments }),
      ...(fileReceipts.length && { file_receipts: fileReceipts }),
    };
  };
  const submit = async (
    resource: string,
    body: object,
    planVersion?: string,
  ): Promise<{ task_id: string }> => {
    const response = await transport(`beings://desktop/api/subagent/tasks${resource}`, {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/json',
        ...(planVersion ? { [workPlanVersionHeader]: planVersion } : {}),
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const { reason, turnChanged } = await workFailure(response);
      if (response.status === 413) throw new WorkRequestTooLarge(reason);
      const message = t('workRequestFailed', { status: response.status, value: reason });
      if (turnChanged) throw new WorkTurnChanged(message);
      if ([401, 402, 403, 404, 429].includes(response.status))
        throw new WorkSubmissionRejected(message);
      throw new Error(message);
    }
    return response.json();
  };
  return {
    async start(
      directory: string,
      message: string,
      modelSelection?: WorkModelSelection,
      files: readonly File[] = [],
      managedWorkspace = false,
    ) {
      if (native)
        return {
          task_id: `agent_${executor}_${await native.start(directory, message, modelSelection, files, managedWorkspace)}`,
        };
      // The task API requires a nonempty brief even for an attachment-only request.
      const brief = message || files[0]?.name || '';
      return submit('', {
        brief,
        ...(directory && { workdir: directory }),
        scene_id: sceneId,
        ...(executor !== 'internal' && { executor }),
        modelSelection,
        ...(files.length && (await prepareAttachments(files, 'start', brief))),
      });
    },
    async send(
      task: SceneTask,
      message: string,
      options: {
        action: 'messages' | 'steer' | 'cancel';
        modelSelection?: WorkModelSelection | null;
        files?: readonly File[];
        planVersion?: string;
        turnId?: string;
      },
    ) {
      const { action, files = [], planVersion, turnId } = options;
      // Portal addresses one run per task. Native sessions reuse a task across turns.
      const expected = action === 'steer' && native ? turnId : undefined;
      if (
        action === 'steer' &&
        native &&
        (!expected?.startsWith(task.id + ':') || !expected.slice(task.id.length + 1).trim())
      )
        throw new WorkTurnChanged(t('turnChanged'));
      if (native && (action !== 'steer' || files.length)) {
        if (action === 'cancel') await native.cancel(task.nativeId!, turnId);
        else if (action === 'steer')
          await native.steer(
            task.nativeId!,
            message,
            files,
            executor === 'codex' ? expected?.slice(task.id.length + 1) : expected,
          );
        else
          await native.send(task.nativeId!, message, {
            files,
            planVersion,
            // Harness only accepts a new session message. Never convert a steer into one.
            turnId: executor === 'codex' ? turnId : undefined,
          });
      } else {
        const text = message || files[0]?.name || '';
        return submit(
          `/${task.id}/${action}`,
          action === 'cancel'
            ? {}
            : {
                message: text,
                ...(expected && { expected_turn_id: expected }),
                ...(task.executor &&
                  task.supportsTurnTarget !== false &&
                  action === 'messages' &&
                  turnId && { input_turn_id: turnId }),
                ...(executor === 'internal' &&
                  action === 'messages' && { modelSelection: options.modelSelection }),
                ...(files.length && (await prepareAttachments(files, action, text))),
              },
          planVersion,
        );
      }
      return { task_id: task.id };
    },
  };
}
