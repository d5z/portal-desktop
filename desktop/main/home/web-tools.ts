import { t } from '../locales/home';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import WebSocket from 'ws';
import { HOME_DEV, matchesHomeHeart, type HomeHeart } from '../../shared/home/api';
import type { Connection } from '../chat/connection';
import { HomeSessionExpired, type HomeClient } from './client';
import { HomeError, homeURL } from './protocol';
import type { HomeMe } from './service';
import { WebReadHistory } from './web-read-history';

const PROTOCOL = 'kit-home-host-v1';
const WEB_TOOLS = new Set(['web_search', 'web_read']);
const WEB_READ_PAGE = 'web_read_page';
const CATALOG_TTL_MS = 30_000;
const LOGIN_REQUIRED = { scope: '', tools: [], loginRequired: true };
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[\w.-]{1,128}$/.test(value) && value !== '.' && value !== '..';
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

interface WebTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}
const readPageTool: WebTool = {
  name: WEB_READ_PAGE,
  description:
    'Read another page from a prior web_read result using its next_cursor. Omit cursor to reopen the latest webpage read in this conversation. This uses the local cached result.',
  inputSchema: {
    type: 'object',
    properties: { cursor: { type: 'string' } },
    additionalProperties: false,
  },
};
type WebCommand =
  | { type: 'catalog'; sessionId: string }
  | {
      type: 'call';
      sessionId: string;
      researchId?: string;
      name: string;
      scope: string;
      arguments: Record<string, unknown>;
    };
type Catalog = { scope: string; tools: WebTool[]; sessionId: string; expiresAt: number };
type NativeResult =
  | { result: 'catalog'; page: { tools: WebTool[]; nextCursor?: string } }
  | { result: 'tool_result'; value: unknown }
  | { result: 'rejected'; code: string };
interface HostIdentity {
  owner_id: string;
  profile_id: string;
  heart_id: string;
  heart_origin: string;
  heart_slug: string;
  target_id: string;
  generation: number;
}
type OAuthContext = {
  mode: 'oauth';
  opening?: Promise<{ channel: WebToolChannel; scope: string }>;
  ready?: { channel: WebToolChannel; scope: string };
};
type LoomCredential = { token: string; expiresAt: number };
type LoomContext = {
  mode: 'loom';
  scope: string;
  credential?: LoomCredential;
  exchange?: Promise<LoomCredential>;
};
type ConnectionContext = {
  connection: Connection;
  session: number;
  abort: AbortController;
  history: WebReadHistory;
  catalog?: Catalog;
  discovery?: Promise<Catalog>;
};
type WebContext = ConnectionContext & (OAuthContext | LoomContext);

function supportedWebTool(tool: unknown): tool is WebTool {
  return (
    object(tool) &&
    typeof tool.name === 'string' &&
    WEB_TOOLS.has(tool.name) &&
    typeof tool.description === 'string' &&
    object(tool.inputSchema)
  );
}

class WebToolChannel {
  private readonly pending = new Map<string, (result?: NativeResult) => void>();
  private scope = '';
  private readonly socket: WebSocket;
  readonly ready: Promise<string>;

