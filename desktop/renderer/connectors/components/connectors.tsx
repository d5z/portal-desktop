import { t } from '../../locales/home';
import { t as commonText } from '../../shared/locales/common';
import useMemoizedFn from 'ahooks/es/useMemoizedFn';
import { Dialog } from '../../shared/components/dialog';
import { homeConnectorResources } from '../../shared/services/home-connector-resources';
import { WeixinPairing } from './weixin-pairing';
import { WeixinAutoChannelSettingsCard } from './weixin-auto-channel';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type {
  HomeConnectorAccount,
  HomeConnectorAPI,
  HomeConnectorCatalogItem,
  HomeConnectorDetail,
  HomeConnectorEnableState,
  HomeConnectorPreview,
  HomeLocalKitDetail,
} from '../../../shared/home/api';
import type { LocalKit } from '../../../shared/host/tools';
import type { AppModel, ChatReauthorizationTarget } from '../../app/models/app';
import { ConnectorSession } from '../runtime/connector-session';
import type { SettingsDetail } from '../../shared/components/settings-surface';
import { publicErrorMessage } from '../../../shared/errors';
import { ConnectorDetailView, LocalKitView } from './connector-detail';
import {
  accountInstallation,
  independentAccess,
  usableAccount,
  isLocalKit,
  isWeixinPreview,
  localKitDetail,
  linkedLocalKit,
  localKitFor,
  localSourceId,
} from '../models/catalog';
import { useConnectorCatalog } from '../hooks/use-connector-catalog';
import { useConnectorTools } from '../hooks/use-connector-tools';
import { LocalToolAccess, LocalToolGroups } from '../../town/components/local-tool-access';
import { ConnectorCatalog, ConnectorToolbar } from './connector-catalog';

type ConnectorSettingsProps = {
  model: AppModel;
  initialRuntime?: 'local' | 'cloud';
  onDetailChange?: (detail: SettingsDetail | null) => void;
};

export function ConnectorSettings(props: ConnectorSettingsProps) {
  const { model } = props;
  const api = model.api.home?.connectors;
  if (props.initialRuntime === 'local' && !api) return <LocalToolGroups town={model.town} />;
  if (!api) return <p className="field-help">{t('connectorDisabled')}</p>;
  return (
    <ConnectorManager
      key={JSON.stringify([
        model.homeState?.contextVersion,
        model.homeState?.sessionVersion,
        model.homeState?.beingProfileId,
        props.initialRuntime,
      ])}
      {...props}
      api={api}
    />
  );
}

