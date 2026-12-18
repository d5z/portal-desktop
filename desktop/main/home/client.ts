import type { ResourceProgress } from '../../shared/home/privacy';
import { t } from '../locales/home';
import { randomBytes, createHash } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import type { SecretStorage } from '../app/settings';
import { HOME_BASE_URL, HOME_DEV, type HomeOperation } from '../../shared/home/api';
import {
  HOME_CALLBACK,
  HOME_CLIENT,
  HOME_LOGIN_RESULT,
  HOME_REQUIRED_SCOPE,
  HomeError,
  homeURL,
  verifyIdentityToken,
} from './protocol';
interface Tokens {
  access: string;
  refresh: string;
  expires: number;
  subject: string;
  scopes?: string[];
}
export interface PendingOperation {
  kind: 'ensure' | 'stop' | 'recreate';
  key: string;
  operation?: HomeOperation;
}
interface Saved {
  resource?: { profile: string; progress: ResourceProgress };
  version: 1;
  tokens: Tokens;
  pending?: PendingOperation;
}
interface OAuthTokens {
  being_connection?: unknown;
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  token_type: string;
  id_token?: string;
  scope?: string;
}
export class HomeSessionExpired extends HomeError {
  constructor(
    readonly session: number,
    status: number,
    code: string,
    response?: Response,
  ) {
    super(status, code, response);
  }
}
/** Node fetch deliberately has no browser cookie jar or Origin header. */
export class HomeClient {
  private saved?: Saved;
  private generation = 0;
  private refreshFlight?: { generation: number; request: AbortController; promise: Promise<void> };
  onBeingConnection?: (binding: unknown, session: number) => void;
  private writes: Promise<unknown> = Promise.resolve();
  private cancelAuth?: (reason?: 'user') => void;
  private cancelledCallback?: { state: string; close(): void };
  private requests = new Set<AbortController>();
  private requestGeneration = 0;
  cancelRequests() {
    this.requestGeneration++;
    for (const request of this.requests) request.abort();
    this.requests.clear();
  }
  constructor(
    private directory: string,
    private storage: SecretStorage,
    private openExternal: (url: string) => Promise<void>,
    private fetcher: typeof fetch = fetch,
  ) {}
  desktopLoginRequired = false;
  desktopRelinkRequired = false;
  get authenticated() {
    return !!this.saved;
  }
  get scopes() {
    return this.saved?.tokens.scopes || [];
  }
  get accountId() {
    return this.saved?.tokens.subject || '';
  }
  get sessionVersion() {
    return this.generation;
  }
  get resource() {
    return this.saved?.resource;
  }
  async saveResource(resource: Saved['resource']) {
    if (!this.saved) throw new HomeError(401, '');
    this.saved = { ...this.saved, resource };
    await this.persist();
  }
  get pending() {
    return this.saved?.pending;
  }
  get authenticating() {
    return !!this.cancelAuth;
  }
  private get file() {
    return path.join(this.directory, HOME_DEV ? 'home-session-dev.json' : 'home-session.json');
  }
  async load() {
    const marker = await readFile(this.file + '.desktop-login', 'utf8').catch((error) => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return '';
    });
    this.desktopLoginRequired = !!marker;
    this.desktopRelinkRequired = marker === 'signed-out' || marker === 'relink';
    try {
      const raw = JSON.parse(await readFile(this.file, 'utf8'));
      const saved = JSON.parse(this.storage.decryptString(Buffer.from(raw.credential, 'base64')));
      if (
        saved.version !== 1 ||
        !saved.tokens?.access ||
        !saved.tokens?.refresh ||
        typeof saved.tokens.subject !== 'string' ||
        !saved.tokens.subject ||
        !Number.isFinite(saved.tokens.expires)
      )
        throw new Error();
      if (marker !== 'signed-out') {
        this.saved = saved;
        this.desktopLoginRequired = true;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw new Error(t('credentialsUnreadable'));
    }
  }
  private persist(value = this.saved) {
    const write = async () => {
      if (!value) {
        await rm(this.file, { force: true });
        return;
      }
      if (!this.storage.isEncryptionAvailable()) throw new Error(t('keyStoreUnavailable'));
      await mkdir(this.directory, { recursive: true });
      const credential = this.storage.encryptString(JSON.stringify(value)).toString('base64');
      await writeFile(this.file + '.tmp', JSON.stringify({ credential }), { mode: 0o600 });
      await rename(this.file + '.tmp', this.file);
    };
    const next = this.writes.then(write, write);
    this.writes = next.catch(() => {});
    return next;
  }
  async setPending(pending?: PendingOperation) {
    if (!this.saved) throw new HomeError(401, '');
    this.saved = { ...this.saved, pending };
    await this.persist();
  }
  async raw<T>(
    pathname: string,
    init: RequestInit = {},
    read?: (response: Response, progress: () => void) => Promise<T>,
    timeoutMs = 20_000,
  ): Promise<T> {
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(new Error(t('requestTimeout'))), timeoutMs);
    const signal = init.signal ? AbortSignal.any([init.signal, timeout.signal]) : timeout.signal;
    try {
      let response: Response;
      try {
        response = await this.fetcher(homeURL(pathname), { ...init, redirect: 'error', signal });
      } catch {
        throw new HomeError(0, 'network');
      }
      if (!response.ok) {
        const error = await response
          .clone()
          .json()
          .catch(() => ({}));
        throw new HomeError(
          response.status,
          typeof error?.error === 'string' ? error.error : '',
          response,
        );
      }
      if (response.status === 204) return undefined as T;
      if (read) {
        timer.refresh(); // File transfers time out on inactivity, not total duration.
        return await read(response, () => timer.refresh());
      }
      try {
        return (await response.json()) as T;
      } catch {
        throw new HomeError(502, 'invalid_response');
      }
    } finally {
      clearTimeout(timer);
    }
  }
  private tokenRequest(body: Record<string, string>, signal?: AbortSignal) {
    return this.raw<OAuthTokens>('/native/oauth/token', {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: HOME_CLIENT, ...body }).toString(),
    });
  }
  private tokens(response: OAuthTokens, subject: string, previousRefresh = ''): Tokens {
    if (
      !response.access_token ||
      response.token_type?.toLowerCase() !== 'bearer' ||
      !Number.isFinite(response.expires_in) ||
      response.expires_in! <= 0 ||
      !(response.refresh_token || previousRefresh)
    )
      throw new Error(t('incompleteCredentials'));
    return {
      access: response.access_token,
      refresh: response.refresh_token || previousRefresh,
      expires: Date.now() + response.expires_in! * 1000,
      subject,
      scopes: response.scope?.split(' ') || this.saved?.tokens.scopes || [],
    };
  }
  refreshBeingConnection() {
    return this.refreshToken();
  }
  private async refreshToken(observed?: string) {
    if (observed && this.saved?.tokens.access !== observed) return;
    const saved = this.saved,
      generation = this.generation;
    if (this.refreshFlight?.generation === generation) return this.refreshFlight.promise;
    if (!saved) throw new HomeError(401, '');
    const request = new AbortController();
    const flight = (async () => {
      try {
        const result = await this.tokenRequest(
          { grant_type: 'refresh_token', refresh_token: saved.tokens.refresh },
          request.signal,
        );
        if (generation !== this.generation) throw new HomeError(401, '');
        this.saved = {
          ...this.saved!,
          tokens: this.tokens(result, saved.tokens.subject, saved.tokens.refresh),
        };
        await this.persist();
        if (generation === this.generation)
          this.onBeingConnection?.(result.being_connection, generation);
      } catch (error) {
        if (
          generation === this.generation &&
          error instanceof HomeError &&
          (error.code === 'invalid_grant' || error.status === 401)
        ) {
          this.saved = undefined;
          this.generation++;
          await this.persist();
          this.onBeingConnection?.(undefined, this.generation);
          throw new HomeSessionExpired(generation, error.status, error.code);
        }
        throw error;
      }
    })();
    this.refreshFlight = { generation, request, promise: flight };
    try {
      await flight;
    } finally {
      if (this.refreshFlight?.promise === flight) this.refreshFlight = undefined;
    }
  }
  async accessToken() {
    const generation = this.generation;
    if (!this.saved) throw new HomeError(401, '');
    if (this.saved.tokens.expires <= Date.now() + 60_000) await this.refreshToken();
    const access = this.saved?.tokens.access;
    if (!access || generation !== this.generation) throw new HomeError(401, '');
    return access;
  }
  async request<T>(
    pathname: string,
    init: RequestInit = {},
    read?: (response: Response, progress: () => void) => Promise<T>,
    timeoutMs = 20_000,
  ): Promise<T> {
    const generation = this.generation,
      requestGeneration = this.requestGeneration;
    const access = await this.accessToken();
    if (generation !== this.generation || requestGeneration !== this.requestGeneration)
      throw new HomeError(401, '');
    const request = new AbortController();
    this.requests.add(request);
    const signal = init.signal ? AbortSignal.any([init.signal, request.signal]) : request.signal;
    const current = () => {
      if (generation !== this.generation || requestGeneration !== this.requestGeneration)
        throw new Error(t('requestCanceled'));
    };
    const send = (token: string) => {
      current();
      signal.throwIfAborted();
      return this.raw<T>(
        pathname,
        { ...init, signal, headers: { ...init.headers, Authorization: `Bearer ${token}` } },
        read,
        timeoutMs,
      );
    };
    try {
      const result = await send(access);
      current();
      return result;
    } catch (error) {
      if (
        !(error instanceof HomeError) ||
        error.status !== 401 ||
        generation !== this.generation ||
        requestGeneration !== this.requestGeneration
      )
        throw error;
      try {
        await this.refreshToken(access);
      } catch (refreshError) {
        if (
          refreshError instanceof HomeSessionExpired &&
          refreshError.session === generation &&
          this.generation === generation + 1 &&
          requestGeneration === this.requestGeneration
        )
          throw new HomeSessionExpired(generation, error.status, error.code, error.response);
        throw refreshError;
      }
      current();
      // A rejected authentication is safe to retry; ambiguous transport failures never replay writes.
      const result = await send(this.saved!.tokens.access);
      current();
      return result;
    } finally {
      this.requests.delete(request);
    }
  }
  cancelLogin(reason?: 'user') {
    this.cancelledCallback?.close();
    this.cancelAuth?.(reason);
  }
  async login(changed: () => void) {
    if (this.cancelAuth) return;
    const previousState = this.cancelledCallback?.state;
    this.cancelledCallback?.close();
    if (!this.storage.isEncryptionAvailable()) throw new Error(t('unlockKeyStore'));
    this.refreshFlight?.request.abort();
    this.cancelRequests();
    const generation = ++this.generation;
    const request = new AbortController();
    const state = randomBytes(32).toString('base64url'),
      nonce = randomBytes(32).toString('base64url');
    const verifier = randomBytes(48).toString('base64url');
    let finish!: (code: string) => void, fail!: (error: Error) => void;
    const callback = new Promise<string>((resolve, reject) => {
      finish = resolve;
      fail = reject;
    });
    void callback.catch(() => {});
    let browserOpened = false;
    let browserResponse: ServerResponse | undefined;
    let outcome: 'complete' | 'failed' = 'failed';
    const server = createServer((req, res) => {
      const url = new URL(req.url || '/', HOME_CALLBACK);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      if (
        browserResponse ||
        req.method !== 'GET' ||
        req.headers.host !== '127.0.0.1:47831' ||
        url.pathname !== '/oauth/callback' ||
        url.searchParams.getAll('state').length !== 1
      ) {
        res.writeHead(400).end();
        return;
      }
      const returnedState = url.searchParams.get('state');
      if (returnedState !== state || request.signal.aborted) {
        // A late browser submission must never authorize a cancelled or newer login.
        const cancelled = returnedState === previousState || returnedState === state;
        res.writeHead(cancelled ? 204 : 400, { Connection: 'close' }).end();
        return;
      }
      // Keep only the first matching callback open until the session is committed.
      browserResponse = res;
      const code = url.searchParams.get('code');
      if (code && url.searchParams.getAll('code').length === 1 && !url.searchParams.has('error')) {
        finish(code);
      } else {
        fail(new Error(t('signInDenied')));
      }
    });
    const timer = setTimeout(() => {
      if (request.signal.aborted) this.cancelledCallback?.close();
      else fail(new Error(t('signInTimeout')));
    }, 5 * 60_000);
    const cancel = (reason?: 'user') => {
      if (request.signal.aborted) return;
      // Only keep an inert HTTP listener until the original deadline. Closing it
      // immediately would send the open browser tab to a refused connection.
      if (reason === 'user' && browserOpened && !browserResponse) {
        this.cancelledCallback = {
          state,
          close: () => {
            clearTimeout(timer);
            server.close();
            server.closeAllConnections();
            this.cancelledCallback = undefined;
          },
        };
        server.unref();
        timer.unref();
      }
      this.generation++;
      request.abort();
      fail(new Error(t('signInCanceled')));
    };
    this.cancelAuth = cancel;
    changed();
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', () => reject(new Error(t('callbackPortBusy'))));
        server.listen(47831, '127.0.0.1', resolve);
      });
      const config = await this.raw<{
        client_id: string;
        redirect_uris: string[];
        token_endpoint: string;
        revocation_endpoint: string;
        code_challenge_methods_supported: string[];
        authorization_endpoint: string;
        audience: string;
        scope: string;
      }>('/native/client-config/' + HOME_CLIENT, { signal: request.signal });
      if (
        config.client_id !== HOME_CLIENT ||
        !Array.isArray(config.redirect_uris) ||
        !config.redirect_uris.includes(HOME_CALLBACK) ||
        config.audience !== 'urn:being:home' ||
        !Array.isArray(config.code_challenge_methods_supported) ||
        !config.code_challenge_methods_supported.includes('S256') ||
        new URL(config.token_endpoint, HOME_BASE_URL + '/').href !==
          HOME_BASE_URL + '/native/oauth/token' ||
        new URL(config.revocation_endpoint, HOME_BASE_URL + '/').href !==
          HOME_BASE_URL + '/native/oauth/revoke' ||
        typeof config.scope !== 'string' ||
        HOME_REQUIRED_SCOPE.split(' ').some((scope) => !config.scope.split(' ').includes(scope))
      )
        throw new Error(t('registrationMismatch'));
      const url = new URL(config.authorization_endpoint, HOME_BASE_URL + '/');
      if (url.href !== HOME_BASE_URL + '/oidc/oauth2/auth') throw new Error(t('invalidEndpoint'));

      url.search = new URLSearchParams({
        client_id: HOME_CLIENT,
        response_type: 'code',
        redirect_uri: HOME_CALLBACK,
        scope: config.scope,
        audience: config.audience,
        state,
        nonce,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256',
        ...(this.desktopLoginRequired ? { prompt: 'login' } : {}),
      }).toString();
      if (generation !== this.generation) throw new Error(t('signInCanceled'));
      browserOpened = true;
      await this.openExternal(url.href);
      const code = await callback;
      request.signal.throwIfAborted();
      const result = await this.tokenRequest(
        {
          grant_type: 'authorization_code',
          code,
          redirect_uri: HOME_CALLBACK,
          code_verifier: verifier,
        },
        request.signal,
      );
      result.scope ??= config.scope;
      const discovery = await this.raw<{ issuer: string; jwks_uri: string }>(
        '/oidc/.well-known/openid-configuration',
        { signal: request.signal },
      );
      if (discovery.issuer !== `${HOME_BASE_URL}/oidc/`) throw new Error(t('issuerMismatch'));
      const keys = await this.raw<{ keys: JsonWebKey[] }>(homeURL(discovery.jwks_uri).href, {
        signal: request.signal,
      });
      const subject = verifyIdentityToken(result.id_token || '', keys, nonce);
      if (generation !== this.generation) throw new Error(t('signInCanceled'));
      const session: Saved = { version: 1, tokens: this.tokens(result, subject) };
      await this.persist(session);
      try {
        request.signal.throwIfAborted();
        await writeFile(
          this.file + '.desktop-login',
          this.desktopRelinkRequired ? 'relink' : 'required',
          { mode: 0o600 },
        );
        request.signal.throwIfAborted();
      } catch (error) {
        await this.persist();
        throw error;
      }
      this.saved = session;
      this.desktopLoginRequired = true;
      this.cancelAuth = undefined;
      outcome = 'complete';
      this.onBeingConnection?.(result.being_connection, generation);
    } catch (error) {
      if (request.signal.aborted) throw new Error(t('signInCanceled'));
      throw error;
    } finally {
      const keepListener = this.cancelledCallback?.state === state;
      if (!keepListener) {
        clearTimeout(timer);
        server.close();
      }
      const response = browserResponse;
      if (response && !response.destroyed) {
        if (request.signal.aborted) response.writeHead(204, { Connection: 'close' });
        else
          response.writeHead(303, {
            Location: `${HOME_LOGIN_RESULT}#${outcome}`,
            Connection: 'close',
          });
        // Do not tear down the loopback socket before the browser receives the redirect.
        await new Promise<void>((resolve) => {
          response.once('close', resolve);
          response.end();
        });
      }
      if (!keepListener) server.closeAllConnections();
      if (this.cancelAuth === cancel) this.cancelAuth = undefined;
      changed();
    }
  }
  async finishRelink() {
    await writeFile(this.file + '.desktop-login', 'required', { mode: 0o600 });
    this.desktopRelinkRequired = false;
  }
  async logout() {
    this.cancelLogin();
    this.refreshFlight?.request.abort();
    this.cancelRequests();
    this.generation++;
    const tokens = this.saved?.tokens;
    this.saved = undefined;
    this.desktopLoginRequired = true;
    this.desktopRelinkRequired = true;
    await mkdir(this.directory, { recursive: true });
    await writeFile(this.file + '.desktop-login', 'signed-out', { mode: 0o600 });
    await this.persist();
    if (!tokens) return;
    const results = await Promise.allSettled(
      [
        ['access_token', tokens.access],
        ['refresh_token', tokens.refresh],
      ].map(async ([hint, token]) => {
        // Revoke may return either an empty 200 or 204.
        let response: Response;
        try {
          response = await this.fetcher(homeURL('/native/oauth/revoke'), {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.timeout(15_000),
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
              client_id: HOME_CLIENT,
              token_type_hint: hint,
              token,
            }).toString(),
          });
        } catch {
          throw new Error();
        }
        if (!response.ok) throw new Error();
      }),
    );
    if (results.some((result) => result.status === 'rejected'))
      throw new Error(t('revocationFailed'));
  }
}
