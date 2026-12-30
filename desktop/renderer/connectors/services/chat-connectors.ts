import { t } from '../../locales/home';
import type { FeishuBot } from '../../../shared/home/feishu';
import { feishuEntry, isFeishuBotKit, type FeishuEntry } from '../models/catalog';
import { feishuStatus } from '../models/feishu';
import {
  feishuBotSettings,
  connectorToolScope,
  type ChatConnectorBatchItem,
  type ChatConnectorBatchResult,
  type ChatConnectorIconEntry,
  type ChatConnectorAction,
  type ChatConnectorCardState,
  type ChatConnectorOperation,
  type ChatConnectorReauthorization,
} from '../../../shared/chat/connectors';
import {
  matchesHomeHeart,
  resolveHomeResource,
  type HomeAppDetail,
  type HomeConnectorBeingAccess,
  type HomeConnectorDetail,
  type HomeConnectorEnableState,
  type HomeConnectorEnableAll,
  type HomeConnectorInstallation,
  type HomeConnectorTool,
  type HomeHeart,
} from '../../../shared/home/api';
import { homeConnectorResources } from '../../shared/services/home-connector-resources';
import type { AppModel } from '../../app/models/app';
import type { ConnectorContext, ConnectorResources } from '../../../shared/home/connectors';

export type BrowserConnectorClient = Pick<AppModel, 'chatReauthorizationIntents'> & {
  installedStatus: (
    release: string,
    detail: HomeConnectorDetail,
    readyIds: string[],
  ) => Pick<ChatConnectorCardState, 'status' | 'reconnect'>;
  canConnect: (release: string, detail: HomeConnectorDetail) => boolean;
  verifyPortalBeing?: () => Promise<boolean>;
  resources: ConnectorResources;
  connection: { endpoint: string; being: string };
};
export type ConnectorClient = AppModel | BrowserConnectorClient;

const devConfirmations = new WeakMap<
  ConnectorClient,
  Map<string, NonNullable<ChatConnectorCardState['toolBinding']>>
>();

const iconCatalogs = new WeakMap<
  ConnectorClient,
  { scope: string; entries: Promise<ChatConnectorIconEntry[]> }
>();
const pendingCardReads = new WeakMap<ConnectorClient, Map<string, Promise<unknown>>>();

export async function chatConnectorIcons(app: ConnectorClient): Promise<ChatConnectorIconEntry[]> {
  if ('resources' in app) return [];
  const home = app.api.home;
  const catalog = home?.connectors;
  if (!catalog) return [];
  const state = await home.state();
  if (!state.authenticated) return [];
  const scope = JSON.stringify([state.accountId, state.sessionVersion, state.contextVersion]);
  const cached = iconCatalogs.get(app);
  if (cached?.scope === scope) return cached.entries;
  const entries = (async () => {
    const icons: ChatConnectorIconEntry[] = [];
    let after: string | undefined;
    do {
      const page = await catalog.catalog({ after });
      for (const item of page.items) {
        icons.push({
          releaseId: item.release_id,
          name: item.name,
          iconURL: item.icon_url ?? undefined,
          description: item.description,
        });
      }
      after = page.next_after ?? undefined;
    } while (after && iconCatalogs.get(app)?.scope === scope);
    return icons;
  })();
  iconCatalogs.set(app, { scope, entries });
  void entries.catch(() => {
    if (iconCatalogs.get(app)?.entries === entries) iconCatalogs.delete(app);
  });
  return entries;
}

export function reauthorizationKey(
  context: ConnectorContext,
  action: ChatConnectorReauthorization,
) {
  return JSON.stringify([context.session, context.endpoint, context.account, action.reference]);
}

export function matchesReauthorizationIntent(
  state: HomeConnectorEnableState,
  id: string,
  action: ChatConnectorReauthorization,
) {
  return (
    state.id === id &&
    state.release_id === action.releaseId &&
    (state.connection_id === action.connectionId ||
      (state.connection_id === null && state.status !== 'ready'))
  );
}

async function connectorContext(app: ConnectorClient, current: () => boolean) {
  const browser = 'resources' in app;
  const settings = browser ? app.connection : app.snapshot?.settings;
  const home = browser ? undefined : app.homeState;
  const access = browser ? undefined : app.api.home?.connectorResources;
  if (!browser && !app.snapshot?.settings?.hasToken && home?.desktopAccess !== 'home') return null;
  const resources = browser ? app.resources : access && homeConnectorResources(access);
  if (!resources) return null;
  const context = await resources.context();
  const homeChat = home?.desktopAccess === 'home';
  if (
    !context.account ||
    !current() ||
    (homeChat
      ? context.account !== home.accountId || context.session !== home.sessionVersion
      : context.endpoint !== settings?.endpoint)
  )
    return null;
  return { resources, context, homeChat, home, settings };
}

