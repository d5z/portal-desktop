import { useEffect, useRef, useState } from 'react';
import useMemoizedFn from 'ahooks/es/useMemoizedFn';
import type { ConnectorContext, ConnectorResources } from '../../../shared/home/connectors';
import { feishuBotPath, type FeishuAction, type FeishuBot } from '../../../shared/home/feishu';
import { t } from '../../locales/home';
import { botAccessDenied, feishuError } from '../models/feishu';

export type BotRequest = (action?: FeishuAction, signal?: AbortSignal) => Promise<FeishuBot>;

export function useFeishuBot(
  resources: ConnectorResources,
  openBrowser?: (url: string) => Promise<void>,
) {
  const [bot, setBot] = useState<FeishuBot>();
  const [error, setError] = useState<{
    message: string;
    kind?: 'restricted' | 'toast';
  }>();
  const [busy, setBusy] = useState(false);
  const [toolError, setToolError] = useState('');
  const [timedOut, setTimedOut] = useState(false);
  const pendingUntil = useRef(0);
  const lifetime = useRef<AbortController | null>(null);
  const context = useRef<ConnectorContext | undefined>(undefined);
  const flight = useRef<{ background: boolean } | null>(null);

  useEffect(() => {
    if (error?.kind !== 'toast') return;
    const timer = setTimeout(() => setError(undefined), 4500);
    return () => clearTimeout(timer);
  }, [error]);

  // All operations, including short-lived verification and tool previews, belong to this detail.
  const request = useMemoizedFn(
    async (action?: FeishuAction, child?: AbortSignal, target = bot) => {
      const parent = lifetime.current!.signal;
      const signal = child ? AbortSignal.any([parent, child]) : parent;
      const ctx = context.current ?? (await resources.context());
      signal.throwIfAborted();
      context.current = ctx;
      const result = await resources.request<FeishuBot>(
        ctx,
        feishuBotPath,
        action ? 'PUT' : 'GET',
        action ? { expected_being_id: target!.being_id, action } : undefined,
        signal,
      );
      signal.throwIfAborted();
      if (
        (target && target.being_id !== result.being_id) ||
        ((child || (typeof action === 'object' && 'tool' in action)) &&
          (result.state !== 'connected' || target?.app_id !== result.app_id)) ||
        (typeof action === 'object' &&
          'tool' in action &&
          result.tools?.channel_id !== action.tool.channel_id)
      )
        throw Object.assign(new Error(), { code: 'feishu_bot_changed' });
      if (child) return result;
      // Verification secrets and preview data belong only to the dialog that requested them.
      return {
        ...result,
        settings: result.settings && {
          ...result.settings,
          pairing_code: undefined,
          pairing_receipt: undefined,
        },
        tools: result.tools && { ...result.tools, output: undefined },
      };
    },
  );

  const run = useMemoizedFn(async (action?: FeishuAction, background = false) => {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || (action && !bot)) return;
    if (flight.current && (background || !flight.current.background)) return;
    // A focus refresh after closing Feishu must not swallow the next click or overwrite its result.
    const current = { background };
    flight.current = current;
    if (!background) {
      setBusy(true);
      setError(undefined);
    }
    try {
      const result = await request(action);
      if (signal.aborted || flight.current !== current) return;
      if (
        typeof action === 'object' &&
        'reopen' in action &&
        result.state === 'pending' &&
        result.registration_id !== action.reopen.registration_id
      )
        throw Object.assign(new Error(), { code: 'feishu_bot_changed' });
      setBot(result);
      // Only legacy registrations without a server ticket need a local fallback.
      if (result.state === 'pending' && !result.registration_id) {
        if (action === 'begin' || !pendingUntil.current)
          pendingUntil.current = Date.now() + 300_000;
        setTimedOut(Date.now() >= pendingUntil.current);
      } else {
        pendingUntil.current = 0;
        setTimedOut(false);
      }
      // null advertises installation support. Older Homes omit the field entirely.
      const tools = result.tools;
      if (
        tools?.installation_id === null &&
        !(typeof action === 'object' && 'configure' in action)
      ) {
        current.background = false;
        setBusy(true);
        setToolError('');
        try {
          const installed = await request(
            { tool: { channel_id: tools.channel_id, command: { install: {} } } },
            undefined,
            result,
          );
          if (signal.aborted) return;
          if (!installed.tools?.installation_id) throw new Error();
          setBot(installed);
        } catch {
          if (!signal.aborted) setToolError(t('fsInstallFailed'));
        }
      }
      return result;
    } catch (e) {
      if (signal.aborted || flight.current !== current) return;
      const code = e && typeof e === 'object' && 'code' in e ? e.code : undefined;
      if (code === 'feishu_bot_changed' && bot?.registration_id) {
        try {
          const latest = await request();
          if (flight.current === current && !signal.aborted) {
            setBot(latest);
            setError({ kind: 'toast', message: t('fsRegistrationChanged') });
          }
          return;
        } catch {
          if (signal.aborted || flight.current !== current) return;
        }
      }
      if (action === 'begin') setError({ kind: 'toast', message: feishuError(e, action) });
      else
        setError({
          kind: !action && botAccessDenied(e) ? 'restricted' : undefined,
          message: feishuError(e),
        });
      if (
        (!action && !background) ||
        code === 'feishu_bot_changed' ||
        code === 'home_session_changed'
      )
        setBot(undefined);
    } finally {
      if (!signal.aborted && flight.current === current) {
        flight.current = null;
        setBusy(false);
      }
    }
  });

  // Reserve a Web tab during the click, before Home can consume user activation.
  // Desktop opens the verified URL directly in the shell's browser drawer.
  const openPage = async (page: 'create' | { registration_id: string } | { url: string }) => {
    const signal = lifetime.current!.signal;
    const tab = openBrowser ? null : window.open('about:blank', '_blank');
    if (tab) tab.opener = null;
    const target =
      page === 'create'
        ? (await run('begin'))?.verification_url
        : 'registration_id' in page
          ? (await run({ reopen: page }))?.verification_url
          : page.url;
    if (!target || signal.aborted) {
      tab?.close();
      return;
    }
    setError(undefined);
    const openFailed = () =>
      setError({ kind: page === 'create' ? 'toast' : undefined, message: t('fsOpenFailed') });
    try {
      if (openBrowser) await openBrowser(target);
      else if (tab && !tab.closed) tab.location.replace(target);
      else openFailed();
    } catch {
      tab?.close();
      if (!signal.aborted) openFailed();
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    context.current = undefined;
    pendingUntil.current = 0;
    flight.current = null;
    void run();
    return () => controller.abort();
  }, [resources, run]);

  const refresh = useMemoizedFn((background = false) =>
    run(bot?.state === 'pending' && !bot.registration_id ? 'poll' : undefined, background),
  );
  useEffect(() => {
    const waiting = (bot?.state === 'pending' && !timedOut) || bot?.state === 'starting';
    if (!waiting) return;
    const tick = () => void refresh(!!bot?.registration_id);
    const visible = () => {
      if (document.visibilityState === 'visible') tick();
    };
    const timer = window.setInterval(tick, 6000);
    window.addEventListener('focus', tick);
    document.addEventListener('visibilitychange', visible);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', tick);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [bot?.state, bot?.registration_id, refresh, timedOut]);

  return { bot, busy, error, toolError, run, request, refresh, timedOut, openPage };
}
