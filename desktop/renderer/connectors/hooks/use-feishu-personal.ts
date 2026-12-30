import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  connectorContextChanged,
  feishuConnectionChannel,
  type ConnectorContext,
  type ConnectorResources,
} from '../../../shared/home/connectors';
import {
  localPersonalPath,
  personalPath,
  safePersonalURL,
  validPersonalChange,
  validPersonalView,
  type PersonalView,
  type PersonalAction,
} from '../../../shared/home/feishu-cli';
import { t } from '../../locales/home';

export type FeishuPersonalOptions = {
  expectedBeingId?: string;
  resources: ConnectorResources;
  local: boolean;
  openBrowser?: (url: string) => Promise<void>;
};
type Call = (action?: PersonalAction) => Promise<PersonalView>;

export function useFeishuPersonal({
  resources,
  local,
  openBrowser,
  expectedBeingId,
}: FeishuPersonalOptions) {
  const [view, setView] = useState<PersonalView>();
  const [busy, setBusy] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState('');
  const active = useRef<{
    signal: AbortSignal;
    context?: Promise<ConnectorContext>;
    busy: boolean;
    announced?: string;
  } | null>(null);
  const perform = useCallback(
    async (job: (call: Call) => Promise<void>) => {
      const current = active.current;
      if (!current || current.busy || current.signal.aborted) return;
      current.busy = true;
      setBusy(true);
      setError('');
      try {
        if (!view?.binding || !current.context) current.context = resources.context();
        const context = await current.context;
        const call: Call = async (action) => {
          current.signal.throwIfAborted();
          const body = action
            ? { action, binding: view?.binding, expected_being_id: view?.being_id }
            : undefined;
          if (local && !resources.localFeishu) throw new Error();
          if (body && !validPersonalChange(body, local)) throw new RangeError();
          if (action && 'install' in action) setInstalling(true);
          const data = await resources.request<PersonalView>(
            context,
            local ? localPersonalPath : personalPath,
            action ? 'PUT' : 'GET',
            body,
            current.signal,
          );
          current.signal.throwIfAborted();
          if (action && 'install' in action) setInstalling(false);
          if (!validPersonalView(data)) throw new Error();
          if (
            (expectedBeingId && data.being_id !== expectedBeingId) ||
            (body && (body.binding !== data.binding || body.expected_being_id !== data.being_id))
          )
            throw Object.assign(new Error(), { status: 409 });
          if (local) {
            const id = data.state === 'connected' ? data.connection_id : null;
            if (!id) current.announced = undefined;
            const retired =
              action && 'disconnect' in action ? action.disconnect.connection_id : undefined;
            if (retired || (id && current.announced !== id)) {
              const presence = {
                binding: data.binding,
                expected_being_id: data.being_id,
                action: retired
                  ? { local_offline: { connection_id: retired } }
                  : { turn_online: { connection_id: id } },
              };
              if (!validPersonalChange(presence, false)) throw new RangeError();
              // A failed heartbeat must not hide a saved local account or prevent disconnection.
              const reply = await resources
                .request<PersonalView>(context, personalPath, 'PUT', presence, current.signal)
                .catch((reason: unknown) => {
                  if ((reason as { status?: number })?.status === 409) throw reason;
                  return undefined;
                });
              current.signal.throwIfAborted();
              if (reply) {
                if (reply.binding !== data.binding || reply.being_id !== data.being_id)
                  throw Object.assign(new Error(), { status: 409 });
                current.announced = id ?? undefined;
              }
            }
          }
          if (data.state === 'connected' && typeof BroadcastChannel !== 'undefined') {
            const channel = new BroadcastChannel(feishuConnectionChannel);
            channel.postMessage('connected');
            channel.close();
          }
          setView({ ...data, pending: [], result: null });
          return data;
        };
        await job(call);
      } catch (reason) {
        if (current.signal.aborted) return;
        if (reason instanceof RangeError) setError(t('fcInvalid'));
        else if ((reason as { code?: string })?.code === 'feishu_cli_install_failed')
          setError(t('fcInstallFailed'));
        else if ((reason as { code?: string })?.code === 'feishu_cli_busy') setError(t('fcBusy'));
        else if ((reason as { code?: string })?.code === 'feishu_cli_invalid_scope')
          setError(t('fcScopeRejected'));
        else if ((reason as { status?: number })?.status === 409) {
          setView(undefined);
          setError(t('fcChanged'));
        } else setError(t('fcFailed'));
      } finally {
        current.busy = false;
        if (!current.signal.aborted) {
          setBusy(false);
          setInstalling(false);
        }
      }
    },
    [resources, local, expectedBeingId, view?.binding, view?.being_id],
  );

  const start = useEffectEvent((signal: AbortSignal) => {
    active.current = { signal, busy: false };
    void perform(async (call) => {
      await call();
    });
  });
  useEffect(() => {
    let controller = new AbortController();
    const stop = () => {
      controller.abort();
      active.current = null;
    };
    const reset = () => {
      stop();
      setView(undefined);
      setBusy(false);
      setInstalling(false);
      setError('');
      controller = new AbortController();
      start(controller.signal);
    };
    start(controller.signal);
    window.addEventListener(connectorContextChanged, reset);
    return () => {
      stop();
      window.removeEventListener(connectorContextChanged, reset);
    };
  }, [resources, local, expectedBeingId]);
  const request = useCallback(
    (action?: PersonalAction) =>
      perform(async (call) => {
        await call(action);
      }),
    [perform],
  );
  useEffect(() => {
    if (
      busy ||
      error ||
      (view?.state !== 'pending' && view?.state !== 'creating') ||
      !view.connection_id
    )
      return;
    const connection_id = view.connection_id;
    const timer = window.setTimeout(
      () => void request({ poll: { connection_id } }),
      Math.min(60, Math.max(2, view.interval ?? 5)) * 1000,
    );
    return () => window.clearTimeout(timer);
  }, [view, busy, error, request]);

  const open = (
    action?: Extract<
      PersonalAction,
      { begin: unknown } | { create: unknown } | { reuse_bot: unknown } | { authorize: unknown }
    >,
    permissionsApp?: string,
  ) => {
    const current = active.current;
    if (!current || current.busy || current.signal.aborted) return;
    const tab = openBrowser ? null : window.open('about:blank', '_blank');
    if (!openBrowser && !tab) {
      setError(t('fsOpenFailed'));
      return;
    }
    if (tab) tab.opener = null;
    let navigated = false;
    void perform(async (call) => {
      let target =
        permissionsApp &&
        permissionsApp === view?.app_id &&
        /^cli_[a-z0-9_]{2,76}$/i.test(permissionsApp)
          ? 'https://open.feishu.cn/app/' + permissionsApp + '/auth'
          : view?.verification_url;
      if (action) {
        if (local && view?.local_cli === 'missing' && ('create' in action || 'begin' in action)) {
          const ready = await call({ install: {} });
          if (ready.state !== 'not_connected' || ready.local_cli) return;
        }
        target = (await call(action)).verification_url;
      } else if (!target && view?.connection_id)
        target = (await call({ poll: { connection_id: view.connection_id } })).verification_url;
      if (!target || current.signal.aborted || current !== active.current) return;
      const url = safePersonalURL(target);
      if (!url) throw new Error();
      if (openBrowser) await openBrowser(url);
      else if (tab && !tab.closed) {
        tab.location.replace(url);
        navigated = true;
      } else throw new Error();
    }).finally(() => {
      if (!navigated) tab?.close();
    });
  };
  return { view, busy, installing, error, request, open };
}