export async function chatConnectorHome(app: ConnectorClient, current: () => boolean) {
  const client = await connectorContext(app, current);
  if (!client || !current()) return null;
  const { resources, context, homeChat, home, settings } = client;
  const reads = pendingCardReads.get(app) ?? new Map<string, Promise<unknown>>();
  pendingCardReads.set(app, reads);
  const get = <T>(path: string): Promise<T> => {
    const key = JSON.stringify([context.account, context.session, context.endpoint, path]);
    const pending = reads.get(key);
    if (pending) return pending as Promise<T>;
    const request = resources
      .request<T>(context, '/v1/me/' + path)
      .finally(() => reads.delete(key));
    reads.set(key, request);
    return request;
  };
  // Portal endpoints identify an account and Being, not the underlying Heart origin.
  if ('resources' in app && app.verifyPortalBeing) {
    if (!(await app.verifyPortalBeing()) || !current()) return null;
    return { resources, context, get };
  }
  const heart = await get<HomeHeart>('heart');
  const matchingBeing = homeChat
    ? heart.configured && !heart.conflicted && !!home?.chatBeingId
    : matchesHomeHeart(settings ?? null, heart);
  if (!matchingBeing || !current()) return null;

  return { resources, context, get, beingId: heart.heart_being_id };
}

// An available card authorizes navigation only. The detail reads the live Bot
// before offering any action. Never wait for a second pair of GETs to navigate.
const botDestinations = new WeakMap<
  AppModel,
  {
    scope: string;
    releaseId: string;
    entry: FeishuEntry;
    card: ChatConnectorCardState;
  }
>();

function botScope(app: AppModel, context: ConnectorContext) {
  const home = app.homeState;
  return JSON.stringify([
    context.account,
    context.session,
    context.endpoint,
    home?.contextVersion,
    home?.desktopAccess,
    home?.chatBeingId,
    app.snapshot?.settings?.being,
  ]);
}

export async function runChatConnectorAction(
  app: ConnectorClient,
  action: ChatConnectorAction,
  operation: ChatConnectorOperation,
  current: () => boolean,
): Promise<ChatConnectorCardState | null> {
  if (operation === 'connect' && action.kind === 'connect' && 'openAppSettings' in app) {
    const destination = botDestinations.get(app);
    if (destination && destination.releaseId === action.releaseId) {
      const client = await connectorContext(app, current);
      const latest = botDestinations.get(app);
      if (
        !client ||
        !current() ||
        latest?.releaseId !== action.releaseId ||
        latest.scope !== destination.scope ||
        latest.entry.expectedBeingId !== destination.entry.expectedBeingId ||
        latest.scope !== botScope(app, client.context)
      )
        return null;
      app.openAppSettings(latest.entry);
      return latest.card;
    }
  }
  const home = await chatConnectorHome(app, current);
  if (!home) return null;
  return resolveChatConnectorAction(app, action, operation, current, home);
}

