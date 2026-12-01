import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import WebSocket from 'ws';
import type { Connection } from '../chat/connection';
import type { HomeClient } from './client';
import { homeURL } from './protocol';
import { matchesHomeHeart, type HomeHeart, type HomeMe } from './service';

const PROTOCOL = 'kit-home-host-v1';
const WEB_TOOLS = new Set(['web_search', 'web_read']);
const validId = (value: unknown): value is string => typeof value === 'string' && /^[\w.-]{1,128}$/.test(value) && value !== '.' && value !== '..';
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

interface WebTool { name: string; description: string; inputSchema: Record<string, unknown> }
type NativeResult =
  | { result: 'catalog'; page: { tools: WebTool[]; nextCursor?: string } }
  | { result: 'tool_result'; value: unknown }
  | { result: 'rejected'; code: string };
interface HostIdentity {
  owner_id: string; profile_id: string; heart_id: string; heart_origin: string; heart_slug: string;
  target_id: string; generation: number;
}

class WebToolChannel {
  private readonly pending = new Map<string, (result?: NativeResult) => void>();
  private scope = '';
  private readonly socket: WebSocket;
  readonly ready: Promise<string>;

  constructor(identity: HostIdentity, incarnation: string, token: string, signal: AbortSignal, onClose: () => void) {
    const url = homeURL('/v1/me/kit-hosts/channel');
    url.protocol = 'wss:';
    const socket = this.socket = new WebSocket(url, {
      headers: { Authorization: `Bearer ${token}` }, maxPayload: 16 * 1024 * 1024 + 256 * 1024,
      handshakeTimeout: 10_000,
    });
    this.ready = new Promise<string>((resolve, reject) => {
      const abort = () => this.close();
      signal.addEventListener('abort', abort, { once: true });
      socket.once('open', () => socket.send(JSON.stringify({
        type: 'hello', hello: { protocol: PROTOCOL, ...identity, incarnation_id: incarnation },
      })));
      socket.on('error', abort);
      socket.once('close', () => {
        signal.removeEventListener('abort', abort);
        reject(new Error('Being Home 网页工具通道已断开。'));
        for (const finish of this.pending.values()) finish();
        this.pending.clear();
        onClose();
      });
      socket.on('message', bytes => {
        let message;
        try { message = JSON.parse(bytes.toString()); }
        catch { this.close(); return; }
        if (message?.type === 'welcome' && !this.scope) {
          const context = message.context;
          if (!validId(context?.channel_id) || !Object.entries(identity).every(([key, value]) => context[key] === value)) {
            this.close(); return;
          }
          this.scope = context.channel_id;
          signal.removeEventListener('abort', abort);
          resolve(this.scope);
        } else if (this.scope && message?.type === 'ping' && typeof message.nonce === 'string') {
          socket.send(JSON.stringify({ type: 'pong', nonce: message.nonce }));
        } else if (this.scope && message?.type === 'native_result') {
          this.pending.get(message.request_id)?.(message.result);
          this.pending.delete(message.request_id);
        } else if (this.scope && message?.type === 'command') {
          socket.send(JSON.stringify({ type: 'reply', sequence: message.sequence, request_id: message.request_id,
            outcome: { status: 'rejected', code: 'unsupported_home_command' } }));
        } else {
          this.close();
        }
      });
    });
  }

  close() { if (this.socket.readyState < WebSocket.CLOSING) this.socket.terminate(); }

  request(frame: Record<string, unknown>, signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.socket.readyState !== WebSocket.OPEN || !this.scope) throw new Error('Being Home 网页工具通道已断开。');
    if (this.pending.size >= 4) throw new Error('Being Home 网页工具正在处理其他请求。');
    const request_id = randomUUID();
    return new Promise<NativeResult>((resolve, reject) => {
      // Keep an aborted call's slot until Home replies, since it may still be running there.
      const abort = () => reject(new Error('Being Home 网页工具请求已取消。'));
      signal.addEventListener('abort', abort, { once: true });
      this.pending.set(request_id, result => {
        signal.removeEventListener('abort', abort);
        if (result) resolve(result);
        else reject(new Error('Being Home 网页工具通道已断开，结果未确认。'));
      });
      this.socket.send(JSON.stringify({ ...frame, request_id }), error => { if (error) this.close(); });
    });
  }
}

/** Main-process bridge for the two read-only Home aliases, using the current desktop login. */
export class HomeWebTools {
  private readonly incarnation = randomUUID();
  private device?: Promise<string>;
  private context?: {
    endpoint: string; session: number; abort: AbortController;
    opening?: Promise<{ channel: WebToolChannel; scope: string }>;
    ready?: { channel: WebToolChannel; scope: string };
  };

  constructor(private directory: string, private client: HomeClient, private connection: () => Connection | null) {}

  close() {
    const context = this.context;
    this.context = undefined;
    context?.abort.abort();
    context?.ready?.channel.close();
  }

