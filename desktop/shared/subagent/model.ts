import type { SubagentSetup } from './tasks';

export const defaultThinkingLevels = ['off', 'low', 'medium', 'high'] as const;
export type DefaultThinking = (typeof defaultThinkingLevels)[number];

export const defaultSelfHostedModelId = 'glm5.3flash';

export function defaultSubagentModel(
  being: string,
  thinking: DefaultThinking = 'medium',
  model = defaultSelfHostedModelId,
) {
  return {
    provider: 'portal-custom',
    model,
    api: 'openai-completions',
    base_url: `https://101.132.86.87/llm/${being}/v1`,
    thinking,
  };
}

// Some routes behind the same gateway accept only the named OpenAI effort.
export function needsNamedMedium(body: string, error: string) {
  return (
    /reasoning_effort: Invalid option: expected one of[^}]*medium/i.test(error) &&
    JSON.parse(body).reasoning_effort === 50
  );
}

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
  model: Pick<SubagentSetup, 'provider' | 'model' | 'base_url' | 'api'> & { thinking?: string },
) {
  const [baseUrl, api] =
    model.provider === 'portal-custom' ? [model.base_url!, model.api!] : providers[model.provider];
  const base = baseUrl.replace(/\/+$/, '');
  const route =
    api === 'anthropic-messages'
      ? '/v1/messages'
      : api === 'google-generative-ai'
        ? `${/\/v1(?:alpha|beta)?$/.test(base) ? '' : '/v1beta'}/models/${encodeURIComponent(model.model)}:generateContent`
        : api === 'openai-responses'
          ? '/responses'
          : '/chat/completions';
  const prompt = 'Reply with exactly OK.';
  const gatewayEffort: Record<string, number | string> = {
    off: 'none',
    minimal: 'low',
    medium: 50,
    xhigh: 'max',
  };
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
    default:
      // Ask for text only: some gateways return tool calls whenever tools are
      // advertised, even with tool_choice set to 'none'.
      body = {
        model: model.model,
        messages: [{ role: 'user', content: prompt }],
        ...(/^https:\/\/101\.132\.86\.87\/llm\/[\w-]+\/v1\/?$/.test(base) &&
        model.model === defaultSelfHostedModelId &&
        model.thinking
          ? { reasoning_effort: gatewayEffort[model.thinking] ?? model.thinking, max_tokens: 2048 }
          : { max_tokens: 64 }),
        stream: true,
        stream_options: { include_usage: true },
      };
  }
  return { api, url: base + route, body: JSON.stringify(body) };
}