async function resolveChatConnectorAction(
  app: ConnectorClient,
  action: ChatConnectorAction,
  operation: ChatConnectorOperation,
  current: () => boolean,
  { context, get, beingId }: NonNullable<Awaited<ReturnType<typeof chatConnectorHome>>>,
): Promise<ChatConnectorCardState | null> {
  async function botCard(iconURL?: string): Promise<ChatConnectorCardState | null> {
    if (!('openAppSettings' in app) || !beingId || !current()) return null;
    const bot = await get<FeishuBot>('feishu-bot');
    if (!bot || bot.being_id !== beingId || !current()) return null;
    const reconnect = bot.state === 'not_connected' && bot.previously_connected === true;
    const description = reconnect
      ? t('fsReconnectHint')
      : bot.state === 'not_connected'
        ? t('feishuIntro')
        : feishuStatus(bot.state);
    const name = t('feishuName');
    const ready = bot.state === 'connected';
    const card: ChatConnectorCardState = {
      name,
      description,
      iconURL,
      botReconnect: reconnect,
      status: ready ? 'ready' : 'available',
    };
    if (ready) botDestinations.delete(app);
    else if (action.kind === 'connect') {
      const entry = feishuEntry([], name, description, bot.state !== 'not_connected');
      entry.expectedBeingId = beingId;
      entry.icon_url = iconURL ?? null;
      if (operation === 'read') {
        botDestinations.set(app, {
          scope: botScope(app, context),
          releaseId: action.releaseId,
          entry,
          card,
        });
      } else if (operation === 'connect') app.openAppSettings(entry);
    }
    return card;
  }
  if (action.kind === 'connect' && action.releaseId === feishuBotSettings) return botCard();
  if (action.kind === 'connect' || action.kind === 'reauthorize') {
    const detail = await get<HomeAppDetail>('app-catalog/' + action.releaseId);
    if (
      detail.kind !== 'cloud_connector' ||
      detail.app.release_id !== action.releaseId ||
      detail.app.availability !== 'listed'
    )
      return null;
    const icon = detail.app.icon_url || detail.connector.icon_url;
    const catalogEntry = (await chatConnectorIcons(app).catch(() => [])).find(
      (entry) => entry.releaseId === action.releaseId,
    );
    const iconURL = catalogEntry?.iconURL ?? (icon ? resolveHomeResource(icon).href : undefined);
    const description = detail.app.description?.trim() || catalogEntry?.description || '';
    const card = {
      releaseId: action.releaseId,
      name: detail.app.name,
      description,
      appDescription: description,
      iconURL,
    };
    if (action.kind === 'reauthorize') {
      const account = detail.connector.accounts.find((item) => item.id === action.connectionId);
      if (
        account?.auth_type !== 'oauth2' ||
        account.grant_revoked ||
        !account.installation_ids.some((id) => detail.app.installation_ids.includes(id))
      )
        return null;
      const reauthorizationCard = { ...card, accountName: account.display_name || undefined };
      const key = reauthorizationKey(context, action);
      const intent = app.chatReauthorizationIntents.get(key);
      if (intent) {
        const state = await get<HomeConnectorEnableState>(
          'kit-connector-enables/' + encodeURIComponent(intent.id),
        );
        if (!matchesReauthorizationIntent(state, intent.id, action)) return null;
        if (state.status === 'ready') return { ...reauthorizationCard, status: 'ready' };
        if (['awaiting_account', 'preparing', 'unknown'].includes(state.status))
          return { ...reauthorizationCard, status: 'connecting' };
        app.chatReauthorizationIntents.delete(key);
      }
      if (Date.parse(action.expires_at) <= Date.now())
        return { ...reauthorizationCard, status: 'expired' };
      if ('openAppSettings' in app && operation === 'reauthorize' && current()) {
        app.openAppSettings(
          { ...detail.app, icon_url: iconURL ?? null },
          { action, context, detail: detail.connector, key },
        );
        return { ...reauthorizationCard, status: 'connecting' };
      }
      return { ...reauthorizationCard, status: 'available' };
    }
    if ('openAppSettings' in app && isFeishuBotKit(detail.app)) return botCard(iconURL);
    if (detail.app.installation_ids.length) {
      const installations = await Promise.all(
        detail.app.installation_ids.map((id) =>
          get<HomeConnectorInstallation>('kit-installations/' + encodeURIComponent(id)),
        ),
      );
      const readyIds = detail.app.installation_ids.filter((_, index) => {
        const item = installations[index];
        return item.status === 'ready' && item.desired_state === 'enabled';
      });
      if ('resources' in app && readyIds.length)
        return { ...card, ...app.installedStatus(action.releaseId, detail.connector, readyIds) };
      return { ...card, status: readyIds.length ? 'ready' : 'connecting' };
    }
    if (
      !detail.connector.methods.length &&
      !detail.connector.pairing &&
      !detail.connector.accounts.some((account) => account.usable)
    )
      return null;
    if ('resources' in app && !app.canConnect(action.releaseId, detail.connector))
      return { ...card, status: 'connecting' };
    if ('openAppSettings' in app && operation === 'connect' && current()) {
      app.openAppSettings({ ...detail.app, icon_url: iconURL ?? null });
      return { ...card, status: 'connecting' };
    }
    return { ...card, status: 'available' };
  }

  const lookup = action.kind === 'dev_feishu_tool_lookup' ? action : undefined;
  const staleCard = () =>
    lookup
      ? null
      : {
          name: action.kind === 'connector_tool_enablement' ? action.export : t('toolPermissions'),
          description: '',
          status:
            Date.parse(action.expires_at) <= Date.now()
              ? ('expired' as const)
              : ('changed' as const),
        };
  const confirmations = lookup ? (devConfirmations.get(app) ?? new Map()) : undefined;
  const confirmationKey = lookup
    ? JSON.stringify([context.account, context.session, context.endpoint, lookup.request_id])
    : '';
  if (lookup && confirmations) {
    if (Date.parse(lookup.expires_at) <= Date.now()) return null;
    for (const [key, binding] of confirmations)
      if (Date.parse(binding.expires_at) <= Date.now()) confirmations.delete(key);
    devConfirmations.set(app, confirmations);
  }
  const confirmedBinding = confirmations?.get(confirmationKey);
  const root = 'kit-installations/' + action.installation_id;
  const [installation, beingAccess, tools] = await Promise.all([
    get<HomeConnectorInstallation>(root),
    get<HomeConnectorBeingAccess>(root + '/being-access'),
    get<HomeConnectorTool[]>(root + '/connector-tools'),
  ]);
  if (
    installation.status !== 'ready' ||
    installation.desired_state !== 'enabled' ||
    !beingAccess.enabled
  )
    return staleCard();
  const authorized = tools.filter((item) => item.account_authorized);
  let tool: HomeConnectorTool | undefined;
  if (action.kind === 'connector_tool_enablement_ref') {
    const matches = await Promise.all(
      authorized.map(async (item) => {
        const input = JSON.stringify([
          beingAccess.being_profile_id,
          action.installation_id,
          item.component_id,
          item.connection_id,
          item.export,
          item.revision,
          item.contract_digest,
        ]);
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
        const prefix = Array.from(new Uint8Array(digest, 0, 16), (byte) =>
          byte.toString(16).padStart(2, '0'),
        ).join('');
        return prefix === action.bindingDigest ? item : undefined;
      }),
    );
    const matching = matches.filter((item) => item !== undefined);
    if (matching.length === 1) tool = matching[0];
  } else if (action.kind === 'dev_feishu_tool_lookup') {
    const matches = tools.filter(
      (item) =>
        item.export === action.export &&
        (!action.component_id ||
          (item.component_id === action.component_id &&
            item.connection_id === action.connection_id)),
    );
    if (matches.length === 1 && matches[0].account_authorized && !matches[0].enabled)
      tool = matches[0];
  } else {
    if (beingAccess.being_profile_id !== action.being_profile_id) return staleCard();
    tool = authorized.find(
      (item) =>
        item.component_id === action.component_id &&
        item.connection_id === action.connection_id &&
        item.export === action.export &&
        item.contract_digest === action.contract_digest,
    );
  }
  if (!tool) return staleCard();
  const releaseId = encodeURIComponent(installation.root_release_id);
  const [connector, listing] = await Promise.all([
    get<HomeConnectorDetail>('kit-releases/' + releaseId + '/connector'),
    get<HomeAppDetail>('app-catalog/' + releaseId).catch(() => undefined),
  ]);
  const appInfo =
    listing?.kind === 'cloud_connector' && listing.app.release_id === installation.root_release_id
      ? listing.app
      : undefined;
  const icon = appInfo?.icon_url || connector.icon_url;
  const catalogEntry = (await chatConnectorIcons(app).catch(() => [])).find(
    (entry) => entry.releaseId === installation.root_release_id,
  );
  const iconURL = catalogEntry?.iconURL ?? (icon ? resolveHomeResource(icon).href : undefined);
  const account = connector.accounts.find((item) => item.id === tool.connection_id);
  if (
    !account?.usable ||
    account.grant_revoked ||
    !account.installation_ids.includes(action.installation_id)
  )
    return staleCard();

  if (lookup && confirmations) {
    if (
      !appInfo?.account_providers.includes('feishu') ||
      account.auth_type !== 'oauth2' ||
      Date.parse(lookup.expires_at) <= Date.now() ||
      !current()
    )
      return null;
    const binding: NonNullable<ChatConnectorCardState['toolBinding']> = {
      kind: 'connector_tool_enablement',
      version: 1,
      status: 'confirmation_required',
      request_id: lookup.request_id,
      installation_id: lookup.installation_id,
      expires_at: lookup.expires_at,
      being_profile_id: beingAccess.being_profile_id,
      component_id: tool.component_id,
      connection_id: tool.connection_id,
      export: tool.export,
      contract_digest: tool.contract_digest,
      expected_revision: tool.revision,
    };
    if (
      confirmedBinding &&
      (confirmedBinding.being_profile_id !== binding.being_profile_id ||
        confirmedBinding.installation_id !== binding.installation_id ||
        confirmedBinding.component_id !== binding.component_id ||
        confirmedBinding.connection_id !== binding.connection_id ||
        confirmedBinding.export !== binding.export ||
        confirmedBinding.contract_digest !== binding.contract_digest ||
        confirmedBinding.expected_revision !== binding.expected_revision ||
        confirmedBinding.expires_at !== binding.expires_at)
    )
      return null;
    if (operation === 'read' && !confirmedBinding) confirmations.set(confirmationKey, binding);
  }
  const skill = connector.skills.find((item) => item.export === tool.export);
  const toolBinding: NonNullable<ChatConnectorCardState['toolBinding']> = {
    kind: 'connector_tool_enablement',
    version: 1,
    status: 'confirmation_required',
    installation_id: action.installation_id,
    request_id: action.request_id,
    expires_at: action.expires_at,
    being_profile_id: beingAccess.being_profile_id,
    component_id: tool.component_id,
    connection_id: tool.connection_id,
    export: tool.export,
    contract_digest: tool.contract_digest,
    expected_revision: tool.revision,
  };
  const card = {
    releaseId: installation.root_release_id,
    name: skill?.name || tool.action || tool.export,
    description: tool.description || skill?.description || '',
    appName: appInfo?.name || connector.name,
    appDescription: appInfo?.description?.trim() || catalogEntry?.description,
    iconURL,
    accountName: account.display_name || undefined,
    writes: !tool.read_only,
    toolBinding,
  };
  if (tool.enabled) return { ...card, status: tool.available ? 'ready' : 'unavailable' };
  if (Date.parse(action.expires_at) <= Date.now()) return { ...card, status: 'expired' };
  if (action.kind === 'connector_tool_enablement' && tool.revision !== action.expected_revision)
    return { ...card, status: 'changed' };
  return current() ? { ...card, status: 'available' } : null;
}