  private async deviceId() {
    const file = path.join(this.directory, 'home-kit-device-id');
    try { return (await readFile(file, 'utf8')).trim(); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const id = randomUUID();
    await mkdir(this.directory, { recursive: true });
    await writeFile(file, id, { mode: 0o600 });
    return id;
  }

  private async connect(connection: Connection, context: NonNullable<HomeWebTools['context']>) {
    const signal = AbortSignal.any([context.abort.signal, AbortSignal.timeout(15_000)]);
    const [me, heart] = await Promise.all([
      this.client.request<HomeMe>('/v1/me', { signal }),
      this.client.request<HomeHeart>('/v1/me/heart', { signal }),
    ]);
    if (!me.being || !matchesHomeHeart(connection, heart))
      throw new Error('当前 Being 与 Home 账号绑定不匹配。');
    const operating_system = { darwin: 'macos', linux: 'linux', win32: 'windows' }[process.platform as string];
    const architecture = { x64: 'x86_64', arm64: 'aarch64', arm: 'armv7' }[process.arch as string];
    if (!operating_system || !architecture) throw new Error('当前平台不支持 Being Home 网页工具。');
    this.device ??= this.deviceId().catch(error => { this.device = undefined; throw error; });
    const registered = await this.client.request<{ target_id: string; generation: number }>('/v1/me/kit-hosts/registrations', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
      body: JSON.stringify({
        request_id: randomUUID(), device_id: await this.device, incarnation_id: this.incarnation,
        capabilities: { runtime: 'local', executor: 'desktop_plugin_host', operating_system, architecture,
          preserve_tool_errors: true, features: ['home.authority-channel.v1'], trusts: ['user_computer'],
          account_channels: [], transports: [], protocol_versions: [], result_types: ['text'], external: {} },
      }),
    });
    const token = await this.client.accessToken();
    signal.throwIfAborted();
    if (context.session !== this.client.sessionVersion || !validId(registered.target_id) ||
        !Number.isSafeInteger(registered.generation) || registered.generation <= 0) throw new Error('Being Home 网页工具登记已失效。');
    const origin = new URL(connection.endpoint).origin;
    const heart_id = 'heart_' + createHash('sha256').update(JSON.stringify({
      being_id: connection.being, domain: 'home-kit-heart-v1', origin,
    })).digest('hex');
    const channel = new WebToolChannel({
      owner_id: me.user.id, profile_id: me.being.id, heart_id, heart_origin: origin, heart_slug: connection.being,
      target_id: registered.target_id, generation: registered.generation,
    }, this.incarnation, token, signal, () => {
      if (context.ready?.channel === channel) context.ready = undefined;
    });
    const scope = await channel.ready;
    if (context.abort.signal.aborted) { channel.close(); context.abort.signal.throwIfAborted(); }
    return context.ready = { channel, scope };
  }

  async execute(args: string, signal: AbortSignal) {
    const command: unknown = JSON.parse(args);
    if (!object(command) || !validId(command.sessionId) || (command.type !== 'catalog' &&
        (command.type !== 'call' || typeof command.name !== 'string' || !WEB_TOOLS.has(command.name) || !object(command.arguments))))
      throw new Error('无效的 Being Home 网页工具请求。');
    const connection = this.connection();
    const session = this.client.sessionVersion;
    if (this.context?.endpoint !== connection?.endpoint || this.context?.session !== session || !this.client.authenticated) this.close();
    if (command.type === 'catalog') {
      if (!connection || !this.client.authenticated || this.client.authenticating) return JSON.stringify({ scope: '', tools: [] });
      const context = this.context ??= { endpoint: connection.endpoint, session, abort: new AbortController() };
      const { channel, scope } = context.ready ?? await (context.opening ??= this.connect(connection, context)
        .finally(() => { context.opening = undefined; }));
      const tools = new Map<string, WebTool>();
      let cursor: string | undefined;
      do {
        const result = await channel.request({ type: 'catalog', session_id: command.sessionId, cursor }, signal);
        if (result.result === 'rejected') throw new Error(result.code);
        if (result.result !== 'catalog' || !Array.isArray(result.page?.tools)) throw new Error('Being Home 网页工具目录无效。');
        for (const tool of result.page.tools) {
          if (WEB_TOOLS.has(tool?.name) && typeof tool.description === 'string' && object(tool.inputSchema)) tools.set(tool.name, tool);
        }
        cursor = result.page.nextCursor;
      } while (cursor && tools.size < WEB_TOOLS.size);
      return JSON.stringify({ scope, tools: [...tools.values()] });
    }
    const ready = this.context?.ready;
    if (!ready || command.scope !== ready.scope) throw new Error('Being Home 网页工具会话已失效，请启动新任务。');
    const result = await ready.channel.request({
      type: 'call', session_id: command.sessionId, rpc_id: randomUUID(),
      call: { entry: 'alias', call: { name: command.name, arguments: command.arguments } },
    }, signal);
    if (result.result === 'rejected') throw new Error(result.code);
    if (result.result !== 'tool_result') throw new Error('Being Home 网页工具响应无效。');
    return JSON.stringify(result.value);
  }
}
