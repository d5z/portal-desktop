import { deliveryScope } from '../portal/service-record';
import { deviceMessageHeader } from '../../shared/devices';
import { permissionPlanHeader } from '../../shared/security';
import { deliveryScopeHeader } from '../../shared/chat/history';
import { t } from '../locales/chat';
import { llmMethods, llmPaths } from '../../shared/llm';
import { randomUUID } from 'node:crypto';
import { ATTACHMENT_TRANSFER_TIMEOUT_MS, attachmentError } from '../../shared/files/attachments';
import { attachmentRoute, handleAttachment } from './attachments';
import { handleImageGeneration, imageGenerationRoute } from './image-generations';
import type { Connection } from './connection';
import { submittedWorkSplits, type SubmittedWorkSplit } from '../../shared/work/split';
import type { ChatScene } from '../../shared/chat/scenes';
import { workCommandHint, workPageHint } from '../../shared/work/prompts';
import { stripScenePortalNotice, withScenePortalNotice } from '../../shared/chat/portal-context';

// i18n-ignore: Slash command envelope shared with composer-command-context.
const commandEnd = '\n[/客户端斜杠功能上下文]';
// i18n-ignore: Work source marker stored in Heart history.
const sourcePrefix = '事项消息标识 ';

export const chatRoutes: Record<string, readonly string[]> = {
  '/health': ['GET'],
  '/api/status': ['GET'],
  '/api/history': ['GET'],
  '/api/stream/active': ['GET'],
  '/api/chat/stream': ['POST'],
  '/api/stop': ['POST'],
  ...llmMethods,
};
export function upstreamRequest(request: Request, connection: Connection) {
  const local = new URL(request.url);
  if (
    local.protocol !== 'beings:' ||
    local.hostname !== 'chat' ||
    !chatRoutes[local.pathname]?.includes(request.method)
  ) {
    throw new Error('API route not allowed');
  }
  const url = new URL(connection.endpoint + local.pathname);
  for (const key of ['limit', 'after']) {
    const value = local.searchParams.get(key);
    if (value !== null && /^\d{1,16}$/.test(value)) url.searchParams.set(key, value);
  }
  if (local.pathname === '/api/history') {
    const epoch = local.searchParams.get('history_epoch');
    if (epoch && epoch.length <= 256) url.searchParams.set('history_epoch', epoch);
  }
  if (local.pathname === llmPaths.models) {
    const route = local.searchParams.get('route');
    if (route && route.length <= 256) url.searchParams.set('route', route);
  }
  const headers = new Headers();
  if (connection.authMode === 'relay_header') headers.set('X-Relay-Secret', connection.relaySecret);
  else url.searchParams.set('token', connection.token);
  if (request.headers.has('content-type'))
    headers.set('content-type', request.headers.get('content-type')!);
  headers.set('accept', request.headers.get('accept') || '*/*');
  if (!connection.homeAccountId && local.pathname.startsWith('/api/llm/'))
    headers.set('X-Relay-Secret', connection.relaySecret);
  return { url: url.href, headers };
}

interface ChatSubmission {
  id: string;
  close(): void;
  ticket?: string;
  bindSplit?(ref: string): void;
}

