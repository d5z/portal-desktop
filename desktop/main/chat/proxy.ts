import { ATTACHMENT_TRANSFER_TIMEOUT_MS } from '../../shared/attachment-limits';
import {attachmentError} from '../../shared/attachment-error';
import { attachmentRoute, handleAttachment } from './attachments';
import { handleImageGeneration, imageGenerationRoute } from './image-generations';
import type { Connection } from './connection';
import type { ChatScene } from '../../shared/types';
import { stripScenePortalNotice, withScenePortalNotice } from '../../shared/scene-portal-context';
import { gateMessageCap } from '../../shared/work-gate-message';
import { scheduleMessageCap } from '../../shared/work-schedule-message';
import { withWorkHere } from '../../shared/work-here-block';
import { taskSaid } from '../../shared/work-task';

/** How long a message may wait for 我在哪, in milliseconds. Past it the message goes out without. */
export const workHereWait = 300;

/**
 * The client's own voice in one chat of a Being. `send` puts a message there and answers whether the Being took it. A
 * message sent with `autoRunLimit` is a schedule message, held to `scheduleMessageCap`; one without is a gate message,
 * held to `gateMessageCap`. `spent` says that the chat has had that many since the person last spoke, so `send` would refuse.
 */
export interface ClientChat {
  send(message: string, autoRunLimit?: number): Promise<boolean>;
  spent(autoRunLimit?: number): boolean;
}

/** What the proxy asks of the task service to hold the turn-end gate. The proxy never reads the task store itself. */
export interface TurnGate {
  /** The newest work event seq of the Being, taken when a turn is sent. `said` is what the person said in this chat; it is absent when the client sent the message itself. */
  turnStart(endpoint: string, sceneId: string, said?: string): Promise<number>;
  /** A turn of the main conversation ended. `since` is the seq when the person last spoke in this chat. */
  afterTurn(endpoint: string, sceneId: string, turnStartSeq: number, chat: ClientChat & { since: number }): Promise<void>;
  /** 我在哪 for a message to the Being: the text while a task is in its hands, nothing when none is. */
  workHere(endpoint: string): Promise<string | undefined>;
}

const routes: Record<string, string[]> = {
  '/health': ['GET'], '/api/status': ['GET'], '/api/history': ['GET'],
  '/api/stream/active': ['GET'], '/api/chat/stream': ['POST'], '/api/stop': ['POST'],
  '/api/llm/config': ['GET', 'PATCH'],
  '/api/llm/routes': ['GET'], '/api/llm/models': ['GET'], '/api/llm/keys': ['POST'],
};
export function upstreamRequest(request: Request, connection: Connection) {
  const local = new URL(request.url);
  if (local.protocol !== 'beings:' || local.hostname !== 'chat' || !routes[local.pathname]?.includes(request.method)) {
    throw new Error('API route not allowed');
  }
  const url = new URL(connection.endpoint + local.pathname);
  for (const key of ['limit', 'after']) {
    const value = local.searchParams.get(key);
    if (value !== null && /^\d{1,16}$/.test(value)) url.searchParams.set(key, value);
  }
  if (local.pathname === '/api/llm/models') {
    const route = local.searchParams.get('route');
    if (route && route.length <= 256) url.searchParams.set('route', route);
  }
  url.searchParams.set('token', connection.token);
  const headers = new Headers();
  if (request.headers.has('content-type')) headers.set('content-type', request.headers.get('content-type')!);
  headers.set('accept', request.headers.get('accept') || '*/*');
  if (local.pathname.startsWith('/api/llm/')) headers.set('X-Relay-Secret', connection.relaySecret);
  return { url: url.href, headers };
}

