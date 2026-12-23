import { t } from '../../locales/home';
import { t as commonText } from '../../shared/locales/common';
import useMemoizedFn from 'ahooks/es/useMemoizedFn';
import { useConfirmation } from '../../shared/components/confirmation-dialog';
import { useEffect, useRef, useState, type RefObject } from 'react';
import type { ConnectorSession } from '../runtime/connector-session';
import type { ConnectorContext } from '../../../shared/home/connectors';
import type { AppModel } from '../../app/models/app';
import type {
  HomeConnectorAccount,
  HomeConnectorBeingAccess,
  HomeConnectorEnableAll,
  HomeConnectorInstallation,
  HomeConnectorTool,
  HomeConnectorToolChange,
} from '../../../shared/home/api';
import { publicErrorMessage } from '../../../shared/errors';
import { independentAccess, toolKey, usableAccount } from '../models/catalog';

export function useConnectorTools({
  model,
  session,
  activeAccount,
  activeInstallation,
  independent,
  releaseId,
  navigation,
  currentAccount,
  setError,
}: {
  model: AppModel;
  session: ConnectorSession;
  activeAccount?: HomeConnectorAccount;
  activeInstallation?: HomeConnectorInstallation;
  independent: boolean;
  releaseId?: string;
  navigation: RefObject<number>;
  currentAccount: () => string | undefined;
  setError: (message: string) => void;
}) {
  const accountId = activeAccount?.id;
  const activeInstallationId = activeInstallation?.id;
  const { api, resources } = session;
  const [tools, setTools] = useState<HomeConnectorTool[]>();
  const [toolBusy, setToolBusy] = useState<Set<string>>(new Set());
  const [enablingAll, setEnablingAll] = useState(false);
  const enablingTools = useRef(false);
  const pendingToolBatch = useRef<
    | {
        context: ConnectorContext;
        installationId: string;
        accountId: string;
        accessRevision: number;
        input: HomeConnectorEnableAll;
      }
    | undefined
  >(undefined);
  const [installationAccess, setBeingAccess] = useState<{
    installationId: string;
    access: HomeConnectorBeingAccess;
  }>();
  const [savingAccess, setSavingAccess] = useState(false);
  const accessWrite = useRef(false);
  const profile = model.homeState?.beingProfileId;
  const [toolsLoading, setToolsLoading] = useState(false);
  const [toolsError, setToolsError] = useState('');
  const {
    confirm,
    cancel: cancelToolConfirmation,
    dialog: toolConfirmation,
  } = useConfirmation({ modal: false });
  const confirmToolWrite = (message: string) =>
    confirm({
      title: t('enableWriteTools'),
      message,
      buttons: [commonText('cancel'), commonText('confirmEnableTools')],
    });
  const toolRequest = useRef(0);
  const toolsInstallation = useRef<string | undefined>(undefined);
  const toolsLoadingInstallation = useRef<string | undefined>(undefined);
  const toolsAccount = useRef<string | undefined>(undefined);

  const loadTools = useMemoizedFn(async (installationId: string, force = false) => {
    if (installationId !== activeInstallationId || !accountId) return;
    if (toolsLoadingInstallation.current === installationId && !force) return;
    cancelToolConfirmation();
    const request = ++toolRequest.current;
    toolsLoadingInstallation.current = installationId;
    if (toolsInstallation.current !== installationId) {
      setTools(undefined);
      setBeingAccess(undefined);
    }
    setToolsLoading(true);
    setToolsError('');
    try {
      const [initialTools, access] = await Promise.allSettled([
        api.tools(installationId),
        api.beingAccess(installationId),
      ]);
      if (request !== toolRequest.current) return;
      if (access.status === 'rejected') {
        setBeingAccess(undefined);
        throw access.reason;
      }
      if (
        typeof access.value.enabled !== 'boolean' ||
        !Number.isSafeInteger(access.value.revision) ||
        !access.value.being_profile_id ||
        (profile && profile !== access.value.being_profile_id)
      ) {
        setBeingAccess(undefined);
        throw new Error(t('accountMismatch'));
      }
      setBeingAccess({ installationId, access: access.value });
      if (initialTools.status === 'rejected') throw initialTools.reason;
      let result = initialTools.value;
      if (!result.length) {
        setTools(undefined);
        for (let retry = 0; retry < 3 && !result.length; retry++) {
          await new Promise((resolve) => window.setTimeout(resolve, 3000));
          if (request !== toolRequest.current) return;
          result = await api.tools(installationId);
          if (request !== toolRequest.current) return;
        }
        if (!result.length) {
          setToolsError(t('couldntLoadToolsAfterThreeRetries'));
          return;
        }
      }
      toolsInstallation.current = installationId;
      setTools(result);
    } catch (e) {
      if (request === toolRequest.current) {
        setTools(undefined);
        setToolsError(publicErrorMessage(e, t('couldntLoadToolSettings')));
      }
    } finally {
      if (request === toolRequest.current && toolsLoadingInstallation.current === installationId) {
        toolsLoadingInstallation.current = undefined;
        setToolsLoading(false);
      }
    }
  });

  const beingAccess =
    installationAccess?.installationId === activeInstallationId
      ? installationAccess?.access
      : undefined;
  const canUse =
    !!activeAccount && !!activeInstallation && usableAccount(activeAccount, activeInstallation);
  const canEnableAll =
    !!resources &&
    canUse &&
    beingAccess?.enabled &&
    toolsInstallation.current === activeInstallationId &&
    toolsAccount.current === accountId &&
    tools?.some(
      (tool) => tool.connection_id === accountId && !tool.enabled && tool.account_authorized,
    );
  const toggleAccess = useMemoizedFn(async () => {
    if (
      !independent ||
      !beingAccess ||
      !activeInstallationId ||
      !accountId ||
      !releaseId ||
      (!beingAccess.enabled && !canUse) ||
      toolsLoading ||
      toolBusy.size ||
      enablingTools.current ||
      toolConfirmation ||
      accessWrite.current
    )
      return;
    const request = toolRequest.current;
    const view = navigation.current;
    const sessionVersion = model.homeState?.sessionVersion;
    const current = () =>
      request === toolRequest.current &&
      view === navigation.current &&
      currentAccount() === accountId &&
      sessionVersion === model.homeState?.sessionVersion &&
      profile === model.homeState?.beingProfileId;
    accessWrite.current = true;
    setSavingAccess(true);
    setError('');
    pendingToolBatch.current = undefined;
    try {
      const [detail, installation, access] = await Promise.all([
        api.detail(releaseId),
        api.installation(activeInstallationId),
        api.beingAccess(activeInstallationId),
      ]);
      if (!current()) return;
      const account = detail.accounts.find((item) => item.id === accountId);
      if (
        !account ||
        installation.id !== activeInstallationId ||
        !independentAccess(account, detail.accounts, [installation]) ||
        access.being_profile_id !== beingAccess.being_profile_id ||
        access.revision !== beingAccess.revision ||
        access.enabled !== beingAccess.enabled ||
        (!access.enabled && !usableAccount(account, installation))
      )
        throw new Error(t('toolStatusChangedReviewTheLatest'));
      const next = await api.setBeingAccess(
        activeInstallationId,
        !beingAccess.enabled,
        beingAccess.revision,
      );
      if (!current()) return;
      if (
        next.being_profile_id !== beingAccess.being_profile_id ||
        next.enabled !== !beingAccess.enabled
      )
        throw new Error(t('toolStatusChangedReviewTheLatest'));
      setBeingAccess({ installationId: activeInstallationId, access: next });
      await loadTools(activeInstallationId, true);
    } catch (error) {
      if (!current()) return;
      setError(publicErrorMessage(error, t('couldntUpdateToolSettings')));
      await loadTools(activeInstallationId, true);
    } finally {
      accessWrite.current = false;
      setSavingAccess(false);
    }
  });

  const resetTools = useMemoizedFn(() => {
    cancelToolConfirmation();
    ++toolRequest.current;
    toolsInstallation.current = undefined;
    toolsLoadingInstallation.current = undefined;
    setTools(undefined);
    setBeingAccess(undefined);
    setToolsError('');
    setToolsLoading(false);
  });

  useEffect(() => {
    if (activeInstallationId) {
      const accountChanged =
        toolsAccount.current !== undefined && toolsAccount.current !== accountId;
      toolsAccount.current = accountId;
      void loadTools(activeInstallationId, accountChanged);
    } else {
      resetTools();
    }
  }, [api, activeInstallationId, accountId, loadTools, resetTools]);

  useEffect(
    () => () => {
      ++toolRequest.current;
    },
    [],
  );

  // A confirmation can outlive the account or the Being's access to it.
  const verifyEnable = async (changes: HomeConnectorToolChange[]) => {
    if (!beingAccess || !releaseId || !activeInstallationId || !accountId)
      throw new Error(t('toolStatusChangedReviewTheLatest'));
    const [detail, installation, access, latest] = await Promise.all([
      api.detail(releaseId),
      api.installation(activeInstallationId),
      api.beingAccess(activeInstallationId),
      api.tools(activeInstallationId),
    ]);
    const account = detail.accounts.find((item) => item.id === accountId);
    if (
      !account ||
      installation.id !== activeInstallationId ||
      !account.installation_ids.includes(activeInstallationId) ||
      !usableAccount(account, installation) ||
      !access.enabled ||
      access.revision !== beingAccess.revision ||
      access.being_profile_id !== beingAccess.being_profile_id ||
      changes.some((change) => {
        const matches = latest.filter((tool) => toolKey(tool) === toolKey(change));
        const tool = matches[0];
        return (
          matches.length !== 1 ||
          change.connection_id !== accountId ||
          change.being_profile_id !== access.being_profile_id ||
          tool.account_authorized !== true ||
          tool.enabled !== false ||
          tool.read_only !== !change.confirm_write ||
          tool.contract_digest !== change.contract_digest ||
          tool.revision !== change.expected_revision
        );
      })
    )
      throw new Error(t('toolStatusChangedReviewTheLatest'));
  };

  const enableAllTools = async () => {
    if (
      !resources ||
      !canEnableAll ||
      !beingAccess ||
      accessWrite.current ||
      !activeInstallationId ||
      !accountId ||
      !tools ||
      toolsLoading ||
      toolBusy.size ||
      enablingTools.current ||
      toolConfirmation
    )
      return;
    const request = toolRequest.current;
    const view = navigation.current;
    const session = model.homeState?.sessionVersion;
    const sameAccount = () =>
      view === navigation.current &&
      model.homeState?.sessionVersion === session &&
      model.homeState?.beingProfileId === profile &&
      currentAccount() === accountId;
    const current = () => request === toolRequest.current && sameAccount();
    enablingTools.current = true;
    setEnablingAll(true);
    setToolsError('');
    let submitting = false;
    try {
      const context = await resources.context();
      if (!current()) return;
      const previous = pendingToolBatch.current;
      const replay =
        previous &&
        previous.installationId === activeInstallationId &&
        previous.accountId === accountId &&
        previous.accessRevision === beingAccess.revision &&
        previous.context.session === context.session &&
        previous.context.account === context.account &&
        previous.context.endpoint === context.endpoint;
      const path =
        '/v1/me/kit-installations/' + encodeURIComponent(activeInstallationId) + '/connector-tools';
      let snapshot = tools;
      let input: HomeConnectorEnableAll;
      if (replay) {
        input = previous.input;
      } else {
        snapshot = await resources.request<HomeConnectorTool[]>(context, path);
        if (!current()) return;
        setTools(snapshot);
        const candidates = snapshot.filter(
          (tool) => tool.connection_id === accountId && !tool.enabled && tool.account_authorized,
        );
        if (!candidates.length) return;
        const writes = candidates.filter((tool) => !tool.read_only).length;
        if (
          writes &&
          (!(await confirmToolWrite(
            t('enableToolsConfirm', { length: candidates.length, writes }),
          )) ||
            !current())
        )
          return;
        input = {
          tools: candidates.map((tool) => ({
            being_profile_id: beingAccess.being_profile_id,
            component_id: tool.component_id,
            connection_id: tool.connection_id,
            export: tool.export,
            contract_digest: tool.contract_digest,
            request_id: crypto.randomUUID(),
            expected_revision: tool.revision,
            enabled: true,
            confirm_write: !tool.read_only,
          })),
        };
      }
      await verifyEnable(input.tools);
      if (!current()) return;
      pendingToolBatch.current = {
        accessRevision: beingAccess.revision,
        context,
        installationId: activeInstallationId,
        accountId,
        input,
      };
      submitting = true;
      const updated = await resources.request<HomeConnectorTool[]>(
        context,
        path + '/enable-all',
        'POST',
        input,
      );
      pendingToolBatch.current = undefined;
      if (!current()) return;
      const updates = new Map(updated.map((tool) => [toolKey(tool), tool]));
      const next = snapshot.map((tool) => updates.get(toolKey(tool)) ?? tool);
      setTools(next);
    } catch (error) {
      const status = (error as { status?: number } | undefined)?.status;
      if (submitting && status && status < 500) pendingToolBatch.current = undefined;
      if (current()) {
        const message =
          status === 409
            ? t('toolStatusChangedReviewTheLatest')
            : status === 403
              ? t('toolPermissionDenied')
              : publicErrorMessage(error, t('couldntEnableAllTools'));
        await loadTools(activeInstallationId, true);
        if (sameAccount()) setToolsError(message);
      }
    } finally {
      enablingTools.current = false;
      setEnablingAll(false);
    }
  };

  const toggleTool = useMemoizedFn(
    async (installationId: string, tool: HomeConnectorTool, enabled: boolean) => {
      if (
        enablingTools.current ||
        toolConfirmation ||
        accessWrite.current ||
        toolsLoading ||
        installationId !== activeInstallationId ||
        tool.connection_id !== accountId ||
        !tools?.includes(tool) ||
        !beingAccess ||
        toolBusy.has(toolKey(tool)) ||
        (enabled && (!canUse || !beingAccess.enabled || !tool.account_authorized))
      )
        return;
      const request = toolRequest.current;
      const currentPage = navigation.current;
      const session = model.homeState?.sessionVersion;
      const current = () =>
        request === toolRequest.current &&
        currentPage === navigation.current &&
        session === model.homeState?.sessionVersion &&
        profile === model.homeState?.beingProfileId &&
        currentAccount() === accountId;
      if (enabled && !tool.read_only) {
        const confirmed = await confirmToolWrite(
          t('enableWriteToolConfirm', { name: tool.export }),
        );
        if (!confirmed || !current()) return;
      }
      setError('');
      const key = toolKey(tool);
      setToolBusy((current) => new Set(current).add(key));
      try {
        const change = {
          being_profile_id: beingAccess.being_profile_id,
          component_id: tool.component_id,
          connection_id: tool.connection_id,
          export: tool.export,
          contract_digest: tool.contract_digest,
          request_id: crypto.randomUUID(),
          expected_revision: tool.revision,
          enabled,
          confirm_write: enabled && !tool.read_only,
        };
        if (enabled) await verifyEnable([change]);
        if (!current()) return;
        const updated = await api.setTool(installationId, change);
        if (current()) {
          if (
            toolKey(updated) !== key ||
            updated.contract_digest !== tool.contract_digest ||
            updated.enabled !== enabled
          )
            throw new Error(t('toolStatusChangedReviewTheLatest'));
          const merge = (item: HomeConnectorTool) =>
            toolKey(item) === key ? { ...item, ...updated } : item;
          setTools((current) => current?.map(merge));
        } else {
          if (currentPage === navigation.current && currentAccount() === tool.connection_id)
            await loadTools(installationId, true);
        }
      } catch (e) {
        if (request === toolRequest.current) {
          setError(publicErrorMessage(e, t('couldntUpdateToolSettings')));
          await loadTools(installationId, true);
        }
      } finally {
        setToolBusy((current) => {
          const next = new Set(current);
          next.delete(key);
          return next;
        });
      }
    },
  );

  return {
    tools:
      beingAccess && toolsInstallation.current === activeInstallationId
        ? tools?.filter((tool) => tool.connection_id === accountId)
        : undefined,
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
    enableAllTools: canEnableAll ? enableAllTools : undefined,
  };
}
