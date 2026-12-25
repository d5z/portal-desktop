import { t } from '../../locales/home';
import { t as commonText } from '../../shared/locales/common';
import useMemoizedFn from 'ahooks/es/useMemoizedFn';
import { useConfirmation } from '../../shared/components/confirmation-dialog';
import { useEffect, useRef, useState, type RefObject } from 'react';
import type { ConnectorContext, ConnectorResources } from '../../../shared/home/connectors';
import type {
  HomeConnectorAPI,
  HomeConnectorAccount,
  HomeConnectorBeingAccess,
  HomeConnectorEnableAll,
  HomeConnectorInstallation,
  HomeConnectorTool,
} from '../../../shared/home/api';
import { publicErrorMessage } from '../../../shared/errors';
import { toolKey } from '../models/catalog';

export type BotToolAPI = Pick<HomeConnectorAPI, 'tools' | 'setTool'>;
type ToolSource =
  | {
      botChannel: { id: string; installationId: string; actionPrefix: string };
      api: BotToolAPI;
    }
  | {
      botChannel?: undefined;
      api: Pick<HomeConnectorAPI, 'tools' | 'setTool' | 'beingAccess'>;
    };

export function useConnectorTools({
  api,
  resources,
  sessionVersion,
  activeAccount,
  activeInstallation,
  botChannel,
  navigation,
  currentAccount,
  setError,
}: ToolSource & {
  resources?: ConnectorResources;
  sessionVersion?: () => number | undefined;
  activeAccount?: HomeConnectorAccount;
  activeInstallation?: HomeConnectorInstallation;
  navigation: RefObject<number>;
  currentAccount: () => string | undefined;
  setError: (message: string) => void;
}) {
  const accountId = botChannel?.id ?? activeAccount?.id;
  const [tools, setTools] = useState<HomeConnectorTool[]>();
  const [toolBusy, setToolBusy] = useState<Set<string>>(new Set());
  const [enablingAll, setEnablingAll] = useState(false);
  const enablingTools = useRef(false);
  const pendingToolBatch = useRef<
    | {
        context: ConnectorContext;
        installationId: string;
        accountId: string;
        input: HomeConnectorEnableAll;
      }
    | undefined
  >(undefined);
  const [installationAccess, setBeingAccess] = useState<{
    installationId: string;
    access?: HomeConnectorBeingAccess;
  }>();
  const [toolsLoading, setToolsLoading] = useState(false);
  const [toolsError, setToolsError] = useState('');
  const {
    confirm,
    cancel: cancelToolConfirmation,
    dialog: toolConfirmation,
  } = useConfirmation({ modal: !!botChannel });
  const confirmToolWrite = (message: string) =>
    confirm({
      title: t('enableWriteTools'),
      message,
      buttons: [commonText('cancel'), t('confirmEnableTools')],
    });
  const toolRequest = useRef(0);
  const toolsCache = useRef(
    new Map<string, { tools: HomeConnectorTool[]; access?: HomeConnectorBeingAccess }>(),
  );
  const toolsInstallation = useRef<string | undefined>(undefined);
  const toolsLoadingInstallation = useRef<string | undefined>(undefined);
  const toolsAccount = useRef<string | undefined>(undefined);

  // A shared Kit can also contain personal tools or other bot channels.
  const scopedTools = (rows: HomeConnectorTool[]) =>
    botChannel
      ? rows.filter(
          (tool) =>
            tool.connection_id === botChannel.id && tool.action.startsWith(botChannel.actionPrefix),
        )
      : rows;

  const loadTools = useMemoizedFn(async (installationId: string, force = false) => {
    if (toolsLoadingInstallation.current === installationId && !force) return;
    const cached = toolsCache.current.get(installationId);
    if (!force && cached) {
      if (toolsInstallation.current !== installationId) {
        ++toolRequest.current;
        toolsLoadingInstallation.current = undefined;
      }
      toolsInstallation.current = installationId;
      setTools(cached.tools);
      setBeingAccess({ installationId, access: cached.access });
      setToolsError('');
      setToolsLoading(false);
      return;
    }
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
      const readTools = () => api.tools(installationId).then(scopedTools);
      const [initialTools, access] = await Promise.all([
        readTools(),
        botChannel ? undefined : api.beingAccess(installationId),
      ]);
      if (request !== toolRequest.current) return;
      setBeingAccess({ installationId, access });
      let result = initialTools;
      if (!result.length) {
        toolsCache.current.delete(installationId);
        setTools(undefined);
        for (let retry = 0; retry < 3 && !result.length; retry++) {
          await new Promise((resolve) => window.setTimeout(resolve, 3000));
          if (request !== toolRequest.current) return;
          result = await readTools();
          if (request !== toolRequest.current) return;
        }
        if (!result.length) {
          setToolsError(t('couldntLoadToolsAfterThreeRetries'));
          return;
        }
      }
      toolsCache.current.set(installationId, { tools: result, access });
      toolsInstallation.current = installationId;
      setTools(result);
    } catch (e) {
      if (request === toolRequest.current)
        setToolsError(publicErrorMessage(e, t('couldntLoadToolSettings')));
    } finally {
      if (request === toolRequest.current && toolsLoadingInstallation.current === installationId) {
        toolsLoadingInstallation.current = undefined;
        setToolsLoading(false);
      }
    }
  });

  const activeInstallationId = botChannel?.installationId ?? activeInstallation?.id;
  const canEnableAll =
    !!resources &&
    (!!botChannel || (activeAccount?.usable && activeInstallation?.desired_state === 'enabled')) &&
    toolsInstallation.current === activeInstallationId &&
    toolsAccount.current === accountId &&
    tools?.some(
      (tool) => tool.connection_id === accountId && !tool.enabled && tool.account_authorized,
    );
  const beingAccess =
    installationAccess?.installationId === activeInstallationId
      ? installationAccess?.access
      : undefined;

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

  const clearTools = useMemoizedFn(() => {
    toolsCache.current.clear();
    resetTools();
  });

  const refreshAuthorizedTools = (installationId: string) => {
    toolsCache.current.delete(installationId);
    if (toolsInstallation.current === installationId) void loadTools(installationId, true);
  };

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
      // The invalidated request cannot clear this in finally. Allow an effect replay to reload.
      toolsLoadingInstallation.current = undefined;
    },
    [],
  );

  const enableAllTools = async () => {
    if (
      !resources ||
      !canEnableAll ||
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
    const session = sessionVersion?.();
    const sameAccount = () =>
      view === navigation.current &&
      sessionVersion?.() === session &&
      currentAccount() === accountId;
    const current = () => request === toolRequest.current && sameAccount();
    enablingTools.current = true;
    setEnablingAll(true);
    setError('');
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
        snapshot = scopedTools(await resources.request<HomeConnectorTool[]>(context, path));
        if (!current()) return;
        const cached = toolsCache.current.get(activeInstallationId);
        if (cached) toolsCache.current.set(activeInstallationId, { ...cached, tools: snapshot });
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
      pendingToolBatch.current = {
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
      if (!current()) {
        toolsCache.current.delete(activeInstallationId);
        return;
      }
      const updates = new Map(scopedTools(updated).map((tool) => [toolKey(tool), tool]));
      if (botChannel && input.tools.some((tool) => !updates.get(toolKey(tool))?.enabled))
        throw Error(t('couldntEnableAllTools'));
      const next = snapshot.map((tool) => updates.get(toolKey(tool)) ?? tool);
      const cached = toolsCache.current.get(activeInstallationId);
      if (cached) toolsCache.current.set(activeInstallationId, { ...cached, tools: next });
      setTools(next);
    } catch (error) {
      const status = (error as { status?: number } | undefined)?.status;
      if (submitting && status && status < 500) pendingToolBatch.current = undefined;
      if (submitting) toolsCache.current.delete(activeInstallationId);
      if (current()) {
        const message =
          status === 409
            ? t('toolStatusChangedReviewTheLatest')
            : status === 403
              ? t('toolPermissionDenied')
              : publicErrorMessage(error, t('couldntEnableAllTools'));
        if (submitting) await loadTools(activeInstallationId, true);
        if (sameAccount()) setToolsError(message);
      }
    } finally {
      enablingTools.current = false;
      setEnablingAll(false);
    }
  };

  const toggleTool = useMemoizedFn(
    async (installationId: string, tool: HomeConnectorTool, enabled: boolean) => {
      if (enablingTools.current || toolConfirmation) return;
      const request = toolRequest.current;
      const currentPage = navigation.current;
      if (enabled && !tool.read_only) {
        const session = sessionVersion?.();
        const confirmed = await confirmToolWrite(
          t('enableWriteToolConfirm', { name: tool.export }),
        );
        if (
          !confirmed ||
          request !== toolRequest.current ||
          currentPage !== navigation.current ||
          session !== sessionVersion?.()
        )
          return;
      }
      setError('');
      const key = toolKey(tool);
      setToolBusy((current) => new Set(current).add(key));
      setTools((current) =>
        current?.map((item) => (toolKey(item) === key ? { ...item, enabled } : item)),
      );
      try {
        const updated = await api.setTool(installationId, {
          component_id: tool.component_id,
          connection_id: tool.connection_id,
          export: tool.export,
          contract_digest: tool.contract_digest,
          request_id: crypto.randomUUID(),
          expected_revision: tool.revision,
          enabled,
          confirm_write: enabled && !tool.read_only,
        });
        if (request === toolRequest.current) {
          // Only the acknowledged tool may enter the cache. Other rows can still be optimistic.
          const merge = (item: HomeConnectorTool) =>
            toolKey(item) === key ? { ...item, ...updated } : item;
          const cached = toolsCache.current.get(installationId);
          if (cached)
            toolsCache.current.set(installationId, { ...cached, tools: cached.tools.map(merge) });
          setTools((current) => current?.map(merge));
        } else {
          toolsCache.current.delete(installationId);
          if (
            !botChannel &&
            currentPage === navigation.current &&
            currentAccount() === tool.connection_id
          )
            await loadTools(installationId, true);
        }
      } catch (e) {
        if (request === toolRequest.current) {
          setError(publicErrorMessage(e, t('couldntUpdateToolSettings')));
          setTools((current) =>
            current?.map((item) =>
              toolKey(item) === key ? { ...item, enabled: tool.enabled } : item,
            ),
          );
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
    tools,
    toolBusy,
    beingAccess,
    toolsLoading,
    toolsError,
    enablingAll,
    toolConfirmation,
    cancelToolConfirmation,
    resetTools,
    clearTools,
    refreshAuthorizedTools,
    loadTools,
    toggleTool,
    enableAllTools: canEnableAll ? enableAllTools : undefined,
  };
}
