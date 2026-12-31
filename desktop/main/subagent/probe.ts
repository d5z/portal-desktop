import { t } from '../locales/subagent';
import { HEART_PROXY_ENV } from '../../shared/environment';
import { subagentModelRequest } from '../../shared/subagent/model';
import { redactSubagentText } from './activity';

export class SubagentProbeError extends Error {}

/** A real, side-effect-free generation must succeed before a model is applied. */
export async function probeSubagentModel(
  model: {
    provider: string;
    model: string;
    api?: string;
    thinking?: string;
    base_url?: string;
    api_key?: string;
    self_hosted?: boolean;
  },
  request: typeof fetch = fetch,
  signal?: AbortSignal,
) {
  const { api, gateway, url, body } = subagentModelRequest(model);
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (model.self_hosted && gateway) headers['X-Env'] = HEART_PROXY_ENV;
  if (api === 'anthropic-messages') {
    headers['x-api-key'] = model.api_key || '';
    headers['anthropic-version'] = '2023-06-01';
  } else if (api === 'google-generative-ai') headers['x-goog-api-key'] = model.api_key || '';
  else if (model.api_key) headers.authorization = `Bearer ${model.api_key}`;
  let response: Response;
  const timeout = AbortSignal.timeout(60_000);
  try {
    response = await request(url, {
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      headers,
      body,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch {
    throw new Error(t('probeConnectionFailed'));
  }
  const bytes = await response.arrayBuffer().catch(() => {
    throw new Error(t('probeInterrupted'));
  });
  const raw = new TextDecoder().decode(bytes);
  const failure = (detail: string) =>
    new SubagentProbeError(t('probeFailed', { status: response.status, detail }));
  const providerDetail = (error: unknown) => {
    const message =
      typeof error === 'string'
        ? error
        : error && typeof error === 'object' && 'message' in error
          ? error.message
          : undefined;
    return typeof message === 'string'
      ? redactSubagentText(message, [model.api_key || ''])
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 240)
      : '';
  };
  // Some gateways reject a streamed request with a JSON error and HTTP 200.
  if (
    !response.ok ||
    (api === 'openai-completions' &&
      response.headers.get('content-type')?.includes('application/json'))
  ) {
    let detail = '';
    try {
      detail = providerDetail(JSON.parse(raw)?.error);
    } catch {
      /* Plain text and HTML stay in Network. */
    }
    if (detail || !response.ok)
      throw failure(
        detail ||
          (response.status === 401 || response.status === 403
            ? t('probeUnauthorized')
            : t('probeCheckService')),
      );
  }
  if (api === 'openai-completions') {
    let content = '',
      finished = false,
      done = false;
    for (const event of raw.split(/\r?\n\r?\n/)) {
      const payload = event
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
        .join('\n');
      if (!payload) continue;
      if (payload === '[DONE]') {
        done = true;
        continue;
      }
      let data;
      try {
        data = JSON.parse(payload);
      } catch {
        throw failure(t('probeStreamInterrupted'));
      }
      if (data?.error) throw failure(providerDetail(data.error) || t('probeStreamError'));
      const choice = data?.choices?.[0];
      if (typeof choice?.delta?.content === 'string') content += choice.delta.content;
      if (choice?.finish_reason === 'stop') finished = true;
    }
    if (!done || !finished || !content.trim()) throw failure(t('probeStreamIncomplete'));
    return;
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw failure(t('probeInvalidJson'));
  }
  if (!data || data.error) throw failure(providerDetail(data?.error) || t('probeInvalidResult'));
  const text =
    api === 'anthropic-messages'
      ? data.content?.find?.((part: { type: string }) => part?.type === 'text')?.text
      : api === 'google-generative-ai'
        ? data.candidates?.[0]?.content?.parts?.find?.((part: { text?: string }) => part?.text)
            ?.text
        : api === 'openai-responses'
          ? data.output
              ?.find?.((item: { type: string }) => item?.type === 'message')
              ?.content?.find?.((part: { type: string }) => part?.type === 'output_text')?.text
          : data.choices?.[0]?.message?.content;
  const completed =
    api === 'anthropic-messages'
      ? data.stop_reason === 'end_turn'
      : api === 'google-generative-ai'
        ? data.candidates?.[0]?.finishReason === 'STOP'
        : data.status === 'completed';
  if (!completed || typeof text !== 'string' || !text.trim()) throw failure(t('probeIncomplete'));
}
