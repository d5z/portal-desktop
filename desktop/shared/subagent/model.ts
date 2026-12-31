import type { SubagentConfig, SubagentSetup } from './tasks';
import { HEART_PROXY_ENV } from '../environment';

export const defaultThinkingLevels = ['off', 'low', 'medium', 'high'] as const;
export type DefaultThinking = (typeof defaultThinkingLevels)[number];

export const defaultSelfHostedModelId = HEART_PROXY_ENV === 'cn' ? 'default' : 'glm5.3flash';

// An empty ID is a local preference. The gateway rejects it on the wire.
export function gatewayRequestModel(model: string, environment: typeof HEART_PROXY_ENV) {
  return environment === 'cn' ? 'default' : model || undefined;
}

export const subagentGatewayOrigin = 'https://101.132.86.87';

export function subagentGatewayPath(being: string) {
  return `/llm/${being}/v1`;
}

export function validSelfHostedModel(id: unknown): id is string {
  return typeof id === 'string' && !!id && id.length <= 256 && !/[\s\p{Cc}]/u.test(id);
}

export function hasSubagentModel(config: SubagentConfig) {
  return Boolean(
    config.provider &&
    (config.model || config.profiles?.some((p) => p.isDefault && p.selfHosted && p.model === '')),
  );
}

export async function readSelfHostedCatalog(response: Response) {
  if (!response.ok) return null;
  const list = await response.json();
  if (list?.object !== 'list' || !Array.isArray(list.data)) return null;
  const ids = new Set<string>();
  for (const entry of list.data) {
    const id = entry?.id;
    if (validSelfHostedModel(id)) ids.add(id);
  }
  return [...ids];
}

export function defaultSubagentModel(
  being: string,
  thinking: DefaultThinking = 'medium',
  model = defaultSelfHostedModelId,
) {
  return {
    provider: 'portal-custom',
    model,
    api: 'openai-completions',
    base_url: subagentGatewayOrigin + subagentGatewayPath(being),
    thinking,
  };
}

export function requiresThinking(model: string) {
  return model === 'glm5.4' || model === 'minimaxm4';
}

// The gateway's named levels correspond to 50, 75 and 100.
const gatewayEffort: Record<string, string> = {
  off: 'none',
  minimal: 'low',
  low: 'low',
  medium: 'high',
  high: 'max',
  xhigh: 'max',
  max: 'max',
};

const providers: Record<string, [string, string]> = {
  openai: ['https://api.openai.com/v1', 'openai-completions'],
  openrouter: ['https://openrouter.ai/api/v1', 'openai-completions'],
  anthropic: ['https://api.anthropic.com', 'anthropic-messages'],
  groq: ['https://api.groq.com/openai/v1', 'openai-completions'],
  xai: ['https://api.x.ai/v1', 'openai-completions'],
  google: ['https://generativelanguage.googleapis.com', 'google-generative-ai'],
  gemini: ['https://generativelanguage.googleapis.com', 'google-generative-ai'],
};

export function providerBaseUrl(provider: string) {
  return providers[provider]?.[0] || provider;
}

/** The probe and its renderer-visible relay share the exact upstream request. */
export function subagentModelRequest(
  model: Pick<SubagentSetup, 'provider' | 'model' | 'base_url' | 'api'> & {
    thinking?: string;
    self_hosted?: boolean;
  },
) {
  const [baseUrl, api] =
    model.provider === 'portal-custom' ? [model.base_url!, model.api!] : providers[model.provider];
  const base = baseUrl.replace(/\/+$/, '');
  const gateway =
    api === 'openai-completions' &&
    base.startsWith(subagentGatewayOrigin) &&
    /^\/llm\/[\w-]{1,128}\/v1$/.test(base.slice(subagentGatewayOrigin.length));
  const route =
    api === 'anthropic-messages'
      ? '/v1/messages'
      : api === 'google-generative-ai'
        ? `${/\/v1(?:alpha|beta)?$/.test(base) ? '' : '/v1beta'}/models/${encodeURIComponent(model.model)}:generateContent`
        : api === 'openai-responses'
          ? '/responses'
          : '/chat/completions';
  const prompt = 'Reply with exactly OK.';
  let body: unknown;
  switch (api) {
    case 'anthropic-messages':
      body = {
        model: model.model,
        max_tokens: 2048,
        messages: [{ role: 'user', content: prompt }],
      };
      break;
    case 'google-generative-ai':
      body = {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { maxOutputTokens: 2048 },
      };
      break;
    case 'openai-responses':
      body = { model: model.model, input: prompt, max_output_tokens: 2048, store: false };
      break;
    default: {
      // Ask for text only: some gateways return tool calls whenever tools are
      // advertised, even with tool_choice set to 'none'.
      const id =
        gateway && model.self_hosted
          ? gatewayRequestModel(model.model, HEART_PROXY_ENV)
          : model.model;
      body = {
        model: id,
        messages: [{ role: 'user', content: prompt }],
        // Reasoning tokens count toward the limit even for a one-word reply.
        max_tokens: gateway ? 2048 : 64,
        ...(gateway && model.thinking
          ? {
              reasoning_effort:
                model.thinking === 'off' && requiresThinking(model.model)
                  ? 'low'
                  : gatewayEffort[model.thinking],
            }
          : {}),
        stream: true,
        stream_options: { include_usage: true },
      };
    }
  }
  return { api, gateway, url: base + route, body: JSON.stringify(body) };
}