function ConnectorManager({
  model,
  initialRuntime,
  onDetailChange,
  api,
}: ConnectorSettingsProps & { api: HomeConnectorAPI }) {
  const [session] = useState(() => {
    const access = model.api.home?.connectorResources;
    return new ConnectorSession(
      api,
      access && homeConnectorResources(access),
      model.chatReauthorizationIntents,
    );
  });
  const { resources } = session;
  const {
    authenticated,
    authenticating,
    catalogLoading,
    catalogError,
    catalogEnabled,
    localKitsReady,
    localKitsError,
    localKits,
    installations,
    installationsRef,
    selected,
    page,
    select,
    load,
    prepareBusy,
    installLocal,
    toolbar,
    list,
  } = useConnectorCatalog(
    model,
    api,
    () => {
      cancelToolConfirmation();
      setQRTarget(undefined);
    },
    initialRuntime,
  );
  const [localDirectory, setLocalDirectory] = useState<string>();
  const [pendingConnection, setPendingConnection] = useState<string>();
  const [detail, setDetail] = useState<HomeConnectorDetail>();
  const [localDetail, setLocalDetail] = useState<HomeLocalKitDetail>();
  const [accountId, setAccountId] = useState<string>();
  const [qrTarget, setQRTarget] = useState<{
    kit: HomeConnectorCatalogItem;
    account?: HomeConnectorAccount;
    preview?: HomeConnectorPreview;
  }>();
  const [preview, setPreview] = useState<HomeConnectorPreview>();
  const [flow, setFlow] = useState<HomeConnectorEnableState>();
  const [method, setMethod] = useState<string>();
  const [values, setValues] = useState<Record<string, string>>({});
  const [adopt, setAdopt] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [disconnectConfirmation, setDisconnectConfirmation] = useState<{
    kit: HomeConnectorCatalogItem;
    accounts: HomeConnectorAccount[];
    message: string;
  }>();
  const navigation = useRef(0);
  const reauthorizationPreview = useRef<
    { id: string; target: ChatReauthorizationTarget } | undefined
  >(undefined);
  const preferredAccounts = useRef(new Map<string, string>());
  const mutating = useRef(false);

  const activeAccount = detail?.accounts.find((account) => account.id === accountId);
  const activeInstallation = accountInstallation(activeAccount, installations);
  const activeInstallationId = activeInstallation?.id;
  const independent =
    !!activeAccount && !!detail && independentAccess(activeAccount, detail.accounts, installations);
  const {
    tools,
    toolBusy,
    beingAccess,
    savingAccess,
    toggleAccess,
    toolsLoading,
    toolsError,
    enablingAll,
    toolConfirmation,
    cancelToolConfirmation,
    resetTools,
    loadTools,
    toggleTool,
    enableAllTools,
  } = useConnectorTools({
    model,
    session,
    activeAccount,
    activeInstallation,
    independent,
    releaseId: selected?.release_id,
    navigation,
    setError,
    currentAccount: () => page.current && preferredAccounts.current.get(page.current.release_id),
  });

  const chooseAccount = (account?: HomeConnectorAccount) => {
    if (account?.id !== accountId) cancelToolConfirmation();
    setAccountId(account?.id);
    if (account && page.current) preferredAccounts.current.set(page.current.release_id, account.id);
  };

  const refreshDetail = async (releaseId: string, preferredAccount?: string) => {
    const request = navigation.current;
    if (page.current && isLocalKit(page.current)) {
      const result = await api.appDetail(releaseId);
      if (request !== navigation.current || page.current?.release_id !== releaseId) return;
      if (result.kind !== 'local_kit') throw new Error(t('appTypeChanged'));
      select(result.app);
      setLocalDetail(result.local_kit);
      setDetail(localKitDetail(result.app));
      return;
    }
    const result = await api.detail(releaseId);
    if (request !== navigation.current || page.current?.release_id !== releaseId) return;
    setDetail(result);
    const preferred =
      result.accounts.find((account) => account.id === preferredAccount) ||
      result.accounts.find(
        (account) =>
          account.usable &&
          account.installation_ids.some((id) =>
            installationsRef.current.some(
              (item) => item.id === id && item.desired_state !== 'removed',
            ),
          ),
      ) ||
      [...result.accounts].reverse().find((account) => account.installation_ids.length > 0) ||
      result.accounts.find((account) => account.usable) ||
      result.accounts[0];
    chooseAccount(preferred);
    session.reconcile(releaseId, result.accounts);
    return result;
  };

  const synchronize = (force = false) => {
    const request = navigation.current;
    return session.synchronize(
      force,
      (next, reauthorized) => {
        if (next.connection_id) preferredAccounts.current.set(next.release_id, next.connection_id);
        if (request !== navigation.current || page.current?.release_id !== next.release_id) return;
        if (next.status !== 'ready') {
          setFlow(next);
          return;
        }
        setFlow(undefined);
        setPreview((current) => (current?.id === next.id ? undefined : current));
        setError('');
        if (reauthorized && next.installation_id) void loadTools(next.installation_id, true);
      },
      (releaseId, error) => {
        if (request === navigation.current && page.current?.release_id === releaseId)
          setError(publicErrorMessage(error, t('couldntUpdateTheConnectionStatusTry')));
      },
    );
  };

  const poll = useMemoizedFn((force = false) => {
    if (mutating.current || qrTarget || savingAccess) return;
    void synchronize()
      .then(async (changed) => {
        const preparing = installationsRef.current.some(
          (item) =>
            item.root_release_id === page.current?.release_id &&
            item.desired_state === 'enabled' &&
            ['preparing', 'waiting_device', 'unknown'].includes(item.status),
        );
        if (!changed && !force && !preparing) return;
        await load();
        if (page.current) {
          await refreshDetail(
            page.current.release_id,
            preferredAccounts.current.get(page.current.release_id),
          );
          if (force && activeInstallationId) await loadTools(activeInstallationId, true);
        }
      })
      .catch((e) => setError(publicErrorMessage(e, t('couldntUpdateTheConnectionStatusTry'))));
  });
  const clearDetail = useEffectEvent(() => onDetailChange?.(null));
  useEffect(() => {
    void session.restore().then(() => poll());
    const timer = window.setInterval(() => poll(), 2500);
    const focus = () => {
      session.resetPolls();
      void session.restore().then(() => poll(true));
    };
    window.addEventListener('focus', focus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', focus);
      navigation.current += 1;
      session.clear();
      clearDetail();
    };
  }, [session, poll]);

  const back = () => {
    setLocalDirectory(undefined);
    resetTools();
    navigation.current++;
    setDisconnectConfirmation(undefined);
    setQRTarget(undefined);
    select();
    setDetail(undefined);
    setLocalDetail(undefined);
    setPreview(undefined);
    setFlow(undefined);
    setAccountId(undefined);
    setError('');
    setBusy(false);
    setPendingConnection(undefined);
    setValues({});
    onDetailChange?.(null);
    void load();
  };

  const enter = useMemoizedFn((kit: HomeConnectorCatalogItem) => {
    select(kit);
    onDetailChange?.({ id: kit.release_id, title: t('appDetails'), back });
  });

  const openKit = async (kit: HomeConnectorCatalogItem) => {
    const request = ++navigation.current;
    enter(kit);
    chooseAccount();
    setPendingConnection(undefined);
    setDetail(undefined);
    setLocalDetail(undefined);
    setPreview(undefined);
    setMethod(undefined);
    setAdopt(false);
    setValues({});
    setError('');
    setBusy(true);
    setFlow(session.forRelease(kit.release_id));
    try {
      const next = await refreshDetail(
        kit.release_id,
        preferredAccounts.current.get(kit.release_id),
      );
      if (!next || request !== navigation.current) return;
      const option = next.methods.length === 1 ? next.methods[0] : undefined;
      if (
        next.pairing !== 'weixin_qr' &&
        !next.accounts.length &&
        option &&
        option.method !== 'oauth2' &&
        !session.forRelease(kit.release_id)
      ) {
        setMethod(option.method);
        const intent = await api.preview(kit.release_id, { method: option.method });
        if (request === navigation.current) setPreview(intent);
      }
    } catch (e) {
      if (request === navigation.current) setError(publicErrorMessage(e, t('optionsUnavailable')));
    } finally {
      if (request === navigation.current) setBusy(false);
    }
  };

  const completeConnection = async (
    kit: HomeConnectorCatalogItem,
    intent: HomeConnectorPreview,
    confirmValues: Record<string, string>,
    confirmAdopt: boolean,
    request: number,
  ) => {
    // Keep the same preview available for an explicit retry if confirm loses its response.
    enter(kit);
    setPreview(intent);
    const reauthorization =
      reauthorizationPreview.current?.id === intent.id
        ? reauthorizationPreview.current.target
        : undefined;
    const next = await session.confirm(intent.id, confirmValues, confirmAdopt, reauthorization);
    if (reauthorization) reauthorizationPreview.current = undefined;
    const connectedAccountId = next.connection_id || reauthorization?.action.connectionId;
    if (connectedAccountId) preferredAccounts.current.set(next.release_id, connectedAccountId);
    if (request !== navigation.current) return;
    setValues({});
    setPreview(undefined);
    setFlow(next);
    try {
      // A catalog/detail read must not prevent the browser from opening OAuth.
      if (next.status !== 'ready' && next.authorization_url)
        await api.openAuthorization(next.authorization_url);
    } finally {
      await load();
      if (request === navigation.current) {
        await refreshDetail(kit.release_id, connectedAccountId);
        if (next.status === 'ready') {
          setFlow(undefined);
          if (reauthorization && next.installation_id) await loadTools(next.installation_id, true);
        }
      }
    }
  };

  const connect = useMemoizedFn(
    async (
      kit: HomeConnectorCatalogItem,
      account?: HomeConnectorAccount,
      chosenMethod?: string,
      forceWeixinQR = false,
      reauthorization?: ChatReauthorizationTarget,
    ) => {
      cancelToolConfirmation();
      const preparedQR =
        !account &&
        page.current?.release_id === kit.release_id &&
        preview &&
        isWeixinPreview(preview)
          ? preview
          : undefined;
      if (
        !reauthorization &&
        page.current?.release_id === kit.release_id &&
        (detail?.pairing === 'weixin_qr' || preparedQR || forceWeixinQR)
      ) {
        if (!resources) {
          setError(t('updateTheAppToConnectBy'));
          return;
        }
        ++navigation.current;
        setPreview(undefined);
        setFlow(undefined);
        setValues({});
        setError('');
        setQRTarget({ kit, account, preview: preparedQR });
        return;
      }
      const request = ++navigation.current;
      mutating.current = true;
      setPendingConnection(page.current ? undefined : kit.release_id);
      setFlow(undefined);
      setBusy(true);
      setError('');
      setPreview(undefined);
      setValues({});
      setAdopt(false);
      try {
        await session.syncing;
        const nextDetail = reauthorization?.detail ?? (await api.detail(kit.release_id));
        if (request !== navigation.current) return;
        setDetail(nextDetail);
        if (reauthorization) {
          if (!resources) throw new Error(t('homeAuthorizationServiceUnavailable'));
          const { action, context } = reauthorization;
          chooseAccount(nextDetail.accounts.find((item) => item.id === action.connectionId));
          setMethod(undefined);
          if (Date.parse(action.expires_at) <= Date.now())
            throw new Error(t('reauthorizationExpired'));
          const intent = await resources.request<HomeConnectorPreview>(
            context,
            '/v1/me/kit-releases/' + action.releaseId + '/connector-preview',
            'POST',
            { connection_id: action.connectionId, reauthorize: true },
          );
          if (request !== navigation.current) return;
          reauthorizationPreview.current = { id: intent.id, target: reauthorization };
          if (intent.requires_adoption) setPreview(intent);
          else await completeConnection(kit, intent, {}, false, request);
          return;
        }
        if (account) {
          const selectedAccountId = account.id;
          account = nextDetail.accounts.find((item) => item.id === selectedAccountId);
          if (!account) {
            await refreshDetail(kit.release_id);
            return;
          }
          chooseAccount(account);
        }
        if (nextDetail.pairing === 'weixin_qr') {
          if (!resources) throw new Error(t('updateTheAppToConnectBy'));
          enter(kit);
          setPreview(undefined);
          setQRTarget({ kit, account });
          return;
        }
        if (!account) {
          const current = await session.resume(kit.release_id);
          if (request !== navigation.current) return;
          if (current) {
            enter(kit);
            setFlow(current);
            try {
              if (current.authorization_url && current.status === 'awaiting_account')
                await api.openAuthorization(current.authorization_url);
            } finally {
              if (request === navigation.current)
                await refreshDetail(kit.release_id, current.connection_id || undefined);
            }
            return;
          }
        }
        const reuseAccount = account?.usable && !account.installation_ids.length;
        const nextMethod = reuseAccount
          ? undefined
          : chosenMethod ||
            nextDetail.methods.find((item) => item.method === 'oauth2')?.method ||
            nextDetail.methods.find((item) => item.method === account?.auth_type)?.method ||
            (nextDetail.methods.length === 1 ? nextDetail.methods[0].method : undefined);
        if (!reuseAccount && !nextMethod) {
          enter(kit);
          setDetail(nextDetail);
          setMethod('');
          return;
        }
        // Reconnect starts fresh authorization; Home consolidates verified identities.
        // Retire uninstalled/default attempts first so stale callbacks cannot revive them.
        if (account && !reuseAccount && !account.installation_ids.length) {
          await session.removeAccounts(kit.release_id, [account]);
          if (request !== navigation.current) return;
          await refreshDetail(kit.release_id);
          if (request !== navigation.current) return;
        }
        const input = reuseAccount ? { connection_id: account!.id } : { method: nextMethod };
        const nextPreview = await api.preview(kit.release_id, input);
        if (request !== navigation.current) return;
        if (nextMethod === 'custom_credential' && isWeixinPreview(nextPreview)) {
          if (!resources) throw new Error(t('updateTheAppToConnectBy'));
          enter(kit);
          setQRTarget({ kit, account, preview: nextPreview });
          return;
        }
        const fields = nextDetail.methods.find((item) => item.method === nextMethod)?.fields || [];
        setMethod(nextMethod);
        enter(kit);
        if (fields.length || nextPreview.requires_adoption) {
          await refreshDetail(kit.release_id, account?.id);
          if (request === navigation.current) setPreview(nextPreview);
        } else await completeConnection(kit, nextPreview, {}, false, request);
      } catch (e) {
        if (request === navigation.current)
          setError(
            publicErrorMessage(
              e,
              reauthorization
                ? t('couldntReauthorizeTheOriginalAccount')
                : t('couldntConnectTheApp'),
            ),
          );
      } finally {
        mutating.current = false;
        if (request === navigation.current) {
          setBusy(false);
          setPendingConnection(undefined);
        }
      }
    },
  );

  const chatTarget = model.chatConnectorTarget;
  useEffect(() => {
    if (!chatTarget || model.chatConnectorTarget !== chatTarget) return;
    const request = ++navigation.current;
    void session.restore().then(() => {
      if (request !== navigation.current || model.chatConnectorTarget !== chatTarget) return;
      model.chatConnectorTarget = undefined;
      enter(chatTarget.kit);
      void connect(chatTarget.kit, undefined, undefined, false, chatTarget.reauthorization);
    });
  }, [session, chatTarget, model, enter, connect]);

  const confirmConnection = async () => {
    if (!selected || !preview) return;
    const request = navigation.current;
    setError('');
    setBusy(true);
    mutating.current = true;
    try {
      await completeConnection(selected, preview, values, adopt, request);
    } catch (e) {
      if (request === navigation.current)
        setError(publicErrorMessage(e, t('couldntFinishConnecting')));
    } finally {
      mutating.current = false;
      if (request === navigation.current) setBusy(false);
    }
  };

  const advance = async () => {
    setError('');
    setBusy(true);
    const request = navigation.current;
    try {
      await synchronize(true);
      await load();
      if (request === navigation.current && page.current) {
        await refreshDetail(page.current.release_id, accountId);
        if (activeInstallationId) await loadTools(activeInstallationId, true);
      }
    } catch (e) {
      if (request === navigation.current)
        setError(publicErrorMessage(e, t('couldntUpdateTheConnectionStatusTry')));
    } finally {
      if (request === navigation.current) setBusy(false);
    }
  };

  const cancelAuthorization = async () => {
    if (!selected) return;
    const id = preview?.id || flow?.id;
    if (!id) return;
    const request = navigation.current;
    mutating.current = true;
    setBusy(true);
    setError('');
    try {
      const cancelled = await session.cancel(id);
      if (request !== navigation.current) return;
      setPreview(undefined);
      setValues({});
      setMethod(undefined);
      setAdopt(false);
      setFlow(cancelled);
    } catch (e) {
      if (request === navigation.current) setError(publicErrorMessage(e, t('cancelUnconfirmed')));
    } finally {
      if (request === navigation.current) {
        await load();
        try {
          await refreshDetail(selected.release_id, accountId);
        } catch {
          setError(t('couldntRefreshAccountStatusTryAgain'));
        }
        setBusy(false);
      }
      mutating.current = false;
    }
  };

  const openAuthorization = async () => {
    if (!flow?.authorization_url) return;
    setError('');
    try {
      await api.openAuthorization(flow.authorization_url);
    } catch (e) {
      setError(publicErrorMessage(e, t('openAuthorizationFailed')));
    }
  };

  const restoreConnection = async (installationId: string) => {
    const request = navigation.current;
    mutating.current = true;
    setBusy(true);
    setError('');
    try {
      await session.restoreConnection(installationId);
      if (request === navigation.current) setFlow(undefined);
    } catch (e) {
      if (request === navigation.current)
        setError(publicErrorMessage(e, t('authorizationUnconfirmed')));
    } finally {
      if (request === navigation.current) {
        await load();
        try {
          if (page.current) await refreshDetail(page.current.release_id, accountId);
          if (activeInstallationId) await loadTools(activeInstallationId, true);
        } catch {
          setError(t('couldntRefreshToolStatusTryAgain'));
        }
        setBusy(false);
      }
      mutating.current = false;
    }
  };

  const requestDisconnect = (kit: HomeConnectorCatalogItem, account?: HomeConnectorAccount) => {
    if (!detail) return;
    const remaining = session.removals.get(kit.release_id);
    const accounts = account
      ? [remaining?.get(account.id) || account]
      : [
          ...new Map([
            ...detail.accounts.map((item) => [item.id, item] as const),
            ...(remaining || []),
          ]).values(),
        ];
    if (!accounts.length) return;
    const message = account
      ? t('removeAccountConfirm', { value: account.display_name || 'default' })
      : t('disconnectAccounts', { length: accounts.length });
    cancelToolConfirmation();
    setDisconnectConfirmation({ kit, accounts, message });
  };

  const disconnect = async () => {
    if (!disconnectConfirmation) return;
    const { kit, accounts } = disconnectConfirmation;
    setDisconnectConfirmation(undefined);
    const request = ++navigation.current;
    mutating.current = true;
    setBusy(true);
    setError('');
    let submitted = false;
    try {
      await session.removeAccounts(kit.release_id, accounts);
      submitted = true;
    } catch (e) {
      if (request === navigation.current) setError(publicErrorMessage(e, t('partialDisconnect')));
    } finally {
      // Partial success must also be reconciled from Home before another action.
      if (request === navigation.current) {
        setFlow(undefined);
        setPreview(undefined);
        setValues({});
        const refreshed = await load();
        try {
          await refreshDetail(kit.release_id, accountId);
        } catch {
          setError(
            submitted ? t('disconnectAccountRefreshFailed') : t('partialDisconnectRefreshFailed'),
          );
        }
        if (!refreshed && submitted) setError(t('disconnectAppRefreshFailed'));
        setBusy(false);
      }
      mutating.current = false;
    }
  };

  const permission = selected && linkedLocalKit(selected, localKits);
  const localAccess = (kit?: LocalKit) =>
    kit && model.api.localToolPermissions && model.api.setLocalToolEnabled ? (
      <LocalToolAccess town={model.town} kit={kit} showTools />
    ) : null;
  const access = localAccess(permission);
  const localKit =
    selected &&
    (localKitFor(selected, localKits) ||
      (localDetail && localKits.find((item) => item.name === localDetail.install_manifest.name)));

  if (!authenticated && initialRuntime === 'local') return <LocalToolGroups town={model.town} />;
  if (!authenticated && catalogLoading && !authenticating)
    return <ConnectorLoading label={t('loadingApps')} />;
  if (!authenticated)
    return (
      <section className="connector-empty">
        <h3>{t('connectHomeToManageApps')}</h3>
        <p>{authenticating ? t('browserLoginRequired') : t('signInToHomeThenReturn')}</p>
        <div className="connector-action-row">
          <button
            className="primary"
            type="button"
            onClick={() => void model.homeAction(authenticating ? 'cancel-login' : 'login')}
          >
            {authenticating ? t('cancelSignIn') : t('signInToHome')}
          </button>
        </div>
        {catalogError && (
          <p className="form-error" role="alert">
            {catalogError}
          </p>
        )}
      </section>
    );

  if (localDirectory) {
    const installed = localKits.find((item) => item.directory === localDirectory);
    return (
      <section className="connector-settings" aria-label={t('apps')}>
        {installed ? (
          <LocalKitView
            kit={installed}
            localKit={installed}
            localKitsReady={localKitsReady}
            busy={prepareBusy}
            onDeleteLocal={(kit) => model.town.tools.requestDelete(kit)}
            access={localAccess(installed)}
          />
        ) : (
          <p role="status">{localKitsError || t('notInstalled')}</p>
        )}
      </section>
    );
  }

  const weixinSelected =
    detail?.pairing === 'weixin_qr' ||
    tools?.some(
      (tool) => tool.connection_id === accountId && tool.action.startsWith('weixin_bot.'),
    );
  const autoChannel = selected &&
    resources &&
    activeAccount &&
    activeInstallation &&
    weixinSelected &&
    !authenticating && (
      <WeixinAutoChannelSettingsCard
        key={JSON.stringify([activeAccount.id, activeInstallation.id, beingAccess?.enabled])}
        resources={resources}
        connectionId={activeAccount.id}
        installationId={activeInstallation.id}
        profileId={beingAccess?.being_profile_id}
        canEnable={
          usableAccount(activeAccount, activeInstallation) &&
          activeInstallation.status === 'ready' &&
          beingAccess?.enabled === true
        }
        busy={busy || savingAccess || Boolean(qrTarget)}
        onToolsChanged={() => void loadTools(activeInstallation.id, true)}
        onReconnect={() => void connect(selected, activeAccount, undefined, true)}
      />
    );
  const pairingPanel = qrTarget && resources && (
    <WeixinPairing
      key={`${qrTarget.kit.release_id}:${qrTarget.account?.id || 'new'}`}
      resources={resources}
      releaseId={qrTarget.kit.release_id}
      initialPreview={qrTarget.preview}
      onClose={() => setQRTarget(undefined)}
      onReady={async (next, context) => {
        const request = navigation.current;
        const currentContext = await resources.context();
        if (
          request !== navigation.current ||
          currentContext.session !== context.session ||
          currentContext.endpoint !== context.endpoint
        )
          return;
        const old = qrTarget.account;
        resetTools();
        if (next.connection_id) preferredAccounts.current.set(next.release_id, next.connection_id);
        if (old && old.id !== next.connection_id) {
          await session.removeReplacedAccount(
            context,
            next.release_id,
            old,
            () => request === navigation.current,
          );
        }
        const current = await resources.context();
        if (
          request !== navigation.current ||
          current.session !== context.session ||
          current.endpoint !== context.endpoint
        )
          return;
        setQRTarget(undefined);
        setPreview(undefined);
        setFlow(undefined);
        await load();
        if (request !== navigation.current) return;
        await refreshDetail(next.release_id, next.connection_id || undefined);
        if (request === navigation.current && next.installation_id)
          await loadTools(next.installation_id, true);
      }}
    />
  );

  return (
    <section
      className="connector-settings"
      aria-label={t('apps')}
      onKeyDown={(event) => {
        if (toolConfirmation && event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          cancelToolConfirmation();
        }
      }}
    >
      {toolConfirmation}
      <Dialog
        open={Boolean(disconnectConfirmation)}
        onClose={() => setDisconnectConfirmation(undefined)}
        className="utility-dialog"
        aria-labelledby="connector-disconnect-title"
        aria-describedby="connector-disconnect-description"
      >
        <h2 id="connector-disconnect-title">{t('confirmDisconnection')}</h2>
        <p id="connector-disconnect-description">{disconnectConfirmation?.message}</p>
        <div className="connector-action-row">
          <button type="button" autoFocus onClick={() => setDisconnectConfirmation(undefined)}>
            {commonText('cancel')}
          </button>
          <button type="button" className="primary" onClick={() => void disconnect()}>
            {t('confirmDisconnect')}
          </button>
        </div>
      </Dialog>
      {!selected && <ConnectorToolbar {...toolbar} />}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {catalogError && (
        <p className="form-error" role="alert">
          {catalogError}
        </p>
      )}
      {localKitsError && (!selected || localSourceId(selected)) && (
        <div className="connector-action-row">
          <p className="form-error" role="alert">
            {localKitsError}
          </p>
          <button type="button" onClick={() => void load()} disabled={catalogLoading}>
            {commonText('retry')}
          </button>
        </div>
      )}
      {!selected && catalogLoading && <ConnectorLoading label={t('loadingApps')} />}
      {selected && busy && (
        <ConnectorLoading label={detail ? t('processing') : t('loadingGroup')} />
      )}
      {selected ? (
        <>
          {!detail && (
            <div className="connector-detail-heading">
              <h3>{selected.name}</h3>
            </div>
          )}
          {!detail && !busy && (
            <button type="button" onClick={() => void openKit(selected)}>
              {commonText('retry')}
            </button>
          )}
          {pairingPanel}
          {(!isLocalKit(selected) || (!detail && !busy)) && access}
          {detail && (
            <ConnectorDetailView
              kit={selected}
              detail={detail}
              autoChannel={autoChannel}
              access={access}
              localKit={localKit}
              localDetail={localDetail}
              localKitsReady={localKitsReady}
              localKitsError={localKitsError}
              localInstallAvailable={
                catalogEnabled && selected.availability === 'listed' && Boolean(localDetail?.bundle)
              }
              localPreparing={prepareBusy}
              onInstallLocal={() => installLocal(selected)}
              onDeleteLocal={(localKit) => model.town.tools.requestDelete(localKit)}
              installations={installations}
              accountId={accountId}
              onAccount={(account) => {
                setQRTarget(undefined);
                chooseAccount(account);
              }}
              preview={preview}
              flow={flow}
              method={method}
              values={values}
              adopt={adopt}
              busy={busy || savingAccess || Boolean(qrTarget)}
              toolBusy={toolBusy}
              onToggleTool={toggleTool}
              onConnect={(account, method) => void connect(selected, account, method)}
              onValue={(name, value) => setValues((current) => ({ ...current, [name]: value }))}
              onAdopt={setAdopt}
              onConfirm={() => void confirmConnection()}
              onAdvance={() => void advance()}
              onCancel={() => void cancelAuthorization()}
              onOpenAuthorization={() => void openAuthorization()}
              beingAccess={beingAccess}
              beingName={model.beingDisplayName || 'Being'}
              independent={independent}
              onToggleAccess={toggleAccess}
              onRestoreConnection={restoreConnection}
              tools={tools}
              toolsLoading={toolsLoading}
              toolsError={toolsError}
              enablingAll={enablingAll}
              onEnableAll={enableAllTools}
              onLoadTools={loadTools}
              removalPending={Boolean(session.removals.get(selected.release_id)?.size)}
              onRemove={(account) => requestDisconnect(selected, account)}
              onDisconnect={() => requestDisconnect(selected)}
            />
          )}
        </>
      ) : (
        <ConnectorCatalog
          {...list}
          customTools={
            toolbar.runtimeFilter === 'local' && (
              <LocalToolAccess town={model.town} kind="custom" query={toolbar.query} />
            )
          }
          pendingConnection={pendingConnection}
          onOpen={openKit}
          onOpenLocal={(kit) => {
            setLocalDirectory(kit.directory);
            onDetailChange?.({ id: kit.directory, title: t('appDetails'), back });
          }}
          onConnect={connect}
        />
      )}
    </section>
  );
}

function ConnectorLoading({ label }: { label: string }) {
  return (
    <div className="connector-loading" role="status" aria-label={label}>
      <button
        className="connector-loading-button"
        type="button"
        aria-label={label}
        aria-busy="true"
        disabled
      >
        <span className="connector-loading-spinner" aria-hidden="true" />
      </button>
    </div>
  );
}