export class ChatProxy {
  onAttachmentUploaded?: (token:string, endpoint:string, id:string, checksum:string) => Promise<void>;
  private requests = new Set<AbortController>();
  private noticeSequence = 0;
  private portalRevision = 0;
  private acceptedNotice?: { key: string; sequence: number };
  /** Per Being and scene: the work seq when the person last spoke there, and the gate messages and schedule messages sent since. */
  private gateChats = new Map<string, { since: Promise<number>; sent: number; scheduled: number }>();
  /**
   * `turnGate` is looked up when a turn is sent, because the task service is built after the proxy. Without one, no
   * turn is judged. What the gate throws goes to `reportGate` and nowhere else.
   */
  constructor(private getConnection: () => Connection | null, private fetchUpstream: typeof fetch, private scene?: ChatScene | (() => ChatScene | undefined), private resolveScene?: (id: string) => ChatScene | undefined, private notifyScenePortal = false,
    private turnGate?: () => TurnGate | undefined, private reportGate: (error: unknown) => void = () => {}) {}
  abortAll() { for (const controller of this.requests) controller.abort(); this.requests.clear(); }
  portalStateChanged() { this.portalRevision++; }
  /**
   * The one way the client itself speaks to a Being: a gate message or a schedule message goes out as a chat send of
   * this same proxy, in the same scene, and its stream is read here. Nobody on the page asked for it, and reading it to
   * its end is what ends that turn and judges it in its place.
   *
   * `person` says a person just acted outside the chat (answered a decision), which starts the counts again like a
   * message from them does. A chat nobody has spoken in since the client started gets its counts here.
   */
  clientChat(endpoint: string, sceneId: string, person = false): ClientChat {
    const key = JSON.stringify([endpoint, sceneId]);
    if (person || !this.gateChats.has(key)) this.gateChats.set(key, { since: Promise.resolve(0), sent: 0, scheduled: 0 });
    // Read when asked: the person may have spoken again since the turn ended.
    const spent = (autoRunLimit?: number) => {
      const chat = this.gateChats.get(key)!;
      return autoRunLimit === undefined ? chat.sent >= gateMessageCap : chat.scheduled >= scheduleMessageCap(autoRunLimit);
    };
    return { spent, send: async (message, autoRunLimit) => {
      if (spent(autoRunLimit)) return false;
      // The place is taken before the message goes out, so two sends at once cannot both have the last one. It is
      // given back when the Being did not take the message: a Heart that cannot be reached uses up nothing. Given
      // back to the counts it was taken from: if the person spoke meanwhile, the chat has new ones.
      const chat = this.gateChats.get(key)!, count = autoRunLimit === undefined ? 'sent' : 'scheduled';
      chat[count]++;
      let taken = false;
      try {
        const response = await this.handle(new Request('beings://chat/api/chat/stream', { method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Portal-Being-Endpoint': endpoint, 'X-Portal-Scene-Id': sceneId }, body: JSON.stringify({ message }) }), true);
        void response.body?.pipeTo(new WritableStream()).catch(() => {});
        taken = response.ok;
      } finally { if (!taken) chat[count]--; }
      return taken;
    } };
  }
  /** The turn-end gate, once the stream of a turn was read to its end. */
  private async judgeTurn(gate: TurnGate, endpoint: string, sceneId: string, turnStart: Promise<number>) {
    await gate.afterTurn(endpoint, sceneId, await turnStart, { ...this.clientChat(endpoint, sceneId), since: await this.gateChats.get(JSON.stringify([endpoint, sceneId]))!.since });
  }
  /** `clientMessage` marks a send the client made itself: a gate message or a schedule message. Every other chat send is the person speaking. */
  async handle(request: Request, clientMessage = false): Promise<Response> {
    const connection = this.getConnection();
    let scene = typeof this.scene === "function" ? this.scene() : this.scene;
    if (!connection) return Response.json({ error: '请先连接 Being。' }, { status: 401 });
    const expectedEndpoint = request.headers.get('X-Portal-Being-Endpoint');
    if (expectedEndpoint && expectedEndpoint !== connection.endpoint)
      return Response.json({ error: 'Being 连接已切换，请刷新对话后重试。' }, { status: 409 });
    const local = new URL(request.url);
    if (local.protocol === 'beings:' && local.hostname === 'chat' && imageGenerationRoute(local.pathname)) {
      const controller = new AbortController();
      this.requests.add(controller);
      try {
        return await handleImageGeneration(request, connection, this.fetchUpstream,
          AbortSignal.any([controller.signal, request.signal, AbortSignal.timeout(30000)]));
      } catch {
        return Response.json({error:'生图状态暂时无法查询，请稍后重试。'}, {status:502});
      } finally { this.requests.delete(controller); }
    }
    const attachment = local.protocol === 'beings:' && local.hostname === 'chat' && attachmentRoute(local.pathname, request.method);
    if (attachment) {
      const requestedScene = request.headers.get('X-Portal-Scene-Id');
      if (requestedScene && requestedScene !== scene?.scene_id) scene = this.resolveScene?.(requestedScene);
      const controller = new AbortController();
      this.requests.add(controller);
      const signal = AbortSignal.any([controller.signal, request.signal, AbortSignal.timeout((request.method === 'POST' && local.pathname === '/api/attachments') || local.pathname.endsWith('/content') ? ATTACHMENT_TRANSFER_TIMEOUT_MS : 60000)]);
      if (request.method === 'POST' && local.pathname === '/api/attachments' && request.headers.get('Accept') === 'application/x-ndjson') {
        const encoder = new TextEncoder();
        const cleanup = () => this.requests.delete(controller);
        let cancelled = false;
        let stage = '准备附件';
        return new Response(new ReadableStream({
          start: stream => {
            const emit = (value: unknown) => { if (!cancelled) stream.enqueue(encoder.encode(JSON.stringify(value) + '\n')); };
            void handleAttachment(request, connection, scene, this.fetchUpstream, signal, progress => {
              stage = progress.phase === 'uploading' ? '上传至对象存储' : progress.phase === 'confirming' ? '确认上传结果' : '准备附件或申请上传地址';
              emit({type:'progress',...progress});
            }, this.onAttachmentUploaded)
              .then(async response => {
                const value = await response.json().catch(() => ({}));
                emit(response.ok ? {type:'complete',attachment:value} : {type:'error',status:response.status,error:`${stage}失败 (HTTP ${response.status})：${attachmentError(new Error(typeof value.error === 'string' ? value.error : String(value.error?.code || '服务返回错误')))}`});
              }).catch(error => emit({type:'error',error:`${stage}失败：${attachmentError(signal.aborted ? signal.reason : error)}`}))
              .finally(() => { cleanup(); if (!cancelled) stream.close(); });
          },
          cancel() { cancelled = true; controller.abort(); cleanup(); },
        }), {headers:{'Content-Type':'application/x-ndjson','Cache-Control':'no-store'}});
      }
      try {
        const response = await handleAttachment(request, connection, scene, this.fetchUpstream, signal, undefined, this.onAttachmentUploaded);
        if (!response.body) { this.requests.delete(controller); return response; }
        const reader = response.body.getReader();
        const cleanup = () => this.requests.delete(controller);
        return new Response(new ReadableStream({
          async pull(stream) {
            try {
              const chunk = await reader.read();
              if (chunk.done) { cleanup(); stream.close(); } else stream.enqueue(chunk.value);
            } catch (error) { cleanup(); stream.error(error); }
          },
          async cancel() { controller.abort(); cleanup(); await reader.cancel().catch(() => {}); },
        }), {status:response.status, headers:response.headers});
      } catch {
        this.requests.delete(controller);
        return Response.json({error: '附件请求失败，请检查连接、服务配置或文件大小后重试。'}, {status: 502});
      }
    }
    let upstream: ReturnType<typeof upstreamRequest>;
    try { upstream = upstreamRequest(request, connection); }
    catch { return new Response('Not found', { status: 404 }); }
    const isChatSend = request.method === 'POST' && new URL(request.url).pathname === '/api/chat/stream';
    if (isChatSend && !scene) {
      return Response.json({ error: '客户端场景不可用，暂时无法发送消息。请检查启动提示并重启客户端。' }, { status: 409 });
    }
    const expectedScene = request.headers.get('X-Portal-Scene-Id');
    if (isChatSend && expectedScene && expectedScene !== scene?.scene_id) scene = this.resolveScene?.(expectedScene);
    if (isChatSend && expectedScene && expectedScene !== scene?.scene_id)
      return Response.json({ error: '场景已切换，请在原场景中重试。' }, { status: 409 });
    const controller = new AbortController();
    this.requests.add(controller);
    const abort = () => controller.abort();
    request.signal.addEventListener('abort', abort, { once: true });
    if (request.signal.aborted) abort();
    const cleanup = () => { this.requests.delete(controller); request.signal.removeEventListener('abort', abort); };
    // Header timeout only. Long-running chat streams must remain open.
    const timeout = setTimeout(abort, 30_000);
    let notice: { key: string; sequence: number } | undefined;
    let turnEnded: (() => void) | undefined;
    try {
      let body: ArrayBuffer | string | undefined = ['POST', 'PATCH'].includes(request.method) ? await request.arrayBuffer() : undefined;
      if (body && ['/api/llm/config', '/api/llm/keys'].includes(local.pathname)) {
        let input;
        try { input = JSON.parse(new TextDecoder().decode(body)); }
        catch { clearTimeout(timeout); cleanup(); return Response.json({ error: '无效的模型请求。' }, { status: 400 }); }
        const valid = input && typeof input === 'object' && !Array.isArray(input) && body.byteLength <= 16384 &&
          (local.pathname === '/api/llm/keys'
            ? typeof input.route === 'string' && input.route.length > 0 && input.route.length <= 256 &&
              typeof input.api_key === 'string' && input.api_key.trim().length > 0
            : Object.entries(input).every(([key, value]) => ['model', 'provider', 'base_url', 'api', 'api_key', 'thinking', 'temperature', 'rollback', 'sbs_enabled'].includes(key) && ['string', 'number', 'boolean'].includes(typeof value)));
        if (!valid) { clearTimeout(timeout); cleanup(); return Response.json({ error: '无效的模型请求。' }, { status: 400 }); }
      }
      if (isChatSend) {
        let message;
        try {
          message = JSON.parse(new TextDecoder().decode(body as ArrayBuffer));
          if (!message || typeof message !== 'object' || Array.isArray(message)) throw new Error('Invalid chat body');
        } catch {
          clearTimeout(timeout); cleanup();
          return Response.json({ error: '无效的聊天请求。' }, { status: 400 });
        }
        // The main process owns send identity, regardless of the visible history
        // scope or any scene fields supplied by the renderer, splices or retries.
        // The short Portal cue is opt-in for desktop sends, and is generated
        // from main-process identity rather than renderer-supplied metadata.
        const said = clientMessage ? undefined : typeof message.message === 'string' ? taskSaid(message.message) : '';
        if (this.notifyScenePortal && scene && typeof message.message === 'string') {
          notice = { key: JSON.stringify([connection.endpoint, scene, this.portalRevision]), sequence: ++this.noticeSequence };
          message.message = stripScenePortalNotice(message.message);
          if (notice.key !== this.acceptedNotice?.key) message.message = withScenePortalNotice(message.message, scene);
        }
        const gate = this.turnGate?.();
        // Every message to the Being comes with where it stands: 我在哪. That holds for what the person says and for what
        // the client says itself, so a gate message still names the task it is about and a schedule message the task it hands over.
        // The send waits `workHereWait` for it and no longer: a slow task store costs the Being the block, not the person
        // the message. A failure costs the same and is reported.
        if (gate && scene && typeof message.message === 'string') {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const here = await Promise.race([
            Promise.resolve().then(() => gate.workHere(connection.endpoint)).catch(error => { this.reportGate(error); return undefined; }),
            new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), workHereWait); }),
          ]).finally(() => clearTimeout(timer));
          if (here) message.message = withWorkHere(message.message, here);
        }
        body = JSON.stringify({ ...message, ...scene });
        upstream.headers.set('content-type', 'application/json');
        if (gate && scene) {
          const { endpoint } = connection, sceneId = scene.scene_id;
          // Started here and awaited only when the turn ends, so the send does not wait for the task store.
          const turnStart = Promise.resolve().then(() => gate.turnStart(endpoint, sceneId, said));
          turnStart.catch(() => {});
          // The person speaking starts the counts of gate messages and schedule messages in this chat again.
          if (!clientMessage) this.gateChats.set(JSON.stringify([endpoint, sceneId]), { since: turnStart, sent: 0, scheduled: 0 });
          turnEnded = () => void this.judgeTurn(gate, endpoint, sceneId, turnStart).catch(this.reportGate);
        }
      }
      const response = await this.fetchUpstream(upstream.url, {
        method: request.method, headers: upstream.headers, redirect: 'error', credentials: 'omit', cache: 'no-store',
        body,
        signal: controller.signal,
      });
      // A failed request must not consume the notice. Ignore late responses
      // from older sends so they cannot replace the latest accepted context.
      if (response.ok && notice && notice.sequence > (this.acceptedNotice?.sequence || 0)) this.acceptedNotice = notice;
      clearTimeout(timeout);
      const headers = new Headers({ 'Cache-Control': 'no-store', 'Content-Type': response.headers.get('content-type') || 'application/json' });
      if (!response.body || response.status === 204 || response.status === 304) {
        cleanup(); return new Response(null, { status: response.status, headers });
      }
      const reader = response.body.getReader();
      // A turn is a 200 whose stream is read to its end. A 202 only queued the message into a turn already running,
      // and a stream that was cancelled or broke did not end one.
      const ended = response.status === 200 ? turnEnded : undefined;
      return new Response(new ReadableStream({
        async pull(stream) {
          try {
            const result = await reader.read();
            if (result.done) { cleanup(); stream.close(); ended?.(); } else stream.enqueue(result.value);
          } catch (error) { cleanup(); stream.error(error); }
        },
        async cancel() { controller.abort(); cleanup(); await reader.cancel().catch(() => {}); },
      }), { status: response.status, headers });
    } catch {
      clearTimeout(timeout); cleanup();
      return Response.json({ error: '无法连接 Being，请检查网络、地址或凭据。' }, { status: 502 });
    }
  }
}
