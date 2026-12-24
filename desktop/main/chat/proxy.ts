import { deliveryScope } from '../portal/service-record';
import { deviceMessageHeader } from '../../shared/devices';
import { permissionPlanHeader } from '../../shared/security';
import { deliveryScopeHeader } from '../../shared/chat/history';
import { t } from '../locales/chat';
import { t as commonText } from '../../shared/locales/common';
import { llmMethods, llmPaths } from '../../shared/llm';
import { createHash, randomUUID } from 'node:crypto';
import { attachmentRequestSignal } from '../../shared/files/attachments';
import { attachmentRoute, handleAttachment, streamUpload } from './attachments';
import type { AttachmentDownloads } from './downloads';
import { handleImageGeneration, imageGenerationRoute } from './image-generations';
import type { Connection } from './connection';
import { submittedWorkSplits, type SubmittedWorkSplit } from '../../shared/work/split';
import type { ChatScene } from '../../shared/chat/scenes';
import { workCommandHint, workPageHint } from '../../shared/work/prompts';
import {
  attachmentContextHeading,
  attachmentMessageId,
  localAttachmentMessageId,
} from '../../shared/chat/guide';
import {
  chatText,
  historyText,
  imageMessageId,
  MAX_CHAT_REQUEST_BYTES,
} from '../../shared/chat/content';
import { chatFailureHeader, chatNetworkFailure, chatHttpFailure } from '../../shared/chat/network';
import { SceneGuides, sceneKey } from './scene-guide';

// i18n-ignore: Work source marker stored in Heart history.
const sourcePrefix = '事项消息标识 ';
const messageDigest = (text: string) => createHash('sha256').update(text).digest('hex');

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