  constructor(
    identity: HostIdentity,
    incarnation: string,
    token: string,
    signal: AbortSignal,
    onClose: () => void,
  ) {
    const url = homeURL('/v1/me/kit-hosts/channel');
    url.protocol = 'wss:';
    const socket = (this.socket = new WebSocket(url, {
      headers: { Authorization: `Bearer ${token}` },
      maxPayload: 16 * 1024 * 1024 + 256 * 1024,
      handshakeTimeout: 10_000,
    }));
    this.ready = new Promise<string>((resolve, reject) => {
      const abort = () => this.close();
      signal.addEventListener('abort', abort, { once: true });
      socket.once('open', () =>
        socket.send(
          JSON.stringify({
            type: 'hello',
            hello: { protocol: PROTOCOL, ...identity, incarnation_id: incarnation },
          }),
        ),
      );
      socket.on('error', abort);
      socket.once('close', () => {
        signal.removeEventListener('abort', abort);
        reject(new Error(t('webDisconnected')));
        for (const finish of this.pending.values()) finish();
        this.pending.clear();
        onClose();
      });
      socket.on('message', (bytes) => {
        let message;
        try {
          message = JSON.parse(bytes.toString());
        } catch {
          this.close();
          return;
        }
        if (message?.type === 'welcome' && !this.scope) {
          const context = message.context;
          if (
            !validId(context?.channel_id) ||
            !Object.entries(identity).every(([key, value]) => context[key] === value)
          ) {
            this.close();
            return;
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
          socket.send(
            JSON.stringify({
              type: 'reply',
              sequence: message.sequence,
              request_id: message.request_id,
              outcome: { status: 'rejected', code: 'unsupported_home_command' },
            }),
          );
        } else {
          this.close();
        }
      });
    });
  }

  close() {
    if (this.socket.readyState < WebSocket.CLOSING) this.socket.terminate();
  }

  request(frame: Record<string, unknown>, signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.socket.readyState !== WebSocket.OPEN || !this.scope)
      throw new Error(t('webDisconnected'));
    if (this.pending.size >= 4) throw new Error(t('webBusy'));
    const request_id = randomUUID();
    return new Promise<NativeResult>((resolve, reject) => {
      // Keep an aborted call's slot until Home replies, since it may still be running there.
      const abort = () => reject(new Error(t('webCanceled')));
      signal.addEventListener('abort', abort, { once: true });
      this.pending.set(request_id, (result) => {
        signal.removeEventListener('abort', abort);
        if (result) resolve(result);
        else reject(new Error(t('webInterrupted')));
      });
      this.socket.send(JSON.stringify({ ...frame, request_id }), (error) => {
        if (error) this.close();
      });
    });
  }
}

/** Main-process bridge for Home's public web search and reader. */
export class HomeWebTools {
  private readonly incarnation = randomUUID();
  private device?: Promise<string>;
  private context?: WebContext;

  constructor(
    private directory: string,
    private client: HomeClient,
    private connection: () => Connection | null,
  ) {}

  close() {
    const context = this.context;
    this.context = undefined;
    context?.abort.abort();
    if (context?.mode === 'oauth') context.ready?.channel.close();
  }

  private get deviceFile() {
    return path.join(this.directory, 'home-kit-device-id');
  }

  private async saveDeviceId(id: string) {
    const temporary = `${this.deviceFile}.${id}.tmp`;
    await mkdir(this.directory, { recursive: true });
    await writeFile(temporary, id, { mode: 0o600 });
    await rename(temporary, this.deviceFile);
    return id;
  }

