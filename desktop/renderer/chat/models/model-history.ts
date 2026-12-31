import { localized } from '../../../shared/i18n';
import type { LlmConfig, LlmHistoryEntry } from '../../../shared/llm';
import { t } from '../../locales/chat';

export const customProtocols = localized(
  () =>
    new Map([
      ['openai', t('openaiCompatible')],
      ['anthropic', 'Anthropic'],
      ['google', 'Google'],
      ['openai-responses', 'OpenAI Responses'],
    ]),
);

function endpoint(value?: string) {
  return typeof value === 'string' ? value.trim().replace(/\/+$/, '') : '';
}

export function customModelId({ provider, model, base_url }: LlmConfig) {
  return JSON.stringify([provider, model, endpoint(base_url)]);
}

// Heart stores the wire protocol as provider, even when the user chose Custom.
// Only a matching route endpoint can turn such a record into a catalog recent.
export function modelHistory(
  history: LlmConfig['history'],
  routes: { id: string; base_url?: string }[],
) {
  const catalog: LlmHistoryEntry[] = [];
  const custom = new Map<string, Required<LlmHistoryEntry>>();
  for (const item of Array.isArray(history) ? history : []) {
    if (typeof item?.provider !== 'string' || typeof item.model !== 'string') continue;
    const provider = item.provider.trim();
    const model = item.model.trim();
    if (!provider || !model) continue;
    if (!item.base_url || !customProtocols().has(provider)) {
      catalog.push({ provider, model });
      continue;
    }
    if (typeof item.base_url !== 'string') continue;
    const base_url = item.base_url.trim();
    const route = routes.find((route) => route.id === provider);
    if (endpoint(route?.base_url) === endpoint(base_url)) {
      catalog.push({ provider, model });
      continue;
    }
    if (!URL.canParse(base_url)) continue;
    const url = new URL(base_url);
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.hash ||
      [...url.searchParams.keys()].some((key) =>
        /token|secret|password|api[-_]?key|authorization|^key$/i.test(key),
      )
    )
      continue;
    const entry = { provider, model, base_url };
    const id = customModelId(entry);
    if (!custom.has(id)) custom.set(id, entry);
  }
  return { catalog, custom };
}