interface ChatSend {
  key: string;
  computer: AbortController;
  digest?: string;
  reference?: string;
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
  attachmentSources?: Pick<AttachmentDownloads, 'bindSource' | 'sourcePaths'>;
  private requests = new Set<AbortController>();
  private chatSends = new Map<AbortController, ChatSend>();
  private lastWorkSource?: {
    key: string;
    reference: string;
    source: { sceneId: string; seq: number };
  };
  private guides = new SceneGuides();
  constructor(
    private getConnection: () => Connection | null,
    private fetchUpstream: typeof fetch,
    private scene?: ChatScene | (() => ChatScene | undefined),
    private resolveScene?: (id: string) => ChatScene | undefined,
    private notifyScenePortal = false,
    private diagnostic?: (details: Record<string, unknown>) => void,
    private sendChat: typeof fetch = fetchUpstream,
  ) {}
  get sending() {
    return this.chatSends.size > 0;
  }
  abortAll() {
    for (const controller of this.requests) controller.abort();
    this.requests.clear();
    this.chatSends.clear();
    this.guides.reset();
    this.lastWorkSource = undefined;
  }
  portalStateChanged() {
    this.guides.invalidate();
  }
  sceneContext(endpoint: string, sceneId: string, id: string) {
    const connection = this.getConnection();
    if (connection?.endpoint !== endpoint) throw new Error(t('sceneContextUnavailable'));
    return this.guides.read(sceneKey(connection, sceneId), id);
  }
  private activeChatTurn(key: string, includePreparing = false) {
    const turns = [...this.chatSends.entries()].filter(
      ([controller, turn]) =>
        !controller.signal.aborted &&
        turn.key === key &&
        (includePreparing || turn.digest !== undefined),
    );
    return turns.length === 1 ? turns[0][1] : undefined;
  }
  computerTurn(endpoint: string, sceneId: string): AbortSignal | undefined {
    const connection = this.getConnection();
    if (connection?.endpoint !== endpoint) return;
    const turn = this.activeChatTurn(sceneKey(connection, sceneId), true);
    if (turn?.digest !== undefined && !turn.computer.signal.aborted) return turn.computer.signal;
  }
  endComputerTurn(endpoint: string, sceneId: string) {
    const connection = this.getConnection();
    if (connection?.endpoint !== endpoint) return;
    const key = sceneKey(connection, sceneId);
    for (const turn of this.chatSends.values()) if (turn.key === key) turn.computer.abort();
  }
  async workChatSource(
    endpoint: string,
    sceneId: string,
    reference: string | undefined,
    signal: AbortSignal,
  ) {
    const connection = this.getConnection();
    if (signal.aborted || connection?.endpoint !== endpoint) return;
    if (reference !== undefined && !/^(?:[0-9a-f]{24}|[0-9a-f-]{36})$/.test(reference)) return;
    const key = sceneKey(connection, sceneId);
    const turn = this.activeChatTurn(key);
    if (!reference && !turn) return;
    const cached = this.lastWorkSource;
    if (reference && cached?.key === key && cached.reference === reference) return cached.source;
    const history = upstreamRequest(new Request('beings://chat/api/history?limit=100'), connection);
    const marker =
      reference && (reference.length === 24 ? ' → ' + reference : sourcePrefix + reference);
    const controller = new AbortController();
    const lookup = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(2500)]);
    this.requests.add(controller);
    try {
      const response = await this.fetchUpstream(history.url, {
        headers: history.headers,
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        signal: lookup,
      });
      if (!response.ok) return;
      const data = (await response.json()) as {
        messages?: {
          role: string;
          seq: number;
          scene_id: string;
          content: unknown;
          scene_meta?: { client_ref?: string; guide?: string };
        }[];
      };
      const current = this.getConnection();
      if (lookup.aborted || !current || sceneKey(current, sceneId) !== key) return;
      const users = data.messages?.flatMap((row) => {
        if (
          row.role !== 'user' ||
          row.scene_id !== sceneId ||
          !Number.isSafeInteger(row.seq) ||
          row.seq <= 0
        )
          return [];
        const content = historyText(row.content);
        return content === undefined ? [] : [{ ...row, content }];
      });
      const matches = marker
        ? users?.filter(
            (row) =>
              row.scene_meta?.client_ref === reference ||
              (typeof row.scene_meta?.guide === 'string' &&
                row.scene_meta.guide.includes(marker)) ||
              // i18n-ignore: Support work links created before scene_meta.guide.
              row.content
                .split('\n\n[客户端')
                .slice(1)
                .some((context) => context.includes(marker)),
          )
        : undefined;
      if (matches?.length === 1 && reference) {
        const source = { sceneId, seq: matches[0].seq };
        if (reference.length === 36) this.lastWorkSource = { key, reference, source };
        return source;
      }
      // Without a verified marker, link only a unique match for the same live user turn.
      if (!turn || !users || (reference && reference !== turn.reference) || matches?.length) return;
      if (this.activeChatTurn(key) !== turn) return;
      const exact = users.filter((row) => messageDigest(row.content) === turn.digest);
      if (exact.length === 1 && users.every((row) => row.seq <= exact[0].seq))
        return { sceneId, seq: exact[0].seq };
    } catch {
      /* The task can still keep its conversation when history is unavailable. */
    } finally {
      this.requests.delete(controller);
    }
  }
  async handle(request: Request): Promise<Response> {
    const connection = this.getConnection();
    let scene = typeof this.scene === 'function' ? this.scene() : this.scene;
    if (!connection)
      return Response.json(
        { error: t('connectToABeingFirst') },
        {
          status: 401,
          headers: { [chatFailureHeader]: 'disconnected' },
        },
      );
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
      const signal = attachmentRequestSignal(
        local.pathname,
        request.method,
        controller.signal,
        request.signal,
      );
      if (
        request.method === 'POST' &&
        local.pathname === '/api/attachments' &&
        request.headers.get('Accept') === 'application/x-ndjson'
      ) {
        return streamUpload(
          request,
          connection,
          scene,
          this.fetchUpstream,
          signal,
          () => controller.abort(),
          () => this.requests.delete(controller),
          this.attachmentSources,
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
          this.attachmentSources,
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
    const turn: ChatSend | undefined =
      isChatSend && scene
        ? { key: sceneKey(connection, scene.scene_id), computer: new AbortController() }
        : undefined;
    if (turn && scene) {
      // An accepted follow-up can reuse the older stream. Retire its grant
      // immediately, even if the new request finishes before the older one.
      this.endComputerTurn(connection.endpoint, scene.scene_id);
      this.chatSends.set(controller, turn);
      controller.signal.addEventListener('abort', () => turn.computer.abort(), { once: true });
    }
    const abort = () => controller.abort();
    request.signal.addEventListener('abort', abort, { once: true });
    if (request.signal.aborted) abort();
    let submission: ChatSubmission | undefined;
    const cleanup = () => {
      submission?.close();
      submission = undefined;
      this.requests.delete(controller);
      this.chatSends.delete(controller);
      turn?.computer.abort();
      request.signal.removeEventListener('abort', abort);
    };
    // Header timeout only. Long-running chat streams must remain open.
    const startedAt = Date.now();
    const timeout = setTimeout(
      () => controller.abort(new DOMException('Header timeout', 'TimeoutError')),
      30_000,
    );
    let stage: 'prepare' | 'headers' | 'body' = 'prepare';
    const logFailure = (
      source: 'client' | 'upstream',
      failure: string,
      status: number,
      code?: string,
    ) => {
      if (failure === 'cancelled') return;
      this.diagnostic?.({
        path: local.pathname,
        method: request.method,
        stage,
        source,
        failure,
        status,
        durationMs: Date.now() - startedAt,
        code,
      });
    };
    let guide: ReturnType<SceneGuides['prepare']> | undefined;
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
      if (turn && scene) {
        if (body instanceof ArrayBuffer && body.byteLength > MAX_CHAT_REQUEST_BYTES) {
          clearTimeout(timeout);
          cleanup();
          return Response.json({ error: t('attachmentTooLarge') }, { status: 413 });
        }
        let message, text;
        try {
          message = JSON.parse(new TextDecoder().decode(body as ArrayBuffer));
          text = chatText(message);
          if (
            text === undefined ||
            (message.scene_meta?.guide !== undefined &&
              (typeof message.scene_meta.guide !== 'string' ||
                message.scene_meta.guide.length > 512000))
          )
            throw new Error('Invalid chat body');
        } catch {
          clearTimeout(timeout);
          cleanup();
          return Response.json({ error: t('invalidChatRequest') }, { status: 400 });
        }
        // Only the host creates a submission. Neither caller headers nor JSON
        // fields are used to associate a later Relay request with this send.
        if ((text.trim() || message.content !== undefined) && this.onSubmission) {
          submission = await this.onSubmission(
            connection,
            scene.scene_id,
            text.trim() ? text : commonText('image'),
            controller.signal,
            request.headers.get(permissionPlanHeader) ?? undefined,
            request.headers.get(deviceMessageHeader) ?? undefined,
          );
          if (submission) upstream.headers.set('X-Portal-Submission', submission.id);
          controller.signal.throwIfAborted();
        }
        // Resolve local references here. Never forward handles or accept paths from the page.
        // The main process owns the client, room, Portal and work source identities.
        const meta = message.scene_meta;
        let context: string = meta?.guide ?? '';
        const ref = typeof meta?.client_ref === 'string' ? meta.client_ref : '';
        const documents = attachmentMessageId.test(ref) || localAttachmentMessageId.test(ref);
        let clientRef =
          documents || (message.content && imageMessageId.test(ref)) ? ref : undefined;
        const { key } = turn;
        const paths = documents
          ? await this.attachmentSources?.sourcePaths(
              connection.endpoint,
              key,
              meta.attachment_sources,
              controller.signal,
            )
          : undefined;
        controller.signal.throwIfAborted();
        const splits = this.onWorkSplit ? submittedWorkSplits(text) : [];
        if (splits.length) {
          const refs = [];
          for (const split of splits) {
            const ref = await this.onWorkSplit!(connection.endpoint, scene.scene_id, split);
            submission?.bindSplit?.(ref);
            refs.push(`${split.title} → ${ref}`);
          }
          // i18n-ignore: Work source links for confirmed plans.
          context += `\n本轮确认的拆分记录（按方案顺序）：${refs.join('；')}。portal_work 创建或更新对应任务、目标时传 splitRef；quote 逐字引用该任务交付要求（最多 2000 字）。沿用确认的编排和依赖。`;
        }
        // Ignore commands quoted in attachment data.
        const instructions = context.split(attachmentContextHeading, 1)[0].trimEnd();
        const plainWork =
          instructions === workCommandHint ||
          (instructions.startsWith(workPageHint) &&
            (!instructions.includes('\n') || instructions.endsWith('\n' + workCommandHint)));
        const reference =
          !plainWork && /\bportal_work\b/.test(instructions) ? randomUUID() : undefined;
        let sourceHint = '';
        if (reference) {
          clientRef ??= reference;
          // i18n-ignore: Work source reference for this turn only.
          sourceHint = `${sourcePrefix}${reference}。创建或更新任务、目标时传 sourceRef。`;
        }
        turn.digest = messageDigest(text);
        turn.reference = reference;
        guide = this.guides.prepare(
          key,
          scene,
          this.notifyScenePortal,
          context,
          clientRef,
          sourceHint,
          paths,
        );
        body = JSON.stringify({
          ...message,
          scene_id: scene.scene_id,
          scene_meta: guide.scene_meta,
        });
        if (Buffer.byteLength(body) > MAX_CHAT_REQUEST_BYTES) {
          guide.finish(false);
          clearTimeout(timeout);
          cleanup();
          return Response.json({ error: t('attachmentTooLarge') }, { status: 413 });
        }
        upstream.headers.set('content-type', 'application/json');
      }
      stage = 'headers';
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
      clearTimeout(timeout);
      if (!response.ok || response.status === 202) turn?.computer.abort();
      guide?.finish(response.ok);
      if (!response.ok) logFailure('upstream', chatHttpFailure(response.status), response.status);
      stage = 'body';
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
              const { failure, code } = chatNetworkFailure(error, controller.signal);
              logFailure('client', failure, response.status, code);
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
    } catch (error) {
      guide?.finish(false);
      clearTimeout(timeout);
      cleanup();
      const { failure, code } =
        stage === 'prepare' && !controller.signal.aborted
          ? { failure: 'client' as const, code: undefined }
          : chatNetworkFailure(error, controller.signal);
      const headers = { [chatFailureHeader]: failure };
      if (failure === 'cancelled') return new Response(null, { status: 499, headers });
      const status = failure === 'timeout' ? 504 : failure === 'client' ? 500 : 502;
      logFailure('client', failure, status, code);
      const message =
        failure === 'timeout'
          ? t('beingTimeout')
          : failure === 'client'
            ? t('chatUnavailable')
            : t('beingNetworkError');
      return Response.json({ error: message }, { status, headers });
    }
  }
}
