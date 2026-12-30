import { t } from '../../locales/home';
import type {
  HomeConnectorAPI,
  HomeConnectorAccount,
  HomeConnectorEnableState,
  HomeConnectorInstallation,
} from '../../../shared/home/api';
import type { ConnectorContext, ConnectorResources } from '../../../shared/home/connectors';
import type { ChatReauthorizationIntent, ChatReauthorizationTarget } from '../../app/models/app';
import { pendingStatuses } from '../models/catalog';
import { matchesReauthorizationIntent } from '../services/chat-connectors';

const storagePrefix = 'portal.home.connector.intent.';
const pendingKey = (id: string) => storagePrefix + id;

type PendingAuthorization = {
  state: HomeConnectorEnableState;
  polls: number;
  reauthorization?: ChatReauthorizationIntent;
};

// One instance per settings session. Leaving a detail view does not stop OAuth advancement.
export class ConnectorSession {
  private pending = new Map<string, PendingAuthorization>();
  private finished = new Set<string>();
  private lifecycleRequests = new Map<string, { id: string; revision: number }>();
  readonly removals = new Map<string, Map<string, HomeConnectorAccount>>();
  syncing?: Promise<boolean>;

  constructor(
    readonly api: HomeConnectorAPI,
    readonly resources: ConnectorResources | undefined,
    private readonly chatIntents: Map<string, ChatReauthorizationIntent>,
    private readonly onTerminal?: (state: HomeConnectorEnableState) => void,
  ) {}

  clear() {
    this.pending.clear();
    this.pending = new Map();
  }

  // Each API call uses the current Home identity. Stop a multi-step write if settings closed.
  private assertCurrent(pending: typeof this.pending) {
    if (this.pending !== pending) throw new DOMException('Cancelled', 'AbortError');
  }

  forRelease(releaseId: string) {
    return [...this.pending.values()].find((entry) => entry.state.release_id === releaseId)?.state;
  }

  private remember(state: HomeConnectorEnableState, reauthorization?: ChatReauthorizationIntent) {
    this.pending.set(state.id, { state, polls: 0, reauthorization });
    localStorage.setItem(pendingKey(state.id), state.id);
  }

  private finish(id: string, state?: HomeConnectorEnableState) {
    if (state && state.id !== id) return;
    this.pending.delete(id);
    this.finished.add(id);
    localStorage.removeItem(pendingKey(id));
    if (state) this.onTerminal?.(state);
  }

  async restore() {
    const { api, resources, pending } = this;
    const ids = Object.keys(localStorage).filter((key) => key.startsWith(storagePrefix));
    await Promise.all(
      ids.map(async (key) => {
        const id = localStorage.getItem(key);
        if (!id || pending.has(id) || this.finished.has(id)) return;
        try {
          const reauthorization = [...this.chatIntents.values()].find(
            (attempt) => attempt.id === id,
          );
          const state =
            reauthorization && resources
              ? await resources.request<HomeConnectorEnableState>(
                  reauthorization.context,
                  '/v1/me/kit-connector-enables/' + encodeURIComponent(id),
                )
              : await api.state(id);
          if (
            state.id !== id ||
            this.pending !== pending ||
            pending.has(id) ||
            this.finished.has(id)
          )
            return;
          if (reauthorization && !matchesReauthorizationIntent(state, id, reauthorization.action))
            return;
          if (pendingStatuses.includes(state.status)) this.remember(state, reauthorization);
          else this.finish(id, state);
          if (key !== pendingKey(id)) localStorage.removeItem(key);
        } catch {
          /* Keep the intent for the next focus/retry after a network failure. */
        }
      }),
    );
  }

  reconcile(releaseId: string, accounts: HomeConnectorAccount[]) {
    // Home is authoritative even when this device has no saved intent.
    for (const account of accounts)
      if (
        account.enable_id &&
        !this.pending.has(account.enable_id) &&
        !this.finished.has(account.enable_id)
      ) {
        const state: HomeConnectorEnableState = {
          id: account.enable_id,
          release_id: releaseId,
          connection_id: account.id,
          installation_id: null,
          status: 'awaiting_account',
        };
        this.remember(state);
      }
  }

