import { isDeepStrictEqual } from 'node:util';
import { entry } from '../../shared/home/feishu-cli-catalog';
import { randomUUID } from 'node:crypto';
import {
  personalPath,
  localPersonalPath,
  validPersonalChange,
  type PersonalView,
  type PersonalChange,
} from '../../shared/home/feishu-cli';
import { HOME_BASE_URL } from '../../shared/home/api';
import { feishuBotPath, validFeishuRequest } from '../../shared/home/feishu';
import { connectorResourceMethods } from '../../shared/home/connectors';
import { HomeSessionExpired, type HomeClient } from './client';
import type { HomeService } from './service';
import { HomeError } from './protocol';

export class HomeConnectorResources {
  // Cache the operation from a successful Home claim. Renderer input is
  // compared in full, consumed once and scoped to the active sign-in.
  private readonly approved = new Map<
    string,
    { nonce: string; binding: string; connection: string; op: unknown; deadline: number }
  >();
  private activeQR = new Map<string, number>();
  private loggingOut = false;
  private feishuDesktop?: { version: number; nonce: string };

  // Never accept the nonce from the renderer or expose it in the response.
  private desktopProof() {
    const version = this.client.sessionVersion;
    if (this.feishuDesktop?.version !== version)
      this.feishuDesktop = { version, nonce: randomUUID() };
    return this.feishuDesktop.nonce;
  }
  constructor(
    private client: HomeClient,
    private home: HomeService,
    private endpoint: () => string,
  ) {}
  context() {
    return {
      session: this.client.sessionVersion,
      endpoint: this.endpoint(),
      account: this.client.accountId,
      canWriteFiles: this.client.scopes.includes('files:write'),
    };
  }
  async cancelBeforeLogout() {
    this.approved.clear();
    if (!this.activeQR.size) return;
    this.loggingOut = true;
    const session = this.client.sessionVersion;
    const paths = [...this.activeQR].flatMap(([path, owner]) => (owner === session ? [path] : []));
    this.activeQR.clear();
    try {
      await Promise.allSettled(
        paths.map((path) =>
          this.client.request(
            path,
            { method: 'DELETE', signal: AbortSignal.timeout(2500) },
            undefined,
            2500,
          ),
        ),
      );
    } finally {
      this.loggingOut = false;
    }
  }
  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const methods = connectorResourceMethods(url.pathname);
    if (!methods?.includes(request.method) || url.search)
      return new Response(null, { status: 405 });
    const session = request.headers.get('X-Home-Session');
    const endpoint = request.headers.get('X-Home-Endpoint');
    const current = () => {
      if (
        this.loggingOut ||
        this.client.authenticating ||
        !this.client.authenticated ||
        session !== String(this.client.sessionVersion) ||
        endpoint !== this.endpoint()
      )
        throw new HomeError(409, 'home_session_changed');
    };
    current();
    if (
      url.pathname.startsWith('/v1/me/connector-imports/') &&
      request.method !== 'GET' &&
      !this.client.scopes.includes('files:write')
    )
      return Response.json({ error: 'insufficient_scope' }, { status: 403 });
    const file =
      url.pathname.startsWith('/v1/me/connector-imports/') ||
      url.pathname === '/v1/me/files/download-reference';
    try {
      const check = file ? await this.home.fileAccess() : current;
      current();
      const body = await request.text();
      const local = url.pathname === localPersonalPath;
      const personal = local || url.pathname === personalPath;
      let change: PersonalChange | undefined;
      if (personal && request.method === 'PUT' && !body)
        return Response.json({ error: 'invalid_request' }, { status: 400 });
      if (body || (url.pathname === feishuBotPath && request.method === 'PUT')) {
        let value: any;
        try {
          value = JSON.parse(body);
        } catch {
          return Response.json({ error: 'invalid_request' }, { status: 400 });
        }
        if (
          !value ||
          typeof value !== 'object' ||
          Array.isArray(value) ||
          (url.pathname === feishuBotPath && !validFeishuRequest(value))
        )
          return Response.json({ error: 'invalid_request' }, { status: 400 });
        if (personal) {
          if (request.method !== 'PUT' || !validPersonalChange(value, local))
            return Response.json({ error: 'invalid_request' }, { status: 400 });
          change = value;
        }
        if (
          url.pathname.endsWith('/weixin-qr/verify') &&
          (typeof value.code !== 'string' || !value.code.trim() || value.code.length > 128)
        )
          return Response.json({ error: 'invalid_pairing_code' }, { status: 400 });
      }
      if (local) {
        current();
        if (change && !this.client.scopes.includes('being:write'))
          return Response.json({ error: 'insufficient_scope' }, { status: 403 });
        // The only remote request here reads the signed-in binding, never the local payload.
        const status = () =>
          this.client.request<PersonalView>(personalPath, {
            method: 'GET',
            signal: request.signal,
          });
        const origin = change && 'run' in change.action ? change.action.run : undefined;
        const checkBot = (status: PersonalView, saving = false) => {
          if (
            (origin?.channel_id &&
              (origin.channel_id !== status.bot_channel_id || !origin.deadline)) ||
            (!saving && origin?.deadline !== undefined && Date.now() >= origin.deadline * 1000)
          )
            throw new HomeError(409, 'home_session_changed');
        };
        const ensureActive = () => {
          current();
          if (change && !this.client.scopes.includes('being:write'))
            throw new HomeError(403, 'insufficient_scope');
        };
        const view = await status();
        checkBot(view);
        ensureActive();
        let turnClaimed = false;
        if (origin?.arguments.tool === 'cli' && entry(origin.arguments.command)?.write) {
          const proof = this.approved.get(origin.operation_id);
          this.approved.delete(origin.operation_id);
          if (
            !proof ||
            proof.nonce !== this.desktopProof() ||
            proof.binding !== view.binding ||
            proof.connection !== origin.connection_id ||
            !isDeepStrictEqual(proof.op, origin.arguments) ||
            origin.deadline !== proof.deadline ||
            origin.channel_id ||
            Date.now() >= proof.deadline * 1000
          )
            return Response.json({ error: 'feishu_turn_required' }, { status: 403 });
          turnClaimed = true;
        }
        const { localPersonal } = await import('./feishu-cli-local');
        current();
        const response = await localPersonal(
          HOME_BASE_URL,
          this.client.accountId,
          view,
          change,
          request.signal,
          ensureActive,
          async (saving = false) => {
            const latest = await status();
            checkBot(latest, saving);
            ensureActive();
            if (view.binding !== latest.binding || view.being_id !== latest.being_id)
              throw new HomeError(409, 'home_session_changed');
          },
          turnClaimed,
        );
        current();
        return response;
      }
      const init: RequestInit = {
        method: request.method,
        signal: request.signal,
        ...(body ? { body } : {}),
        headers: {
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(url.pathname === personalPath
            ? { 'X-Feishu-Desktop-Session': this.desktopProof() }
            : {}),
        },
      };
      current();
      const qrMatch = /^(.*\/weixin-qr)(?:\/(advance|verify))?$/.exec(url.pathname);
      const qrPath = qrMatch?.[1];
      if (qrPath && !qrMatch?.[2] && request.method === 'POST')
        this.activeQR.set(qrPath, this.client.sessionVersion);
      const response = await this.client.request<Response>(
        url.pathname,
        init,
        async (upstream) =>
          new Response(await upstream.arrayBuffer(), {
            status: upstream.status,
            headers: upstream.headers.has('Content-Type')
              ? { 'Content-Type': upstream.headers.get('Content-Type')! }
              : {},
          }),
        personal || url.pathname.endsWith('/weixin-qr/advance') ? 60_000 : 20_000,
      );
      current();
      check();
      if (personal && response?.ok && change && 'turn_claim' in change.action) {
        const view = await response.clone().json();
        current();
        const claim = change.action.turn_claim;
        const result = view?.result;
        if (
          result?.accepted === true &&
          result.approved_operation &&
          view.binding === change.binding &&
          view.being_id === change.expected_being_id &&
          Number.isSafeInteger(result.deadline)
        ) {
          for (const [k, v] of this.approved)
            if (Date.now() >= v.deadline * 1000) this.approved.delete(k);
          this.approved.set(claim.request_id, {
            nonce: this.desktopProof(),
            binding: view.binding,
            connection: claim.connection_id,
            op: result.approved_operation,
            deadline: result.deadline,
          });
        }
      }
      if (qrPath && response) {
        if (request.method === 'DELETE') this.activeQR.delete(qrPath);
        else {
          const state = await response
            .clone()
            .json()
            .catch(() => undefined);
          if (
            state?.enable?.status === 'ready' ||
            ['expired', 'cancelled', 'failed'].includes(state?.state)
          )
            this.activeQR.delete(qrPath);
        }
      }
      current();
      return response ?? new Response(null, { status: 204 });
    } catch (error) {
      // Only the 401 that invalidated this session may cross its own version change.
      const expiredHere =
        error instanceof HomeSessionExpired &&
        !!error.response &&
        session === String(error.session) &&
        this.client.sessionVersion === error.session + 1 &&
        !this.client.authenticated &&
        !this.client.authenticating &&
        !this.loggingOut &&
        endpoint === this.endpoint() &&
        !request.signal.aborted;
      if (!expiredHere) current();
      if (error instanceof HomeError && error.response) {
        const contentType = error.response.headers.get('Content-Type');
        return new Response(error.response.body, {
          status: error.status,
          statusText: error.response.statusText,
          headers: contentType ? { 'Content-Type': contentType } : {},
        });
      }
      throw error;
    }
  }
}