  private async deviceId() {
    try {
      return (await readFile(this.deviceFile, 'utf8')).trim();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return this.saveDeviceId(randomUUID());
  }

  private async connect(context: ConnectionContext & OAuthContext) {
    const { connection } = context;
    const signal = AbortSignal.any([context.abort.signal, AbortSignal.timeout(15_000)]);
    const [me, heart] = await Promise.all([
      this.client.request<HomeMe>('/v1/me', { signal }),
      this.client.request<HomeHeart>('/v1/me/heart', { signal }),
    ]);
    if (!me.being || !matchesHomeHeart(connection, heart)) throw new Error(t('bindingMismatch'));
    const operating_system = { darwin: 'macos', linux: 'linux', win32: 'windows' }[
      process.platform as string
    ];
    const architecture = { x64: 'x86_64', arm64: 'aarch64', arm: 'armv7' }[process.arch as string];
    if (!operating_system || !architecture) throw new Error(t('webUnsupported'));
    this.device ??= this.deviceId().catch((error) => {
      this.device = undefined;
      throw error;
    });
    const register = (device_id: string) =>
      this.client.request<{ target_id: string; generation: number }>(
        '/v1/me/kit-hosts/registrations',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal,
          body: JSON.stringify({
            request_id: randomUUID(),
            device_id,
            incarnation_id: this.incarnation,
            capabilities: {
              runtime: 'local',
              executor: 'desktop_plugin_host',
              operating_system,
              architecture,
              preserve_tool_errors: true,
              features: ['home.authority-channel.v1'],
              trusts: ['user_computer'],
              account_channels: [],
              transports: [],
              protocol_versions: [],
              result_types: ['text'],
              external: {},
            },
          }),
        },
      );
    let registered;
    try {
      registered = await register(await this.device);
    } catch (error) {
      // The old device was explicitly rejected because its installation plan changed.
      if (
        !(error instanceof HomeError) ||
        error.status !== 409 ||
        error.code !== 'kit_installation_plan_changed'
      )
        throw error;
      const replacement = randomUUID();
      registered = await register(replacement);
      signal.throwIfAborted();
      this.device = Promise.resolve(await this.saveDeviceId(replacement));
    }
    const token = await this.client.accessToken();
    signal.throwIfAborted();
    if (
      context.session !== this.client.sessionVersion ||
      !validId(registered.target_id) ||
      !Number.isSafeInteger(registered.generation) ||
      registered.generation <= 0
    )
      throw new Error(t('registrationExpired'));
    const origin = new URL(connection.endpoint).origin;
    const heart_id =
      'heart_' +
      createHash('sha256')
        .update(
          JSON.stringify({
            being_id: connection.being,
            domain: 'home-kit-heart-v1',
            origin,
          }),
        )
        .digest('hex');
    const channel = new WebToolChannel(
      {
        owner_id: me.user.id,
        profile_id: me.being.id,
        heart_id,
        heart_origin: origin,
        heart_slug: connection.being,
        target_id: registered.target_id,
        generation: registered.generation,
      },
      this.incarnation,
      token,
      signal,
      () => {
        if (context.ready?.channel === channel) {
          context.ready = undefined;
          context.catalog = undefined;
        }
      },
    );
    const scope = await channel.ready;
    if (context.abort.signal.aborted) {
      channel.close();
      context.abort.signal.throwIfAborted();
    }
    return (context.ready = { channel, scope });
  }