  async confirm(
    id: string,
    values: Record<string, string>,
    adopt: boolean,
    reauthorization?: ChatReauthorizationTarget,
  ) {
    const { api, resources, pending } = this;
    if (reauthorization && !resources) throw new Error(t('homeAuthorizationServiceUnavailable'));
    const next =
      reauthorization && resources
        ? await resources.request<HomeConnectorEnableState>(
            reauthorization.context,
            '/v1/me/kit-connector-enables/' + encodeURIComponent(id) + '/confirm',
            'POST',
            { adopt },
          )
        : await api.confirm(id, { adopt, values });
    this.assertCurrent(pending);
    const authorizedIntent = reauthorization && {
      id,
      context: reauthorization.context,
      action: reauthorization.action,
    };
    if (reauthorization && authorizedIntent) {
      if (!matchesReauthorizationIntent(next, id, reauthorization.action))
        throw new Error(t('accountMismatch'));
      this.chatIntents.set(reauthorization.key, authorizedIntent);
    }
    if (pendingStatuses.includes(next.status)) this.remember(next, authorizedIntent);
    else this.finish(id, next);
    return next;
  }

  async resume(releaseId: string) {
    const waiting = this.forRelease(releaseId);
    if (!waiting) return;
    const current = await this.api.state(waiting.id);
    const entry = this.pending.get(waiting.id);
    if (entry?.state !== waiting) return;
    if (!pendingStatuses.includes(current.status)) {
      this.finish(waiting.id, current);
      return;
    }
    current.authorization_url ||= waiting.authorization_url;
    entry.state = current;
    entry.polls = 0;
    return current;
  }

  async cancel(id: string) {
    const { api, pending } = this;
    await this.syncing;
    this.assertCurrent(pending);
    const current = await api.state(id);
    this.assertCurrent(pending);
    if (current.installation_id) throw new Error(t('installationStarted'));
    const cancelled = current.status === 'cancelled' ? current : await api.cancel(id);
    this.assertCurrent(pending);
    this.finish(id, cancelled);
    return cancelled;
  }

  resetPolls() {
    for (const entry of this.pending.values()) entry.polls = 0;
  }

  synchronize(
    force: boolean,
    onState: (state: HomeConnectorEnableState, reauthorized: boolean) => void,
    onError: (releaseId: string, error: unknown) => void,
  ) {
    const { api, resources } = this;
    if (this.syncing) return this.syncing;
    this.syncing = (async () => {
      let changed = false;
      for (const [id, entry] of this.pending) {
        if (!force && entry.polls >= 45) continue;
        entry.polls++;
        let next: HomeConnectorEnableState;
        try {
          const advance =
            !entry.state.installation_id ||
            (entry.reauthorization && entry.state.status === 'awaiting_account');
          if (entry.reauthorization && resources) {
            const path = '/v1/me/kit-connector-enables/' + encodeURIComponent(id);
            next = await resources.request<HomeConnectorEnableState>(
              entry.reauthorization.context,
              advance ? path + '/advance' : path,
              advance ? 'POST' : 'GET',
            );
            if (!matchesReauthorizationIntent(next, id, entry.reauthorization.action))
              throw new Error(t('accountMismatch'));
          } else {
            next = advance ? await api.advance(id) : await api.state(id);
          }
        } catch (e) {
          if (this.pending.get(id) === entry) onError(entry.state.release_id, e);
          continue; // One failed authorization must not block other applications.
        }
        if (
          this.pending.get(id) !== entry ||
          next.id !== id ||
          next.release_id !== entry.state.release_id
        )
          continue;
        if (
          next.status !== entry.state.status ||
          next.connection_id !== entry.state.connection_id ||
          next.installation_id !== entry.state.installation_id
        )
          changed = true;
        next.authorization_url ||= entry.state.authorization_url;
        entry.state = next;
        if (!pendingStatuses.includes(next.status)) {
          this.finish(id, next);
          changed = true;
        }
        onState(next, Boolean(entry.reauthorization));
      }
      return changed;
    })().finally(() => {
      this.syncing = undefined;
    });
    return this.syncing;
  }

