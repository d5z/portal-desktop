import { feedbackLogArchive, feedbackMethod } from '../../shared/home/feedback';
import { HomeFeedback, type FeedbackLogCollector } from './feedback';
import {
  accountAccess,
  accountMethod,
  initialLetterEnabled,
  invitation,
} from '../../shared/home/onboarding';
import { HOME_CHAT_PROXY_ENABLED } from '../../shared/environment';
import { recordSyncFailure } from '../../shared/home/sync';
import { t as commonText } from '../../shared/locales/common';
import { t } from '../locales/home';
import {
  browserBlocked,
  computerAvailable,
  type ResourceLifecycle,
  type ResourceProgress,
} from '../../shared/home/privacy';
import { randomUUID } from 'node:crypto';
import { supportsHomePortal, type Connection } from '../chat/connection';
import {
  matchesHomeHeart,
  type HomeAction,
  type HomeBeingConnectionState,
  type HomeComputer,
  type HomeHeart,
  type HomeOperation,
  type HomeState,
} from '../../shared/home/api';
import type { HomeClient } from './client';
import { HomeError, ticketURL } from './protocol';
export interface HomeMe {
  lifecycle?: ResourceLifecycle | null;
  user: { id: string };
  username: string | null;
  being: { id: string; being_id: string; display_name: string; provisioning_status: string } | null;
  computer_enabled: boolean;
  storage: { status: string } | null;
  storage_enabled?: boolean;
  files_enabled?: boolean;
}
interface Viewer {
  open(url: string, id: string): void;
  close(): void;
}
const json = (body = {}, key?: string): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
  body: JSON.stringify(body),
});
function sameProfile(me: HomeMe, previous: HomeMe) {
  return (
    me.user?.id === previous.user?.id &&
    me.being?.id === previous.being?.id &&
    me.being?.being_id === previous.being?.being_id
  );
}
function fileReadError(me: HomeMe) {
  if (
    me.files_enabled !== true ||
    me.storage_enabled !== true ||
    (me.lifecycle && me.lifecycle.filesystem !== 'enabled')
  )
    return 'filesUnavailable';
  if (me.storage?.status !== 'ready') return 'storagePending';
}
export class HomeService {
  state: HomeState = { authenticated: false, authenticating: false, viewer: 'closed' };
  private context: Connection | null = null;
  private revision = 0;
  private automatic?: {
    session: number;
    status: HomeBeingConnectionState;
    usable: boolean;
    localPortalUnavailable: boolean;
  };
  setAutomaticConnection(
    session: number,
    status: HomeBeingConnectionState,
    usable = false,
    localPortalUnavailable = false,
  ) {
    this.automatic = { session, status, usable, localPortalUnavailable };
    this.update();
  }
  private viewIntent = 0;
  private generation = 0;
  private fileRevision = 0;
  private refreshFlight?: Promise<HomeState>;
  private computerFlight?: Promise<HomeState>;
  private actionFlight?: Promise<HomeState>;
  private me?: HomeMe;
  get profileId() {
    if (!this.me?.being) throw new HomeError(409, 'home_session_changed');
    return this.me.being.id;
  }
  private authorizedConnection?: { session: number; link: string; being: string };
  private readyChat?: { session: number; beingId: string };
  openBinding?: () => Promise<void>;
  cancelAutomaticConnection?: () => void;
  beforeLogout?: () => Promise<void>;
  clearDesktopConnection?: (accountId: string) => Promise<void>;
  constructor(
    private client: HomeClient,
    private viewer: Viewer,
    private connection: () => Connection | null,
    private publish: (state: HomeState) => void,
    private closeWebTools?: () => void,
    private directLoom = () => false,
  ) {}
  private readonly feedback = new HomeFeedback();
  collectFeedbackLogs?: FeedbackLogCollector;
  private verifiedSession = -1;
  onAccessReady?: (heart: HomeHeart) => void;
  onAccessRevoked?: () => void;
  private requestedConnection?: string;
  private get desktopAccess() {
    if (
      this.client.authenticated &&
      (this.verifiedSession !== this.client.sessionVersion || this.state.access?.stage !== 'ready')
    )
      return 'locked' as const;
    const automatic =
      this.automatic?.session === this.client.sessionVersion ? this.automatic : undefined;
    const connection = this.connection();
    const authorized =
      this.authorizedConnection?.session === this.client.sessionVersion &&
      this.authorizedConnection.link === connection?.link &&
      this.authorizedConnection.being === connection?.being;
    if (
      this.client.authenticated &&
      automatic?.usable &&
      this.state.access?.stage === 'ready' &&
      authorized &&
      connection?.homeAccountId === this.client.accountId
    )
      return 'linked' as const;
    const requiresNativeBinding =
      this.client.desktopRelinkRequired ||
      connection?.homeAccountId ||
      (automatic && automatic.status !== 'legacy');
    if (
      !requiresNativeBinding &&
      this.client.authenticated &&
      this.state.access?.stage === 'ready' &&
      authorized
    )
      return 'linked' as const;
    if (
      HOME_CHAT_PROXY_ENABLED &&
      this.client.authenticated &&
      automatic?.status !== 'checking' &&
      this.readyChat?.session === this.client.sessionVersion
    )
      return 'home' as const;
    if (requiresNativeBinding) return 'locked' as const;
    if (
      connection &&
      this.directLoom() &&
      !this.client.authenticated &&
      !this.client.desktopLoginRequired
    )
      return 'legacy' as const;
    return this.client.authenticated || this.client.desktopLoginRequired
      ? ('locked' as const)
      : ('legacy' as const);
  }
  update(patch: Partial<HomeState> = {}) {
    if (patch.canReadFiles === false && this.state.canReadFiles !== false) this.fileRevision++;
    const accountId = this.client.accountId || undefined;
    const contextVersion = `${this.client.sessionVersion}:${this.generation}`;
    if (contextVersion !== this.state.contextVersion) this.feedback.reset();
    const current = this.state.accountId === accountId ? this.state : { viewer: 'closed' as const };
    this.state = {
      ...current,
      ...('accessError' in patch ? { syncFailure: undefined } : {}),
      ...patch,
      accountId,
      contextVersion,
      authenticated: this.client.authenticated,
      authenticating: this.client.authenticating,
    };
    const desktopAccess = this.desktopAccess;
    const linked = desktopAccess === 'linked' ? this.connection() : null;
    const automatic =
      this.client.authenticated && this.automatic?.session === this.client.sessionVersion
        ? this.automatic
        : undefined;
    this.state = {
      ...this.state,
      desktopAccess,
      revision: ++this.revision,
      beingConnection:
        !HOME_CHAT_PROXY_ENABLED &&
        desktopAccess === 'locked' &&
        this.state.access?.stage === 'ready' &&
        (!automatic || automatic.status === 'ready')
          ? 'unavailable'
          : automatic?.status,
      localPortalUnavailable: automatic?.localPortalUnavailable,
      homeBound: !!linked?.homeAccountId,
      subagentModelsUnavailable: linked?.authMode === 'relay_header' && !supportsHomePortal(linked),
      relinkRequired: this.client.desktopRelinkRequired,
      sessionVersion: this.client.sessionVersion,
      chatBeingId:
        desktopAccess === 'home' || desktopAccess === 'linked'
          ? this.readyChat?.beingId
          : undefined,
    };
    this.publish(this.state);
    return this.state;
  }
  contextChanged() {
    const connection = this.connection();
    if (
      this.context?.link === connection?.link &&
      this.context?.being === connection?.being &&
      this.context?.relaySecret === connection?.relaySecret &&
      this.context?.homeAccountId === connection?.homeAccountId
    )
      return;
    this.context = connection;
    this.generation++;
    this.closeWebTools?.();
    this.client.cancelRequests();
    this.refreshFlight = undefined;
    this.clearAccess('switch');
    this.update();
  }
  private revokeConnection() {
    if (!this.authorizedConnection) return;
    this.authorizedConnection = undefined;
    if (!this.connection()?.homeAccountId) return;
    this.requestedConnection = undefined;
    this.onAccessRevoked?.();
  }
  private clearAccess(reason: 'switch' | 'revoked' = 'revoked') {
    this.fileRevision++;
    const closeViewer = this.state.viewer !== 'closed';
    this.me = undefined;
    this.verifiedSession = -1;
    // A local switch already has a stop/start transaction of its own.
    if (reason === 'switch') this.authorizedConnection = undefined;
    else this.revokeConnection();
    this.readyChat = undefined;
    this.computerFlight = undefined;
    this.viewIntent++;
    this.state = {
      authenticated: this.client.authenticated,
      authenticating: this.client.authenticating,
      viewer: 'closed',
    };
    if (closeViewer) this.viewer.close();
  }
  private current(generation: number) {
    this.contextChanged();
    if (generation !== this.generation) throw new Error(t('connectionChanged'));
  }
  /** Files remain available while the computer is stopped, disabled or unavailable. */
  async fileAccess() {
    this.contextChanged();
    const generation = this.generation;
    const session = this.client.sessionVersion;
    const revision = this.fileRevision;
    const check = (profile?: HomeMe) => {
      this.current(generation);
      if (this.client.authenticating) throw new Error(t('signInForLibrary'));
      if (!this.client.authenticated) throw new Error(t('connectUnderComputer'));
      if (
        session !== this.client.sessionVersion ||
        revision !== this.fileRevision ||
        (profile && this.me && !sameProfile(profile, this.me))
      )
        throw new Error(t('refreshLibrary'));
      // A previous storage check may be stale. Keep account and lifecycle gates separate.
      if (
        (this.state.access && this.state.access.stage !== 'ready') ||
        (this.state.binding && this.state.binding !== 'matched') ||
        (this.state.lifecycle && this.state.lifecycle.filesystem !== 'enabled')
      )
        throw new Error(t('filesUnavailable'));
    };
    check();
    const me = await this.client.request<HomeMe>('/v1/me');
    check(me);
    const account = this.connection()?.homeAccountId;
    if (me.user?.id !== this.client.accountId || (account && account !== me.user.id))
      throw new Error(t('refreshLibrary'));
    if (!me.being?.id || !me.being.being_id) throw new Error(t('initializeHome'));
    const denial = this.checkFileRevocation(me);
    if (denial) throw new Error(t(denial));
    const heart = await this.client.request<HomeHeart>('/v1/me/heart');
    check(me);
    if (typeof heart?.configured !== 'boolean') throw new HomeError(502, 'invalid_response');
    if (!matchesHomeHeart(this.connection(), heart)) {
      if (account) {
        this.clearAccess();
        this.update();
      }
      throw new Error(t('linkAccount'));
    }
    if (this.state.canReadFiles === false) this.update({ canReadFiles: true });
    // Stamp the bytes with the same verified identity that authorized their read.
    const owner = JSON.stringify([
      session,
      generation,
      revision,
      me.user.id,
      me.being.id,
      me.being.being_id,
    ]);
    return () => {
      check(me);
      return owner;
    };
  }
  private unsavedResource?: { session: number; receipt: NonNullable<HomeClient['resource']> };

