import { useEffect, useRef, useState } from 'react';
import useMemoizedFn from 'ahooks/es/useMemoizedFn';
import type { ConnectorContext, ConnectorResources } from '../../../shared/home/connectors';
import {
  feishuAppId,
  feishuBotPath,
  feishuRegistrationId,
  type FeishuAction,
  type FeishuBot,
} from '../../../shared/home/feishu';
import {
  isPersonalId,
  personalPath,
  validPersonalView,
  type PersonalView,
} from '../../../shared/home/feishu-cli';
import { t } from '../../locales/home';
import { botAccessDenied, feishuError } from '../models/feishu';

export type BotRequest = (action?: FeishuAction, signal?: AbortSignal) => Promise<FeishuBot>;

type RunOptions = { background?: boolean; confirmed?: FeishuBot };

export function useFeishuBot(
  resources: ConnectorResources,
  active: boolean,
  openBrowser?: (url: string) => Promise<void>,
  expectedBeingId?: string,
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
  const flight = useRef<{ refresh?: AbortController } | null>(null);
  const state = bot?.state;
  const bound =
    state === 'connected' ||
    state === 'offline' ||
    state === 'disabled' ||
    (state === 'starting' && !!(bot?.settings || bot?.app_id));
  const lookupBeing = active && bound && !bot?.app_id && !busy ? bot?.being_id : undefined;
  const [linkedApp, setLinkedApp] = useState<string | null>();

  useEffect(() => {
    if (error?.kind !== 'toast') return;
    const timer = setTimeout(() => setError(undefined), 4500);
    return () => clearTimeout(timer);
  }, [error]);

  // All operations, including short-lived verification and tool previews, belong to this detail.
  const request = useMemoizedFn(
    async (action?: FeishuAction, child?: AbortSignal, target = bot) => {
      const parent = lifetime.current!.signal;
      const operation = child ?? flight.current?.refresh?.signal;
      const signal = operation ? AbortSignal.any([parent, operation]) : parent;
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
        (expectedBeingId && expectedBeingId !== result.being_id) ||
        (target && target.being_id !== result.being_id) ||
        (typeof action === 'object' &&
          'reopen' in action &&
          result.state === 'pending' &&
          result.registration_id !== action.reopen.registration_id) ||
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

  const run = useMemoizedFn(async (action?: FeishuAction, options?: RunOptions) => {
    const { background, confirmed } = options ?? {};
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || (action && !bot)) return;
    const registrationId = feishuRegistrationId(action);
    // The application can change while the confirmation dialog is open.
    if (
      confirmed &&
      (!bound || confirmed.being_id !== bot?.being_id || confirmed.app_id !== bot?.app_id)
    ) {
      setError({ kind: 'toast', message: t('fsChanged') });
      return;
    }
    if (registrationId && registrationId !== bot?.registration_id) {
      setError({ kind: 'toast', message: t('fsRegistrationChanged') });
      return;
    }
    // Only a background status read may be superseded by a user action.
    if (flight.current && (background || !flight.current.refresh)) return;
    flight.current?.refresh?.abort();
    const current = { refresh: background ? new AbortController() : undefined };
    flight.current = current;
    if (!background) {
      setBusy(true);
      setError(undefined);
    }
    let changed = false;
    try {
      const result = await request(action).catch((e) => {
        if (!registrationId || e?.code !== 'feishu_bot_changed' || signal.aborted) throw e;
        // A stale operation is never replayed. Reconcile through the usual status path.
        changed = true;
        return request();
      });
      if (signal.aborted || flight.current !== current) return;
      if (changed) setError({ kind: 'toast', message: t('fsRegistrationChanged') });
      else if (background)
        setError((previous) => (previous?.kind === 'toast' ? previous : undefined));
      setBot(result);
      // Home owns expiry for resumable applications. Only older Homes need a local deadline.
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
        current.refresh = undefined;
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
      if (!changed) return result;
    } catch (e) {
      if (signal.aborted || flight.current !== current) return;
      const code = e && typeof e === 'object' && 'code' in e ? e.code : undefined;
      const registrationError = !changed && (action === 'begin' || registrationId);
      setError({
        kind: registrationError
          ? 'toast'
          : !action && botAccessDenied(e)
            ? 'restricted'
            : undefined,
        message: feishuError(e, action === 'begin' ? action : undefined),
      });
      if (
        changed ||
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
  const openPage = async (page: 'create' | 'reopen' | { url: string }) => {
    const signal = lifetime.current!.signal;
    if (signal.aborted || (flight.current && !flight.current.refresh)) return;
    const tab = openBrowser ? null : window.open('about:blank', '_blank');
    if (tab) tab.opener = null;
    let target: string | undefined;
    if (typeof page === 'object') target = page.url;
    else {
      const registration_id = bot?.registration_id;
      const result =
        page === 'create'
          ? await run('begin')
          : registration_id
            ? await run({ reopen: { registration_id } })
            : bot;
      target = result?.verification_url;
      if (!signal.aborted && result?.state === 'pending' && !target)
        setError({ kind: 'toast', message: t('fsError') });
    }
    if (!target || signal.aborted) {
      tab?.close();
      return;
    }
    setError(undefined);
    const openFailed = () =>
      setError({
        kind: typeof page === 'string' ? 'toast' : undefined,
        message: t('fsOpenFailed'),
      });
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
  }, [resources, run, expectedBeingId]);

  // Some Homes omit app_id while reconnecting. Only the explicit bot binding
  // can supply a chat link. The personal app may be a different application.
  useEffect(() => {
    const ctx = context.current;
    setLinkedApp(undefined);
    if (!lookupBeing || !ctx) return;
    const controller = new AbortController();
    void resources
      .request<PersonalView>(ctx, personalPath, 'GET', undefined, controller.signal)
      .catch(() => undefined)
      .then((view) => {
        if (controller.signal.aborted) return;
        const appId =
          view &&
          validPersonalView(view) &&
          view.being_id === lookupBeing &&
          isPersonalId(view.bot_channel_id) &&
          view.bot_app_id &&
          feishuAppId.test(view.bot_app_id)
            ? view.bot_app_id
            : null;
        setLinkedApp(appId);
      });
    return () => controller.abort();
  }, [lookupBeing, resources, expectedBeingId]);

  const refresh = useMemoizedFn((background = false) => {
    if (bot?.state === 'pending' && !bot.registration_id) return run('poll');
    return run(undefined, { background });
  });
  const paused = useRef(false);
  useEffect(() => {
    const waiting =
      (state === 'pending' && !timedOut) ||
      state === 'starting' ||
      bot?.publication_status === 'updating';
    if (!waiting || !active) {
      paused.current = waiting;
      return;
    }
    // Only legacy registrations need the client to drive approval via PUT poll.
    // A bot can stay in starting indefinitely, so limit automatic status reads.
    const legacy = state === 'pending' && !bot?.registration_id;
    let delay = 6000;
    let startingChecks = 0;
    let timer: number;
    const schedule = () => {
      if (document.hidden || startingChecks >= 4) return;
      timer = window.setTimeout(() => {
        if (document.hidden) return;
        void refresh(true);
        if (state === 'starting' && !bot?.publication_status) startingChecks++;
        else if (!legacy) delay = Math.min(delay * 2, 30000);
        schedule();
      }, delay);
    };
    const resume = () => {
      clearTimeout(timer);
      if (document.hidden) return;
      void refresh(true);
      schedule();
    };
    if (paused.current) resume();
    else schedule();
    paused.current = false;
    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('focus', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [active, state, bot?.registration_id, bot?.publication_status, refresh, timedOut]);

  return {
    bot,
    bound,
    chatAppId: bot?.app_id ?? linkedApp,
    busy,
    error,
    toolError,
    run,
    request,
    refresh,
    timedOut,
    openPage,
  };
}