  async restoreConnection(installationId: string) {
    const { api, pending } = this;
    await this.syncing;
    this.assertCurrent(pending);
    const [installation, access] = await Promise.all([
      api.installation(installationId),
      api.beingAccess(installationId),
    ]);
    this.assertCurrent(pending);
    if (installation.desired_state === 'disabled') {
      const key = `enable:${installationId}`;
      const operation = this.lifecycleRequests.get(key) || {
        id: crypto.randomUUID(),
        revision: installation.revision,
      };
      this.lifecycleRequests.set(key, operation);
      const result = await api.lifecycle(
        installationId,
        'enable',
        operation.revision,
        operation.id,
      );
      this.assertCurrent(pending);
      if (!result.accepted) {
        this.lifecycleRequests.delete(key);
        throw new Error(result.message);
      }
      this.lifecycleRequests.delete(key);
    }
    if (!access.enabled) await api.setBeingAccess(installationId, true, access.revision);
  }

  // Used by whole-app disconnect, single-account removal and fresh reconnect.
  async removeAccounts(releaseId: string, accounts: HomeConnectorAccount[]) {
    const { api, pending } = this;
    const remaining = this.removals.get(releaseId) || new Map<string, HomeConnectorAccount>();
    this.removals.set(releaseId, remaining);
    for (const account of accounts) remaining.set(account.id, account);
    await this.syncing;
    this.assertCurrent(pending);
    for (const account of accounts) {
      for (const id of account.installation_ids) {
        const saved = this.lifecycleRequests.get(id);
        const installation = await api.installation(id);
        this.assertCurrent(pending);
        if (installation.desired_state !== 'removed' || saved) {
          const operation = saved || { id: crypto.randomUUID(), revision: installation.revision };
          this.lifecycleRequests.set(id, operation);
          const result = await api.lifecycle(id, 'uninstall', operation.revision, operation.id);
          this.assertCurrent(pending);
          if (!result.accepted) {
            this.lifecycleRequests.delete(id);
            throw new Error(result.message);
          }
          const latest = await api.installation(id);
          this.assertCurrent(pending);
          if (latest.desired_state !== 'removed') throw new Error(t('disconnectUnconfirmed'));
          this.lifecycleRequests.delete(id);
        }
      }
      await api.removeAccount(releaseId, account.id);
      this.assertCurrent(pending);
      remaining.delete(account.id);
      for (const [id, entry] of this.pending)
        if (
          entry.state.release_id === releaseId &&
          (entry.state.connection_id === account.id ||
            id === account.enable_id ||
            (account.status === 'unknown' && !entry.state.installation_id))
        ) {
          this.finish(id);
        }
    }
  }

  async removeReplacedAccount(
    context: ConnectorContext,
    releaseId: string,
    old: HomeConnectorAccount,
    current: () => boolean,
  ) {
    const { resources } = this;
    if (!resources) throw new Error(t('updateTheAppToConnectBy'));
    for (const id of old.installation_ids) {
      if (!current()) return;
      const path = `/v1/me/kit-installations/${encodeURIComponent(id)}`;
      const installation = await resources.request<HomeConnectorInstallation>(context, path);
      if (!current()) return;
      if (installation.desired_state !== 'removed') {
        const operation = this.lifecycleRequests.get(id) || {
          id: crypto.randomUUID(),
          revision: installation.revision,
        };
        this.lifecycleRequests.set(id, operation);
        await resources
          .request(context, path + '/actions', 'POST', {
            action: 'uninstall',
            expected_revision: operation.revision,
            request_id: operation.id,
          })
          .catch((error) => {
            // A revision conflict rejects this operation. A lost response may have committed it.
            if (error?.status === 409 && error.code !== 'home_session_changed')
              this.lifecycleRequests.delete(id);
            throw error;
          });
        let removed = false;
        for (let attempt = 0; attempt < 8; attempt++) {
          if (!current()) return;
          if (
            (await resources.request<HomeConnectorInstallation>(context, path)).desired_state ===
            'removed'
          ) {
            removed = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 1500));
        }
        if (!removed) throw new Error(t('newAccountConnectedRefreshAndRemove'));
      }
      this.lifecycleRequests.delete(id);
    }
    if (!current()) return;
    await resources.request(
      context,
      `/v1/me/kit-releases/${encodeURIComponent(releaseId)}/connector-accounts/${encodeURIComponent(old.id)}/remove`,
      'POST',
    );
  }
}