  async saveReceipt(receipt: NonNullable<HomeClient['resource']>) {
    const session = this.client.sessionVersion;
    // HomeClient replaces its in-memory receipt before queuing the disk write.
    // A concurrent refresh must not enqueue the previous receipt behind it.
    this.unsavedResource = undefined;
    try {
      await this.client.saveResource(receipt);
    } catch {
      // Home has accepted the operation. Only retry local storage, never the POST.
      if (session === this.client.sessionVersion) this.unsavedResource = { session, receipt };
    }
  }

  async resourceChanged(progress?: ResourceProgress) {
    this.viewIntent++;
    this.viewer.close();
    this.update({
      browserReady: false,
      resourceProgress: progress ?? this.state.resourceProgress,
      resourceUnsaved: this.unsavedResource?.session === this.client.sessionVersion,
    });
    const context = this.state.contextVersion;
    await this.computerFlight;
    if (context === this.state.contextVersion) await this.refreshComputer();
  }
  async refresh(): Promise<HomeState> {
    this.contextChanged();
    if (this.refreshFlight) return this.refreshFlight;
    const generation = this.generation,
      session = this.client.sessionVersion;
    let checkingHeart = false;
    const flight = this.readAccount(generation, async () => {
      checkingHeart = true;
      const heart = await this.client.request<HomeHeart>('/v1/me/heart');
      if (typeof heart?.configured !== 'boolean') throw new HomeError(502, 'invalid_response');
      return heart;
    }).catch((error) => {
      if (
        generation !== this.generation ||
        (this.client.authenticated && session !== this.client.sessionVersion)
      )
        return this.state;
      const retry =
        this.client.authenticated &&
        error instanceof HomeError &&
        (error.status === 0 || error.status === 408 || error.status === 429 || error.status >= 500);
      // A lost response cannot grant access or invalidate a previously verified identity.
      if (!retry || (this.state.access && this.verifiedSession !== session)) this.clearAccess();
      let message = t('accessCheckFailed');
      if (!this.client.authenticated) message = t('signInExpired');
      else if (retry) message = checkingHeart ? t('heartRetry') : commonText('syncRetry');
      else if (error instanceof HomeError) message = error.message;
      return this.update({
        accessError: message,
        retryAccess: retry,
        syncFailure:
          retry && !checkingHeart
            ? recordSyncFailure(this.state.syncFailure, Date.now())
            : undefined,
      });
    });
    this.refreshFlight = flight;
    try {
      return await flight;
    } finally {
      if (this.refreshFlight === flight) this.refreshFlight = undefined;
    }
  }
  // A later Heart or computer status failure must not hide an explicit withdrawal.
  private checkFileRevocation(me: HomeMe) {
    const denial = fileReadError(me);
    if (denial) {
      // Even while disabled, a retry can be verifying the Heart binding.
      if (this.state.canReadFiles === false) this.fileRevision++;
      else this.update({ canReadFiles: false });
    }
    return denial;
  }
  private async readAccount(generation: number, readHeart: () => Promise<HomeHeart>) {
    if (!this.client.authenticated) return this.update();
    const session = this.client.sessionVersion;
    const check = () => {
      this.current(generation);
      if (session !== this.client.sessionVersion) throw new Error(t('accountChanged'));
    };
    const me = await this.client.request<HomeMe>('/v1/me');
    check();
    if (this.me && !sameProfile(me, this.me)) {
      this.clearAccess();
      this.update();
    }
    this.checkFileRevocation(me);
    const access = await accountAccess(this.client.accountId, me, async (path) => {
      check();
      return this.client.request(path);
    });
    check();
    if (access.stage !== 'ready') {
      this.clearAccess();
      this.me = me;
      this.verifiedSession = session;
      return this.update({
        access,
        canReadFiles: false,
        username: me.username || undefined,
        error: undefined,
        beingName: me.being?.display_name,
      });
    }
    const heart = await readHeart();
    check();
    this.me = me;
    this.verifiedSession = session;
    const connection = this.connection();
    const matched = matchesHomeHeart(connection, heart);
    if (!matched) this.revokeConnection();
    if (!heart.configured || heart.conflicted) this.setAutomaticConnection(session, 'unavailable');
    else {
      this.onAccessReady?.(heart);
      const key = JSON.stringify([session, access.being]);
      if (
        this.requestedConnection !== key &&
        ['not_bound', 'unavailable'].includes(this.state.beingConnection || '')
      ) {
        this.requestedConnection = key;
        void this.client.refreshBeingConnection().catch(() => {
          if (session === this.client.sessionVersion && generation === this.generation)
            this.update({ accessError: t('accessCheckFailed') });
        });
      }
    }
    // Closing the viewer publishes Home state synchronously, including desktop access.
    this.authorizedConnection =
      matched && connection
        ? { session, link: connection.link, being: connection.being }
        : undefined;
    this.readyChat =
      heart.configured && !heart.conflicted ? { session, beingId: access.being } : undefined;
    const available =
      matched &&
      me.computer_enabled &&
      computerAvailable(me.lifecycle) &&
      me.lifecycle?.computer !== 'unprovisioned';
    if (!matched) this.computerFlight = undefined;
    if (!available || this.state.computer?.status !== 'running') this.viewer.close();
    return this.update({
      access,
      accessError: undefined,
      retryAccess: false,
      username: me.username || undefined,
      beingName: me.being?.display_name,
      needsInitialization: !me.being,
      binding: !connection
        ? 'no-connection'
        : matched
          ? 'matched'
          : heart.configured
            ? 'mismatch'
            : 'missing',
      lifecycle: matched ? me.lifecycle : undefined,
      fileProfileId: matched ? me.being?.id : undefined,
      canReadFiles: matched && !fileReadError(me),
      canWriteFiles: this.client.scopes?.includes('files:write'),
      ...(!available && { computer: undefined, browserReady: false }),
      ...(!matched && {
        enabled: undefined,
        storageReady: undefined,
        operation: undefined,
        pending: undefined,
        resourceProgress: undefined,
        error: undefined,
      }),
    });
  }

