import { useEffect, useRef, useState } from 'react';
import useMemoizedFn from 'ahooks/es/useMemoizedFn';
import type { ConnectorContext, ConnectorResources } from '../../../shared/home/connectors';
import { feishuBotPath, type FeishuAction, type FeishuBot } from '../../../shared/home/feishu';
import { t } from '../../locales/home';
import { botAccessDenied, feishuError } from '../models/feishu';

export type BotRequest = (action?: FeishuAction, signal?: AbortSignal) => Promise<FeishuBot>;

export function useFeishuBot(resources: ConnectorResources) {
  const [bot, setBot] = useState<FeishuBot>();
  const [error, setError] = useState('');
  const [restricted, setRestricted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toolError, setToolError] = useState('');
  const lifetime = useRef<AbortController | null>(null);
  const context = useRef<ConnectorContext | undefined>(undefined);
  const flight = useRef(false);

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

  const run = useMemoizedFn(async (action?: FeishuAction) => {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || flight.current || (action && !bot)) return;
    flight.current = true;
    setBusy(true);
    setRestricted(false);
    setError('');
    try {
      const result = await request(action);
      if (signal.aborted) return;
      setBot(result);
      if (action === 'begin' && result.verification_url)
        window.open(result.verification_url, '_blank', 'noopener,noreferrer');
      // null advertises installation support. Older Homes omit the field entirely.
      const tools = result.tools;
      if (
        tools?.installation_id === null &&
        !(typeof action === 'object' && 'configure' in action)
      ) {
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
      return true;
    } catch (e) {
      if (signal.aborted) return;
      setRestricted(!action && botAccessDenied(e));
      setError(feishuError(e));
      if (
        !action ||
        (e &&
          typeof e === 'object' &&
          'code' in e &&
          (e.code === 'feishu_bot_changed' || e.code === 'home_session_changed'))
      )
        setBot(undefined);
      return false;
    } finally {
      if (!signal.aborted) {
        flight.current = false;
        setBusy(false);
      }
    }
  });

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    context.current = undefined;
    flight.current = false;
    void run();
    return () => controller.abort();
  }, [resources, run]);

  const refresh = useMemoizedFn(() => run(bot?.state === 'pending' ? 'poll' : undefined));
  useEffect(() => {
    const waiting = bot?.state === 'pending' || bot?.state === 'starting';
    if (!waiting) return;
    const tick = () => void refresh();
    const timer = window.setInterval(tick, 6000);
    window.addEventListener('focus', tick);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', tick);
    };
  }, [bot?.state, refresh]);

  return { bot, busy, restricted, error, toolError, run, request, refresh };
}