  private async exchange(context: ConnectionContext & LoomContext) {
    const { connection, abort } = context;
    const issuedAt = Date.now();
    const route = '/v1/subagent/web-tools/exchange';
    const result = await this.client
      .raw<{ token: string; expires_in: number }>(route, {
        method: 'POST',
        signal: abort.signal,
        headers: {
          Authorization: `Bearer ${connection.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          heart_origin: new URL(connection.endpoint).origin,
          being_id: connection.being,
        }),
      })
      .catch((error) => {
        if (error instanceof HomeError) {
          const message =
            error.status === 401 || error.status === 403 ? t('loomDenied') : error.message;
          throw new Error(
            `${route} · HTTP ${error.status}${error.code ? ` · ${error.code}` : ''} · ${message}`,
            { cause: error },
          );
        }
        throw error;
      });
    abort.signal.throwIfAborted();
    if (
      typeof result?.token !== 'string' ||
      !result.token ||
      !Number.isSafeInteger(result.expires_in) ||
      result.expires_in <= 0
    )
      throw new Error(t('invalidWebCredentials'));
    return (context.credential = {
      token: result.token,
      expiresAt: issuedAt + result.expires_in * 1000,
    });
  }

  async execute(args: string, signal: AbortSignal): Promise<string> {
    const input: unknown = JSON.parse(args);
    if (!object(input) || !validId(input.sessionId)) throw new Error(t('invalidWebRequest'));
    let command: WebCommand;
    if (input.type === 'catalog') command = { type: input.type, sessionId: input.sessionId };
    else {
      if (
        input.type !== 'call' ||
        typeof input.name !== 'string' ||
        (!WEB_TOOLS.has(input.name) && input.name !== WEB_READ_PAGE) ||
        !validId(input.scope) ||
        !object(input.arguments)
      )
        throw new Error(t('invalidWebRequest'));
      if (input.researchId !== undefined && !validId(input.researchId))
        throw new Error(t('invalidWebSession'));
      command = {
        type: input.type,
        sessionId: input.sessionId,
        researchId: input.researchId,
        name: input.name,
        scope: input.scope,
        arguments: input.arguments,
      };
    }
    const connection = this.connection();
    const session = this.client.sessionVersion;
    const mode =
      this.client.authenticated && !this.client.authenticating
        ? 'oauth'
        : HOME_DEV
          ? 'loom'
          : undefined;
    if (
      this.context?.connection.endpoint !== connection?.endpoint ||
      this.context?.connection.being !== connection?.being ||
      this.context?.connection.token !== connection?.token ||
      this.context?.session !== session ||
      this.context?.mode !== mode
    )
      this.close();
    const catalog = command.type === 'catalog';
    if (catalog) {
      if (!connection) return JSON.stringify({ scope: '', tools: [] });
      if (!mode)
        return JSON.stringify(
          this.client.authenticated ? { scope: '', tools: [] } : LOGIN_REQUIRED,
        );
      this.context ??= {
        connection,
        session,
        abort: new AbortController(),
        history: new WebReadHistory(),
        ...(mode === 'loom' ? { mode, scope: randomUUID() } : { mode }),
      };
    } else if (connection && !mode && !this.client.authenticated) {
      throw new Error(t('webSignIn'));
    }
    try {
      return await this.executeCurrent(command, signal);
    } catch (error) {
      // Only discovery may switch transports after OAuth confirms the login expired.
      if (
        HOME_DEV &&
        catalog &&
        error instanceof HomeSessionExpired &&
        !this.client.authenticated &&
        this.connection() === connection
      ) {
        signal.throwIfAborted();
        return this.execute(args, signal);
      }
      const failure =
        error instanceof Error && error.cause instanceof HomeError ? error.cause : error;
      if (
        error instanceof Error &&
        !this.client.authenticated &&
        this.connection() === connection &&
        (error instanceof HomeSessionExpired ||
          (mode === 'loom' &&
            failure instanceof HomeError &&
            (failure.status === 401 || failure.status === 403)))
      ) {
        if (catalog) return JSON.stringify({ ...LOGIN_REQUIRED, diagnostic: error.message });
        throw new Error(t('webSignIn'), { cause: error });
      }
      if (error instanceof HomeError && error.code)
        throw new Error(
          t('webError', { message: error.message, status: error.status, code: error.code }),
        );
      throw error;
    }
  }

  private async loomRequest<T>(
    context: ConnectionContext & LoomContext,
    resource: 'catalog' | 'call',
    signal: AbortSignal,
    body?: object,
  ) {
    signal.throwIfAborted();
    const credential =
      context.credential && Date.now() < context.credential.expiresAt
        ? context.credential
        : await (context.exchange ??= this.exchange(context).finally(() => {
            context.exchange = undefined;
          }));
    signal.throwIfAborted();
    const headers = { Authorization: `Bearer ${credential.token}` };
    try {
      return await this.client.raw<T>(
        `/v1/subagent/web-tools/${resource}`,
        body
          ? {
              method: 'POST',
              signal,
              headers: { ...headers, 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            }
          : { headers, signal },
      );
    } catch (error) {
      if (error instanceof HomeError && (error.status === 401 || error.status === 403)) {
        context.catalog = undefined;
        if (context.credential === credential) context.credential = undefined;
      }
      throw error;
    }
  }

  private async discover(
    context: WebContext,
    sessionId: string,
    signal: AbortSignal,
  ): Promise<Catalog> {
    if (context.mode === 'loom') {
      const tools = await this.loomRequest<unknown>(context, 'catalog', signal);
      if (!Array.isArray(tools)) throw new Error(t('invalidWebCatalog'));
      return {
        scope: context.scope,
        tools: tools.filter(supportedWebTool),
        sessionId,
        expiresAt: Date.now() + CATALOG_TTL_MS,
      };
    }
    const { channel, scope } =
      context.ready ??
      (await (context.opening ??= this.connect(context).finally(() => {
        context.opening = undefined;
      })));
    const tools = new Map<string, WebTool>();
    let cursor: string | undefined;
    do {
      const result = await channel.request(
        { type: 'catalog', session_id: sessionId, cursor },
        signal,
      );
      if (result.result === 'rejected') throw new Error(result.code);
      if (result.result !== 'catalog' || !Array.isArray(result.page?.tools))
        throw new Error(t('invalidWebCatalog'));
      for (const tool of result.page.tools) if (supportedWebTool(tool)) tools.set(tool.name, tool);
      cursor = result.page.nextCursor;
    } while (cursor && tools.size < WEB_TOOLS.size);
    return { scope, tools: [...tools.values()], sessionId, expiresAt: Date.now() + CATALOG_TTL_MS };
  }

  private async executeCurrent(command: WebCommand, signal: AbortSignal) {
    const context = this.context;
    if (!context) throw new Error(t('webSessionExpired'));
    if (command.type === 'catalog') {
      // Concurrent tasks share discovery for the current Home connection.
      let catalog = context.catalog;
      if (!catalog || Date.now() >= catalog.expiresAt) {
        if (!context.discovery) {
          const warmSignal = AbortSignal.any([context.abort.signal, AbortSignal.timeout(15_000)]);
          context.discovery = this.discover(context, command.sessionId, warmSignal)
            .then((result) => {
              warmSignal.throwIfAborted();
              return (context.catalog = result);
            })
            .catch((error) => {
              context.catalog = undefined;
              throw error;
            })
            .finally(() => {
              context.discovery = undefined;
            });
        }
        catalog = await context.discovery;
      }
      signal.throwIfAborted();
      const tools = catalog.tools.some((tool) => tool.name === 'web_read')
        ? [...catalog.tools, readPageTool]
        : catalog.tools;
      return JSON.stringify({ scope: catalog.scope, tools });
    }
    const scope = context.mode === 'loom' ? context.scope : context.ready?.scope;
    if (command.scope !== scope) throw new Error(t('webSessionExpired'));
    const owner = command.researchId ?? command.sessionId;
    if (command.name === WEB_READ_PAGE) {
      const cursor = command.arguments.cursor;
      if (
        cursor !== undefined &&
        (typeof cursor !== 'string' || !/^[0-9a-f-]{36}\.\d+$/.test(cursor))
      )
        throw new Error(t('invalidPosition'));
      return JSON.stringify(context.history.page(owner, cursor));
    }

    const requestSignal = AbortSignal.any([signal, context.abort.signal]);
    let value: unknown;
    if (context.mode === 'loom') {
      value = await this.loomRequest(context, 'call', requestSignal, {
        request_id: randomUUID(),
        name: command.name,
        arguments: command.arguments,
      });
    } else {
      const channel = context.ready!.channel;
      // The displayed schemas are cached, while Home discovers permission for
      // this exact task before its first call on the OAuth channel.
      let catalog = context.catalog;
      if (catalog?.sessionId !== command.sessionId || Date.now() >= catalog.expiresAt) {
        catalog = await this.discover(context, command.sessionId, requestSignal).catch((error) => {
          context.catalog = undefined;
          throw error;
        });
        context.catalog = catalog;
      }
      if (!catalog.tools.some((tool) => tool.name === command.name))
        throw new Error(t('toolUnavailable'));
      const result = await channel.request(
        {
          type: 'call',
          session_id: command.sessionId,
          rpc_id: randomUUID(),
          call: { entry: 'alias', call: { name: command.name, arguments: command.arguments } },
        },
        requestSignal,
      );
      if (result.result === 'rejected') throw new Error(result.code);
      if (result.result !== 'tool_result') throw new Error(t('invalidWebResponse'));
      value = result.value;
    }
    return JSON.stringify(
      command.name === 'web_read' ? context.history.record(owner, value) : value,
    );
  }
}