  async refreshComputer(verifyAccess = false): Promise<HomeState> {
    this.contextChanged();
    const generation = this.generation,
      session = this.client.sessionVersion;
    while (this.computerFlight) {
      if (!verifyAccess) return this.computerFlight;
      // A background poll cannot authorize a write or the issue of a viewer ticket.
      await this.computerFlight;
      if (generation !== this.generation || session !== this.client.sessionVersion)
        return this.state;
    }
    const check = () => {
      this.current(generation);
      if (session !== this.client.sessionVersion || this.computerFlight !== flight)
        throw new Error(t('accountChanged'));
    };
    let path = '';
    const request = async <T>(endpoint: string) => {
      path = endpoint;
      const result = await this.client.request<T>(endpoint);
      check();
      return result;
    };
    const failed = (error: unknown) => {
      if (generation !== this.generation || this.computerFlight !== flight) return this.state;
      if (!this.client.authenticated) {
        this.clearAccess();
        return this.update({ accessError: t('signInExpired') });
      }
      if (session !== this.client.sessionVersion) return this.state;
      let message = t('statusFailed');
      if (path.endsWith('/browser')) message = t('browserCheckFailed');
      if (path.includes('/operations/')) message = t('operationCheckFailed');
      if (error instanceof HomeError && [401, 403, 429].includes(error.status))
        message = error.message;
      return this.update({ error: message });
    };
    const flight: Promise<HomeState> = this.readComputer(verifyAccess, request, check).catch(
      failed,
    );
    this.computerFlight = flight;
    try {
      return await flight;
    } finally {
      if (this.computerFlight === flight) this.computerFlight = undefined;
    }
  }