/** One Home transaction for the selected tools of one installation and account. */
export async function enableChatConnectorBatch(
  app: ConnectorClient,
  items: ChatConnectorBatchItem[],
  current: () => boolean,
): Promise<ChatConnectorBatchResult> {
  const rejected = { rejected: true } as const;
  const home = await chatConnectorHome(app, current);
  if (!home) return rejected;
  const scope = connectorToolScope(items[0].binding);
  const snapshots = new Map<string, Promise<unknown>>();
  const readHome = {
    ...home,
    get<T>(path: string) {
      const cached = snapshots.get(path);
      if (cached) return cached as Promise<T>;
      const request = home.get<T>(path);
      snapshots.set(path, request);
      return request;
    },
  };
  const verified = await Promise.all(
    items.map(async ({ action, binding }) => {
      if (connectorToolScope(binding) !== scope || Date.parse(binding.expires_at) <= Date.now())
        return;
      if (action.kind === 'dev_feishu_tool_lookup') {
        const { account, session, endpoint } = home.context;
        const key = JSON.stringify([account, session, endpoint, action.request_id]);
        if (!devConfirmations.get(app)?.has(key)) return;
      }
      const card = await resolveChatConnectorAction(app, action, 'read', current, readHome);
      const next = card?.toolBinding;
      if (
        card?.status !== 'available' ||
        !next ||
        connectorToolScope(next) !== scope ||
        next.request_id !== binding.request_id ||
        next.component_id !== binding.component_id ||
        next.export !== binding.export ||
        next.contract_digest !== binding.contract_digest ||
        next.expected_revision !== binding.expected_revision ||
        next.expires_at !== binding.expires_at
      )
        return;
      return {
        component_id: next.component_id,
        connection_id: next.connection_id,
        export: next.export,
        contract_digest: next.contract_digest,
        request_id: next.request_id,
        expected_revision: next.expected_revision,
        being_profile_id: next.being_profile_id,
        enabled: true as const,
        confirm_write: !!card.writes,
      };
    }),
  );
  const tools = verified.filter((item) => item !== undefined);
  if (
    tools.length !== items.length ||
    !current() ||
    items.some((item) => Date.parse(item.binding.expires_at) <= Date.now())
  )
    return rejected;
  const uniqueTools = new Map(
    tools.map((tool) => [JSON.stringify([tool.component_id, tool.export]), tool]),
  );
  const input: HomeConnectorEnableAll = { tools: [...uniqueTools.values()] };
  const path =
    '/v1/me/kit-installations/' + items[0].binding.installation_id + '/connector-tools/enable-all';
  const updated = await home.resources.request<HomeConnectorTool[]>(
    home.context,
    path,
    'POST',
    input,
  );
  const statuses = tools.map((tool) => {
    const result = updated.find(
      (item) =>
        item.connection_id === tool.connection_id &&
        item.component_id === tool.component_id &&
        item.export === tool.export,
    );
    return result?.enabled
      ? result.available
        ? ('ready' as const)
        : ('unavailable' as const)
      : undefined;
  });
  return statuses.every((status) => status !== undefined)
    ? { statuses: statuses.filter((status) => status !== undefined) }
    : rejected;
}
