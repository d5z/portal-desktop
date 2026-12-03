import { randomUUID } from 'node:crypto';
import type { WorkChatSource } from '../../shared/work';
import { ATTACHMENT_TRANSFER_TIMEOUT_MS } from '../../shared/attachment-limits';
import {attachmentError} from '../../shared/attachment-error';
import { attachmentRoute, handleAttachment } from './attachments';
import { handleImageGeneration, imageGenerationRoute } from './image-generations';
import type { Connection } from './connection';
import { submittedWorkSplits, type SubmittedWorkSplit } from '../../shared/work-split';
import type { ChatScene } from '../../shared/types';
import { stripScenePortalNotice, withScenePortalNotice } from '../../shared/scene-portal-context';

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
  onWorkSplit?: (endpoint: string, sceneId: string, split: SubmittedWorkSplit) => Promise<string>;
  onAttachmentUploaded?: (token:string, endpoint:string, id:string, checksum:string) => Promise<void>;
  private requests = new Set<AbortController>();
  private workTurns = new Map<string, { endpoint: string; being: string; sceneId: string; at: number; message: string; visible?: string; sendId?: string; legacy: boolean; source?: WorkChatSource }>();
  ordinaryWorkTurn(endpoint: string, sceneId: string) {
    const found = [...this.workTurns.values()].reverse().find(turn => turn.endpoint === endpoint && turn.sceneId === sceneId);
    return !!found && found.being === this.getConnection()?.being && !found.legacy;
  }
  async workChatIntent(endpoint: string, sceneId: string, reference: string, signal?: AbortSignal) {
    const source = await this.workChatSource(endpoint, sceneId, reference, signal);
    const turn = this.workTurns.get(reference);
    if (source && turn) return { source, message: turn.message, visible: turn.visible };
  }
  private noticeSequence = 0;
  async workChatSource(endpoint: string, sceneId: string, reference: string, signal?: AbortSignal): Promise<WorkChatSource | undefined> {
    const turn = this.workTurns.get(reference);
    const connection = this.getConnection();
    if (!turn || turn.endpoint !== endpoint || turn.sceneId !== sceneId || connection?.endpoint !== endpoint || turn.being !== connection.being ||
        Date.now() - turn.at > 3_600_000) return;
    if (turn.source) return turn.source;
    const history = upstreamRequest(new Request('beings://chat/api/history?limit=100'), connection);
    try {
      const response = await this.fetchUpstream(history.url, {
        headers: history.headers, redirect: 'error', credentials: 'omit', cache: 'no-store',
        signal: AbortSignal.any([AbortSignal.timeout(2500), ...(signal ? [signal] : [])]),
      });
      if (!response.ok) return;
      const data = await response.json() as { messages?: { role?: string; scene_id?: string; seq: number; content?: string }[] };
      const matches = Array.isArray(data.messages) ? data.messages.filter(row => row?.role === 'user' &&
        row.scene_id === sceneId && Number.isSafeInteger(row.seq) && row.seq > 0 &&
        typeof row.content === 'string' && row.content.includes('Plan 来源标识 ' + reference)) : [];
      if (matches.length) return turn.source = { sceneId, seq: Math.min(...matches.map(row => row.seq)) };
    } catch { /* An unavailable history cannot establish the origin of a write. */ }
  }
  private portalRevision = 0;
  private acceptedNotice?: { key: string; sequence: number };
  constructor(private getConnection: () => Connection | null, private fetchUpstream: typeof fetch, private scene?: ChatScene | (() => ChatScene | undefined), private resolveScene?: (id: string) => ChatScene | undefined, private notifyScenePortal = false) {}
  abortAll() { for (const controller of this.requests) controller.abort(); this.requests.clear(); }
  portalStateChanged() { this.portalRevision++; }
  async handle(request: Request): Promise<Response> {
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
        // Capture the user-authored span before adding trusted Desktop context.
        const range = /^(\d+)-(\d+)$/.exec(request.headers.get('X-Portal-Work-Text') || '');
        const original = range && typeof message.message === 'string' && Number(range[2]) <= message.message.length
          ? message.message.slice(Number(range[1]), Number(range[2])) : '';
        // The main process owns send identity, regardless of the visible history
        // scope or any scene fields supplied by the renderer, splices or retries.
        // The short Portal cue is opt-in for desktop sends, and is generated
        // from main-process identity rather than renderer-supplied metadata.
        if (scene && this.onWorkSplit && typeof message.message === 'string') {
          const splits = submittedWorkSplits(message.message);
          if (splits.length) {
            const refs = [];
            for (const split of splits) {
              const ref = await this.onWorkSplit(connection.endpoint, scene.scene_id, split);
              refs.push(`${split.title} → ${ref}`);
            }
            const hint = `本轮确认的拆分记录（按方案顺序）：${refs.join('；')}。单项任务确认按交付要求创建或更新一项任务；目标确认按预期和验收条件创建或更新目标，并落实已选任务及依赖。显式自定义的任务步骤沿用确认的编排。对本方案执行 @work create、create-goal、update、update-goal 时在 JSON 加入对应的 splitRef，复用已有任务时用 update 关联原记录。`;
            message.message = message.message.replace('\n[/客户端斜杠功能上下文]', () => '\n' + hint + ' 任务的 quote 字段逐字引用确认方案正文中对应本任务的交付要求，最多 2000 字；你的补充写入 description 或 specification。\n[/客户端斜杠功能上下文]');
          }
        }
        if (scene && typeof message.message === 'string' && message.message.includes('\n[/客户端斜杠功能上下文]')) {
          const visible = /^@work (?:(?:goal|project) )?([a-zA-Z0-9_-]{1,180})$/.exec(request.headers.get('X-Portal-Work-Visible') || '')?.[1];
          const legacy = /(?:^|\s)\/(?:work|subagent)(?=\s|$)|beings:\/\/work\/[a-zA-Z0-9_-]+#(?:run=|accept=|continue\b|stage=|assign=|share=)/.test(original);
          const sendId = /^[0-9a-f-]{36}$/.exec(request.headers.get('X-Portal-Work-Send') || '')?.[0];
          const prior = sendId && [...this.workTurns.entries()].find(([, turn]) => turn.sendId === sendId
            && turn.endpoint === connection.endpoint && turn.being === connection.being && turn.sceneId === scene!.scene_id);
          if (prior && (prior[1].message !== original || prior[1].visible !== visible)) {
            clearTimeout(timeout); cleanup();
            return Response.json({ error: '原消息发送范围已变化，请重新提交。' }, { status: 409 });
          }
          const reference = prior ? prior[0] : randomUUID();
          if (!prior) this.workTurns.set(reference, { endpoint: connection.endpoint, being: connection.being, sceneId: scene.scene_id,
            at: Date.now(), message: original, visible, sendId, legacy });
          if (this.workTurns.size > 200) this.workTurns.delete(this.workTurns.keys().next().value!);
          message.message = message.message.replace('\n[/客户端斜杠功能上下文]', () =>
            `\nPlan 来源标识 ${reference}。仅在本条消息明确要求写入 Plan 时，把这个标识作为 sourceRef 传给 @work；不展示在回复。\n[/客户端斜杠功能上下文]`);
        }
        if (this.notifyScenePortal && scene && typeof message.message === 'string') {
          notice = { key: JSON.stringify([connection.endpoint, scene, this.portalRevision]), sequence: ++this.noticeSequence };
          message.message = stripScenePortalNotice(message.message);
          if (notice.key !== this.acceptedNotice?.key) message.message = withScenePortalNotice(message.message, scene);
        }
        delete message.portal_work_user_text;
        delete message.portal_work_visible;
        delete message.portal_work_send_id;
        body = JSON.stringify({ ...message, ...scene });
        upstream.headers.set('content-type', 'application/json');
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
      return new Response(new ReadableStream({
        async pull(stream) {
          try {
            const result = await reader.read();
            if (result.done) { cleanup(); stream.close(); } else stream.enqueue(result.value);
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