  private async readComputer(
    verifyAccess: boolean,
    request: <T>(path: string) => Promise<T>,
    check: () => void,
  ) {
    if (!this.client.authenticated) return this.update();
    const session = this.client.sessionVersion;
    // The panel polls independently. Recheck ownership without rerunning onboarding on every tick.
    let me: HomeMe;
    if (
      verifyAccess ||
      this.refreshFlight ||
      !this.me ||
      this.verifiedSession !== session ||
      this.state.binding !== 'matched'
    ) {
      await this.refresh();
      check();
      if (!this.me || this.state.accessError) return this.state;
      me = this.me;
    } else {
      if (this.state.access?.stage !== 'ready') return this.state;
      me = await request<HomeMe>('/v1/me');
      if (!sameProfile(me, this.me)) {
        this.clearAccess();
        return this.update({ accessError: t('accountChanged') });
      }
      this.checkFileRevocation(me);
      const heart = await request<HomeHeart>('/v1/me/heart');
      if (typeof heart?.configured !== 'boolean') throw new HomeError(502, 'invalid_response');
      if (!matchesHomeHeart(this.connection(), heart)) {
        this.clearAccess();
        this.update();
        return this.refresh();
      }
    }
    if (this.state.access?.stage !== 'ready' || this.state.binding !== 'matched') return this.state;
    const retry = this.unsavedResource;
    const saved = retry?.session === session ? retry.receipt : this.client.resource;
    let progress = saved && saved.profile === me.being?.id ? saved.progress : undefined;
    if (progress && retry && saved === retry.receipt) {
      await this.saveReceipt(saved);
      check();
    }
    if (progress && progress.action.endsWith('_computer')) {
      const result = await request<HomeOperation>(
        '/v1/me/computer/operations/' + encodeURIComponent(progress.id),
      );
      if (result.id !== progress.id) throw new HomeError(502, 'invalid_response');
      progress = { ...progress, status: result.status, error_code: result.error_code };
      if (result.status === 'succeeded') {
        const latest = await request<HomeMe>('/v1/me');
        if (!sameProfile(latest, me)) {
          this.clearAccess();
          return this.update({ accessError: t('accountChanged') });
        }
        this.checkFileRevocation(latest);
        me = latest;
      }
    } else if (
      me.lifecycle?.operation?.action.endsWith('_filesystem') &&
      (!progress || progress.id === me.lifecycle.operation.id)
    ) {
      progress = me.lifecycle.operation;
    }
    if (
      saved &&
      progress &&
      saved.progress.id === progress.id &&
      this.client.resource === saved &&
      this.unsavedResource?.receipt !== saved &&
      progress.status === 'succeeded' &&
      (progress.action.endsWith('_computer')
        ? me.lifecycle?.computer
        : me.lifecycle?.filesystem) ===
        (progress.action.startsWith('close_') ? 'closed' : 'enabled')
    ) {
      await this.client.saveResource(undefined);
      check();
    }
    const enabled = me.computer_enabled && computerAvailable(me.lifecycle);
    let computer: HomeComputer | undefined;
    if (enabled && me.being && me.lifecycle?.computer !== 'unprovisioned') {
      try {
        computer = await request<HomeComputer>('/v1/me/computer');
      } catch (error) {
        if (!(
          error instanceof HomeError &&
          error.status === 404 &&
          error.code === 'computer_not_initialized'
        ))
          throw error;
      }
    }
    check();
    if (computer && computer.being_profile_id !== me.being?.id) {
      this.clearAccess();
      return this.update({ error: t('accountMismatch') });
    }
    const browser =
      computer?.status === 'running' && !browserBlocked(computer)
        ? await request<{ ready: boolean }>('/v1/me/computer/browser')
        : undefined;
    check();
    if (
      browserBlocked(computer) ||
      computer?.status !== 'running' ||
      (this.state.computer &&
        (computer.id !== this.state.computer.id ||
          computer.generation !== this.state.computer.generation))
    )
      this.viewer.close();
    let pending = this.client.pending;
    let operation = pending?.operation;
    if (operation) {
      const result = await request<HomeOperation>(
        '/v1/me/computer/operations/' + encodeURIComponent(operation.id),
      );
      if (result.id !== operation.id) throw new HomeError(502, 'invalid_response');
      operation = result;
      if (['succeeded', 'failed'].includes(operation.status)) {
        await this.client.setPending();
        pending = undefined;
      } else await this.client.setPending({ ...pending!, operation });
      check();
    }
    return this.update({
      lifecycle: me.lifecycle,
      canReadFiles: !fileReadError(me),
      resourceProgress: progress,
      resourceUnsaved: !!progress && !!saved && this.unsavedResource?.receipt === saved,
      enabled,
      browserReady: browser?.ready === true,
      storageReady:
        me.storage?.status === 'ready' && (!me.lifecycle || me.lifecycle.filesystem === 'enabled'),
      computer,
      operation,
      pending: pending?.kind,
      error: operation?.status === 'failed' ? t('operationFailed') : undefined,
    });
  }
  async accountRequest(request: Request) {
    const context = request.headers.get('X-Home-Context');
    const current = () =>
      this.client.authenticated &&
      context === this.state.contextVersion &&
      this.verifiedSession === this.client.sessionVersion;
    if (!current()) return new Response(null, { status: 409 });
    const path = new URL(request.url).pathname;
    if (accountMethod(path) !== request.method) return new Response(null, { status: 405 });
    if (feedbackMethod(path)) {
      const scope =
        request.method === 'GET' && path !== feedbackLogArchive ? 'being:read' : 'account:write';
      if (this.state.access?.stage !== 'ready' || !this.client.scopes.includes(scope))
        return new Response(null, { status: 403 });
      const response = await this.feedback.handle(request, this.client, this.collectFeedbackLogs);
      return current() ? response : new Response(null, { status: 409 });
    }
    const input = request.method === 'POST' ? await request.json().catch(() => null) : null;
    if (!current()) return new Response(null, { status: 409 });
    const access = this.state.access;
    if (path === '/v1/me/invitations/redeem') {
      if (
        access?.stage !== 'restricted' ||
        !access.redeem ||
        typeof input?.code !== 'string' ||
        !invitation(input.code)
      )
        return new Response(null, { status: 403 });
    } else if (path.startsWith('/v1/me/initial-letter')) {
      if (!initialLetterEnabled || (access?.stage !== 'letter' && access?.stage !== 'ready'))
        return new Response(null, { status: 403 });
      if (
        request.method === 'POST' &&
        (access.readAt !== null ||
          input?.being_id !== access.being ||
          input.version !== access.version)
      )
        return new Response(null, { status: 409 });
    }
    const init =
      request.method === 'GET'
        ? {}
        : json(
            path.endsWith('/redeem')
              ? { code: invitation(input.code) }
              : { being_id: input.being_id, version: input.version },
          );
    const response = await this.client.request<Response>(
      path,
      { ...init, signal: request.signal },
      async (result) => result,
    );
    return current()
      ? (response ?? new Response(null, { status: 204 }))
      : new Response(null, { status: 409 });
  }
  action(action: HomeAction): Promise<HomeState> {
    this.contextChanged();
    if (action === 'close') {
      this.viewIntent++;
      this.viewer.close();
      return Promise.resolve(this.state);
    }
    if (action === 'cancel-login') {
      if (!this.client.authenticating) return Promise.resolve(this.state);
      this.generation++;
      this.client.cancelLogin('user');
      return this.actionFlight ?? Promise.resolve(this.update());
    }
    if (action === 'logout') {
      this.closeWebTools?.();
      this.generation++;
      this.viewer.close();
      this.me = undefined;
      this.refreshFlight = undefined;
      this.computerFlight = undefined;
      this.actionFlight = undefined;
      this.state = { authenticated: false, authenticating: false, viewer: 'closed' };
      this.authorizedConnection = undefined;
      this.readyChat = undefined;
      return Promise.resolve(this.beforeLogout?.())
        .catch(() => {})
        .then(() => {
          const accountId = this.client.accountId;
          const logout = this.client.logout();
          this.update();
          return Promise.all([logout, this.clearDesktopConnection?.(accountId)]);
        })
        .then(() => this.update())
        .catch((error) => this.update({ error: error.message }));
    }
    if (this.actionFlight) return Promise.resolve(this.state);
    const generation = this.generation,
      viewIntent = this.viewIntent;
    const flight = this.perform(action, generation, viewIntent).catch((error) => {
      if (generation !== this.generation) return this.state;
      return this.update({
        error: error instanceof Error ? error.message : t('cloudActionFailed'),
      });
    });
    this.actionFlight = flight;
    void flight.finally(() => {
      if (this.actionFlight === flight) this.actionFlight = undefined;
    });
    return flight;
  }
  async authorizeRelink(connection: Connection) {
    if (!this.client.authenticated) throw new Error(t('signInFirst'));
    const heart = await this.client.request<HomeHeart>('/v1/me/heart');
    if (!matchesHomeHeart(connection, heart)) throw new Error(t('beingMismatch'));
  }
  private async perform(
    action: HomeAction,
    generation: number,
    initialViewIntent: number,
  ): Promise<HomeState> {
    this.update({ error: undefined });
    if (action === 'manage-binding') {
      if (!this.client.authenticated) throw new Error(t('signInFirst'));
      await this.openBinding?.();
      return this.state;
    }
    if (action === 'retry-being') {
      const session = this.client.sessionVersion;
      await this.client.refreshBeingConnection();
      return session === this.client.sessionVersion ? this.refresh() : this.state;
    }
    if (action === 'login') {
      this.closeWebTools?.();
      this.viewer.close();
      await this.client.login(() => this.update());
      this.current(generation);
      return this.refresh();
    }
    if (action === 'initialize' || action === 'bind') await this.refresh();
    else await this.refreshComputer(true);
    this.current(generation);
    if (this.state.accessError || this.state.error) return this.state;
    if (this.state.access?.stage !== 'ready' || !this.me) throw new Error(t('connectFirst'));
    if (action === 'initialize') {
      if (!this.me.being) await this.client.request('/v1/me/bootstrap', json());
      this.current(generation);
      await this.client.refreshBeingConnection();
      return this.refresh();
    }
    if (action === 'bind') {
      const connection = this.connection();
      if (!connection || !this.me.being || this.state.binding !== 'missing')
        throw new Error(t('confirmBinding'));
      await this.client.request(
        '/v1/me/heart/import',
        json({ link: connection.link, acknowledge_binding: true }),
      );
      this.current(generation);
      await this.client.refreshBeingConnection();
      return this.refresh();
    }
    if (this.state.binding !== 'matched') throw new Error(t('bindFirst'));
    if (!this.state.enabled || !this.state.storageReady) throw new Error(t('notReady'));
    if (action === 'open') {
      if (initialViewIntent !== this.viewIntent) return this.state;
      const viewIntent = ++this.viewIntent;
      if (
        this.state.computer?.status !== 'running' ||
        !this.state.browserReady ||
        this.state.pending
      )
        throw new Error(t('waitForStartup'));
      const computer = this.state.computer;
      const ticket = await this.client.request<{
        ticket: string;
        expires_at: string;
        connect_url: string;
      }>('/v1/me/computer/desktop-ticket', json());
      this.current(generation);
      // Recheck the machine after ticket acquisition; a stopped/replaced machine must not open an old viewer.
      const latest = await this.client.request<HomeComputer>('/v1/me/computer');
      this.current(generation);
      if (
        browserBlocked(latest) ||
        !this.state.browserReady ||
        latest.status !== 'running' ||
        latest.id !== computer.id ||
        latest.generation !== computer.generation
      )
        throw new Error(t('statusChanged'));
      if (viewIntent !== this.viewIntent) return this.state;
      this.viewer.open(ticketURL(ticket), computer.id);
      return this.state;
    }
    const kind =
      action === 'wake'
        ? 'ensure'
        : action === 'stop'
          ? 'stop'
          : action === 'recreate'
            ? 'recreate'
            : undefined;
    if (!kind) throw new Error(t('unsupportedAction'));
    const pending = this.client.pending;
    if (pending && pending.kind !== kind) throw new Error(t('waitForAction'));
    if (pending?.operation) return this.state;
    if (!this.state.computer && kind !== 'ensure') throw new Error(t('notReady'));
    const status = this.state.computer?.status;
    if (kind === 'ensure' && !pending && (status === 'running' || status === 'starting'))
      return this.state;
    if (status && !['running', 'stopped', 'error'].includes(status)) throw new Error(t('busy'));
    const intent = pending || { kind, key: randomUUID() };
    await this.client.setPending(intent);
    this.current(generation);
    this.update({ pending: kind });
    if (kind !== 'ensure') this.viewer.close();
    let queued: { computer: HomeComputer; operation: HomeOperation };
    try {
      queued = await this.client.request('/v1/me/computer/' + kind, json({}, intent.key));
    } catch (error) {
      this.current(generation);
      // An explicit rejection did not enqueue our operation. Unknown transport outcomes keep the key.
      if (error instanceof HomeError && [400, 403, 404, 409, 422].includes(error.status)) {
        await this.client.setPending();
        this.update({ pending: undefined, operation: undefined });
      }
      throw error;
    }
    this.current(generation);
    await this.client.setPending({ ...intent, operation: queued.operation });
    this.update({ computer: queued.computer, operation: queued.operation, pending: kind });
    return this.state;
  }
  dispose() {
    this.generation++;
    this.cancelAutomaticConnection?.();
    this.closeWebTools?.();
    this.client.cancelRequests();
    this.client.cancelLogin();
    this.viewer.close();
  }
}