export class ChatProxy {
  readonly submissions = new Map<string, { connection: Connection; scene: string }>();
  onSubmission?: (
    connection: Connection,
    scene: string,
    message: string,
    signal: AbortSignal,
    continuation?: string,
    deviceMessageId?: string,
  ) => Promise<ChatSubmission | undefined>;
  onWorkSplit?: (endpoint: string, sceneId: string, split: SubmittedWorkSplit) => Promise<string>;
  onAttachmentUploaded?: (
    token: string,
    endpoint: string,
    id: string,
    checksum: string,
  ) => Promise<void>;
  private requests = new Set<AbortController>();
  private chatSends = new Set<AbortController>();
  private lastWorkSource?: {
    scope: string;
    reference: string;
    source: { sceneId: string; seq: number };
  };
  private noticeSequence = 0;
  private portalRevision = 0;
  private acceptedNotice?: { key: string; sequence: number };
  constructor(
    private getConnection: () => Connection | null,
    private fetchUpstream: typeof fetch,
    private scene?: ChatScene | (() => ChatScene | undefined),
    private resolveScene?: (id: string) => ChatScene | undefined,
    private notifyScenePortal = false,
    private sendChat: typeof fetch = fetchUpstream,
  ) {}
  get sending() {
    return this.chatSends.size > 0;
  }
  abortAll() {
    for (const controller of this.requests) controller.abort();
    this.requests.clear();
    this.chatSends.clear();
  }
  portalStateChanged() {
    this.portalRevision++;
  }
  async workChatSource(endpoint: string, sceneId: string, reference: string, signal: AbortSignal) {
    const connection = this.getConnection();
    if (connection?.endpoint !== endpoint || !/^(?:[0-9a-f]{24}|[0-9a-f-]{36})$/.test(reference))
      return;
    const scope = deliveryScope(connection);
    const cached = this.lastWorkSource;
    if (
      cached?.scope === scope &&
      cached.reference === reference &&
      cached.source.sceneId === sceneId
    )
      return cached.source;
    const history = upstreamRequest(new Request('beings://chat/api/history?limit=100'), connection);
    const marker = reference.length === 24 ? ' → ' + reference : sourcePrefix + reference;
    try {
      const response = await this.fetchUpstream(history.url, {
        headers: history.headers,
        redirect: 'error',
        credentials: 'omit',
        signal: AbortSignal.any([signal, AbortSignal.timeout(2500)]),
      });
      if (!response.ok) return;
      const data = (await response.json()) as {
        messages?: { role: string; seq: number; scene_id: string; content: string }[];
      };
      const matches = data.messages?.filter(
        (row) =>
          row.role === 'user' &&
          row.scene_id === sceneId &&
          Number.isSafeInteger(row.seq) &&
          row.seq > 0 &&
          typeof row.content === 'string' &&
          // i18n-ignore: Match historic client metadata only.
          row.content
            .split('\n\n[客户端')
            .slice(1)
            .some((context) => context.includes(marker)),
      );
      const active = this.getConnection();
      if (matches?.length === 1 && active && deliveryScope(active) === scope) {
        const source = { sceneId, seq: matches[0].seq };
        if (reference.length === 36) this.lastWorkSource = { scope, reference, source };
        return source;
      }
    } catch {
      /* The task can still keep its conversation when history is unavailable. */
    }
  }
  async handle(request: Request): Promise<Response> {
    const connection = this.getConnection();
    let scene = typeof this.scene === 'function' ? this.scene() : this.scene;
    if (!connection) return Response.json({ error: t('connectToABeingFirst') }, { status: 401 });
    const expectedEndpoint = request.headers.get('X-Portal-Being-Endpoint');
    const expectedScope = request.headers.get(deliveryScopeHeader);
    if (
      (expectedEndpoint && expectedEndpoint !== connection.endpoint) ||
      (expectedScope !== null && expectedScope !== deliveryScope(connection))
    )
      return Response.json({ error: t('conversationConnectionChanged') }, { status: 409 });
    const local = new URL(request.url);
    if (
      local.protocol === 'beings:' &&
      local.hostname === 'chat' &&
      imageGenerationRoute(local.pathname)
    ) {
      const controller = new AbortController();
      this.requests.add(controller);
      try {
        return await handleImageGeneration(
          request,
          connection,
          this.fetchUpstream,
          AbortSignal.any([controller.signal, request.signal, AbortSignal.timeout(30000)]),
        );
      } catch {
        return Response.json({ error: t('imageStatusUnavailableTryAgainLater') }, { status: 502 });
      } finally {
        this.requests.delete(controller);
      }
    }
    const attachment =
      local.protocol === 'beings:' &&
      local.hostname === 'chat' &&
      attachmentRoute(local.pathname, request.method);
    if (attachment) {
      const requestedScene = request.headers.get('X-Portal-Scene-Id');
      if (requestedScene && requestedScene !== scene?.scene_id)
        scene = this.resolveScene?.(requestedScene);
      const controller = new AbortController();
      this.requests.add(controller);
      const signal = AbortSignal.any([
        controller.signal,
        request.signal,
        AbortSignal.timeout(
          (request.method === 'POST' && local.pathname === '/api/attachments') ||
            local.pathname.endsWith('/content')
            ? ATTACHMENT_TRANSFER_TIMEOUT_MS
            : 60000,
        ),
      ]);
      if (
        request.method === 'POST' &&
        local.pathname === '/api/attachments' &&
        request.headers.get('Accept') === 'application/x-ndjson'
      ) {
        const encoder = new TextEncoder();
        const cleanup = () => this.requests.delete(controller);
        let cancelled = false;
        let stage = t('preparingAttachment');
        return new Response(
          new ReadableStream({
            start: (stream) => {
              const emit = (value: unknown) => {
                if (!cancelled) stream.enqueue(encoder.encode(JSON.stringify(value) + '\n'));
              };
              void handleAttachment(
                request,
                connection,
                scene,
                this.fetchUpstream,
                signal,
                (progress) => {
                  stage =
                    progress.phase === 'uploading'
                      ? t('uploadingToObjectStorage')
                      : progress.phase === 'confirming'
                        ? t('confirmingUpload')
                        : t('preparingAttachmentHint');
                  emit({ type: 'progress', ...progress });
                },
                this.onAttachmentUploaded,
              )
                .then(async (response) => {
                  const value = await response.json().catch(() => ({}));
                  emit(
                    response.ok
                      ? { type: 'complete', attachment: value }
                      : {
                          type: 'error',
                          status: response.status,
                          error: t('stageHttpError', {
                            stage,
                            status: response.status,
                            value: attachmentError(
                              new Error(
                                typeof value.error === 'string'
                                  ? value.error
                                  : String(value.error?.code || t('serviceReturnedAnError')),
                              ),
                            ),
                          }),
                        },
                  );
                })
                .catch((error) =>
                  emit({
                    type: 'error',
                    error: t('stageError', {
                      stage,
                      value: attachmentError(signal.aborted ? signal.reason : error),
                    }),
                  }),
                )
                .finally(() => {
                  cleanup();
                  if (!cancelled) stream.close();
                });
            },
            cancel() {
              cancelled = true;
              controller.abort();
              cleanup();
            },
          }),
          { headers: { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' } },
        );
      }
      try {
        const response = await handleAttachment(
          request,
          connection,
          scene,
          this.fetchUpstream,
          signal,
          undefined,
          this.onAttachmentUploaded,
        );
        if (!response.body) {
          this.requests.delete(controller);
          return response;
        }
        const reader = response.body.getReader();
        const cleanup = () => this.requests.delete(controller);
        return new Response(
          new ReadableStream({
            async pull(stream) {
              try {
                const chunk = await reader.read();
                if (chunk.done) {
                  cleanup();
                  stream.close();
                } else stream.enqueue(chunk.value);
              } catch (error) {
                cleanup();
                stream.error(error);
              }
            },
            async cancel() {
              controller.abort();
              cleanup();
              await reader.cancel().catch(() => {});
            },
          }),
          { status: response.status, headers: response.headers },
        );
      } catch {
        this.requests.delete(controller);
        return Response.json({ error: t('attachmentRequestFailed') }, { status: 502 });
      }
    }
    let upstream: ReturnType<typeof upstreamRequest>;
    try {
      upstream = upstreamRequest(request, connection);
    } catch {
      return new Response('Not found', { status: 404 });
    }
    const isChatSend =
      request.method === 'POST' && new URL(request.url).pathname === '/api/chat/stream';
    if (isChatSend && !scene) {
      return Response.json({ error: t('chatUnavailable') }, { status: 409 });
    }
    const expectedScene = request.headers.get('X-Portal-Scene-Id');
    if (isChatSend && expectedScene && expectedScene !== scene?.scene_id)
      scene = this.resolveScene?.(expectedScene);
    if (isChatSend && expectedScene && expectedScene !== scene?.scene_id)
      return Response.json({ error: t('conversationChangedRetryInTheOriginal') }, { status: 409 });
    const controller = new AbortController();
    this.requests.add(controller);
    if (isChatSend) this.chatSends.add(controller);
    const abort = () => controller.abort();
    request.signal.addEventListener('abort', abort, { once: true });
    if (request.signal.aborted) abort();
    let submission: ChatSubmission | undefined;
    const cleanup = () => {
      submission?.close();
      submission = undefined;
      this.requests.delete(controller);
      this.chatSends.delete(controller);
      request.signal.removeEventListener('abort', abort);
    };
    // Header timeout only. Long-running chat streams must remain open.
    const timeout = setTimeout(abort, 30_000);
    let notice: { key: string; sequence: number } | undefined;
    try {
      let body: ArrayBuffer | string | undefined = ['POST', 'PATCH'].includes(request.method)
        ? await request.arrayBuffer()
        : undefined;
      if (body && (local.pathname === llmPaths.config || local.pathname === llmPaths.keys)) {
        let input;
        try {
          input = JSON.parse(new TextDecoder().decode(body));
        } catch {
          clearTimeout(timeout);
          cleanup();
          return Response.json({ error: t('invalidModelRequest') }, { status: 400 });
        }
        const valid =
          input &&
          typeof input === 'object' &&
          !Array.isArray(input) &&
          body.byteLength <= 16384 &&
          (local.pathname === llmPaths.keys
            ? typeof input.route === 'string' &&
              input.route.length > 0 &&
              input.route.length <= 256 &&
              typeof input.api_key === 'string' &&
              input.api_key.trim().length > 0
            : Object.entries(input).every(
                ([key, value]) =>
                  [
                    'model',
                    'provider',
                    'base_url',
                    'api',
                    'api_key',
                    'thinking',
                    'temperature',
                    'rollback',
                    'sbs_enabled',
                  ].includes(key) && ['string', 'number', 'boolean'].includes(typeof value),
              ));
        if (!valid) {
          clearTimeout(timeout);
          cleanup();
          return Response.json({ error: t('invalidModelRequest') }, { status: 400 });
        }
      }
      if (isChatSend) {
        let message;
        try {
          message = JSON.parse(new TextDecoder().decode(body as ArrayBuffer));
          if (!message || typeof message !== 'object' || Array.isArray(message))
            throw new Error('Invalid chat body');
        } catch {
          clearTimeout(timeout);
          cleanup();
          return Response.json({ error: t('invalidChatRequest') }, { status: 400 });
        }
        // Only the host creates a submission. Neither caller headers nor JSON
        // fields are used to associate a later Relay request with this send.
        if (
          scene &&
          typeof message.message === 'string' &&
          message.message.trim() &&
          this.onSubmission
        ) {
          submission = await this.onSubmission(
            connection,
            scene.scene_id,
            message.message,
            controller.signal,
            request.headers.get(permissionPlanHeader) ?? undefined,
            request.headers.get(deviceMessageHeader) ?? undefined,
          );
          if (submission) upstream.headers.set('X-Portal-Submission', submission.id);
          controller.signal.throwIfAborted();
        }
        // The main process owns send identity, regardless of the visible history
        // scope or any scene fields supplied by the renderer, splices or retries.
        // The short Portal cue is opt-in for desktop sends, and is generated
        // from main-process identity rather than renderer-supplied metadata.
        if (scene && this.onWorkSplit && typeof message.message === 'string') {
          const splits = submittedWorkSplits(message.message);
          if (splits.length) {
            const refs = [];
            for (const split of splits) {
              controller.signal.throwIfAborted();
              const current = this.getConnection();
              if (!current || deliveryScope(current) !== deliveryScope(connection)) {
                clearTimeout(timeout);
                cleanup();
                return new Response(null, { status: 409 });
              }
              const ref = await this.onWorkSplit(connection.endpoint, scene.scene_id, split);
              submission?.bindSplit?.(ref);
              refs.push(`${split.title} → ${ref}`);
            }
            // i18n-ignore: Instructions attached to a confirmed Work plan before dispatch.
            const hint = `本轮确认的拆分记录（按方案顺序）：${refs.join('；')}。单项任务确认按交付要求创建或更新一项任务；目标确认按预期和验收条件创建或更新目标，并落实已选任务及依赖。显式自定义的任务步骤沿用确认的编排。通过 portal_work 执行 task.create、goal.create、task.update、goal.update 时在 input 加入对应的 splitRef，复用已有任务时用 task.update 关联原记录。`;
            // i18n-ignore: Preserve the existing instruction for Work requirement quotations.
            message.message = message.message.replace(
              commandEnd,
              () =>
                '\n' +
                hint +
                ' 任务的 quote 字段逐字引用确认方案正文中对应本任务的交付要求，最多 2000 字；你的补充写入 description 或 specification。' +
                commandEnd,
            );
          }
        }
        // i18n-ignore: Extract the last slash command envelope.
        const context =
          typeof message.message === 'string'
            ? message.message.split('\n\n[客户端斜杠功能上下文]\n').at(-1)
            : '';
        const workHintEnd = workCommandHint + commandEnd;
        const plainWork =
          context === workHintEnd ||
          (context?.startsWith(workPageHint) && context.endsWith('\n' + workHintEnd));
        if (
          !plainWork &&
          scene &&
          typeof message.message === 'string' &&
          message.message.includes(commandEnd.trimStart()) &&
          /\bportal_work\b/.test(context ?? '')
        ) {
          const reference = randomUUID();
          message.message = message.message.replace(
            commandEnd,
            () =>
              // i18n-ignore: Existing Work source reference protocol.
              '\n' +
              sourcePrefix +
              reference +
              '。本轮创建或更新任务、目标时将此标识作为 sourceRef 放入 portal_work 的 input。' +
              commandEnd,
          );
        }
        if (!plainWork && this.notifyScenePortal && scene && typeof message.message === 'string') {
          notice = {
            key: JSON.stringify([connection.endpoint, scene, this.portalRevision]),
            sequence: ++this.noticeSequence,
          };
          message.message = stripScenePortalNotice(message.message);
          if (notice.key !== this.acceptedNotice?.key)
            message.message = withScenePortalNotice(message.message, scene);
        }
        body = JSON.stringify({ ...message, ...scene });
        upstream.headers.set('content-type', 'application/json');
      }
      const send = isChatSend ? this.sendChat : this.fetchUpstream;
      const response = await send(upstream.url, {
        method: request.method,
        headers: upstream.headers,
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        body,
        signal: controller.signal,
      });
      // A failed request must not consume the notice. Ignore late responses
      // from older sends so they cannot replace the latest accepted context.
      if (response.ok && notice && notice.sequence > (this.acceptedNotice?.sequence || 0))
        this.acceptedNotice = notice;
      clearTimeout(timeout);
      const headers = new Headers({
        'Cache-Control': 'no-store',
        'Content-Type': response.headers.get('content-type') || 'application/json',
      });
      if (response.ok && submission?.ticket) headers.set(permissionPlanHeader, submission.ticket);
      if (!response.body || response.status === 204 || response.status === 304) {
        cleanup();
        return new Response(null, { status: response.status, headers });
      }
      const reader = response.body.getReader();
      return new Response(
        new ReadableStream({
          async pull(stream) {
            try {
              const result = await reader.read();
              if (result.done) {
                cleanup();
                stream.close();
              } else stream.enqueue(result.value);
            } catch (error) {
              cleanup();
              stream.error(error);
            }
          },
          async cancel() {
            controller.abort();
            cleanup();
            await reader.cancel().catch(() => {});
          },
        }),
        { status: response.status, headers },
      );
    } catch {
      clearTimeout(timeout);
      cleanup();
      return Response.json({ error: t('couldNotConnectToBeingCheck') }, { status: 502 });
    }
  }
}
