import { t } from '../../locales/portal';
import { llmCatalogPath, llmPaths, type LlmConfig, type Preset } from '../../../shared/llm';
import { defaultSelfHostedModelId } from '../../../shared/subagent/model';
import { beingModelRequest, readLlmResponse } from '../../shared/services/being-model';

const endpoints: Record<string, [string, string]> = {
  anthropic: ['https://api.anthropic.com', 'anthropic-messages'],
  openai: ['https://api.openai.com/v1', 'openai-responses'],
  'openai-responses': ['https://api.openai.com/v1', 'openai-responses'],
  openrouter: ['https://openrouter.ai/api/v1', 'openai-completions'],
  google: ['https://generativelanguage.googleapis.com/v1beta', 'google-generative-ai'],
  gemini: ['https://generativelanguage.googleapis.com/v1beta', 'google-generative-ai'],
  deepseek: ['https://api.deepseek.com', 'openai-completions'],
  kimi: ['https://api.moonshot.cn/v1', 'openai-completions'],
  glm: ['https://open.bigmodel.cn/api/paas/v4', 'openai-completions'],
};
export function subagentCatalog(config: LlmConfig): {
  presets: Preset[];
  current?: Preset;
  copyBlockedReason?: string;
} {
  const convert = (preset: Preset): Preset | undefined => {
    if (preset.provider === 'self-hosted') return;
    const defaults = endpoints[preset.provider];
    const base_url = preset.base_url || defaults?.[0];
    const api = preset.api || defaults?.[1] || (base_url ? 'openai-completions' : undefined);
    if (!base_url || !api || !preset.model) return;
    // Remote saved keys are not local credentials. Only copy public connection fields.
    return {
      id: preset.id,
      label: preset.label,
      model: preset.model,
      provider: preset.provider,
      base_url,
      api,
    };
  };
  const presets = (config.presets || []).flatMap((p) => {
    const item = convert(p);
    return item ? [item] : [];
  });
  const selected = (config.presets || []).find(
    (p) => p.model === config.model && (!config.provider || p.provider === config.provider),
  );
  const current = config.model
    ? convert({
        id: 'being-current',
        label: selected?.label || config.model,
        model: config.model,
        provider: config.provider || selected?.provider || 'custom',
        base_url: config.base_url || selected?.base_url,
        api: config.api || selected?.api,
      })
    : undefined;
  const selfHosted = (config.provider || selected?.provider) === 'self-hosted';
  return {
    presets,
    current,
    ...(selfHosted ? { copyBlockedReason: t('thisBeingUsesASelfHosted') } : {}),
  };
}

export function selfHostedModelIds(presets: Preset[] | undefined, catalog: string[]) {
  const models = new Set([defaultSelfHostedModelId]);
  for (const preset of Array.isArray(presets) ? presets : []) {
    if (
      preset?.provider === 'self-hosted' &&
      typeof preset.model === 'string' &&
      preset.model.trim()
    )
      models.add(preset.model.trim());
  }
  for (const id of catalog) models.add(id);
  return [...models];
}

export async function selfHostedCatalog(endpoint: string, signal: AbortSignal) {
  const routes = await beingModelRequest(endpoint, llmPaths.routes, { signal });
  if (!routes.ok) return [];
  const { routes: items } = await readLlmResponse<{ routes: { id: string }[] }>(routes);
  if (signal.aborted || !Array.isArray(items) || !items.some((item) => item.id === 'self-hosted'))
    return [];
  const response = await beingModelRequest(endpoint, llmCatalogPath('self-hosted'), { signal });
  if (!response.ok) return [];
  const { models } = await readLlmResponse<{ models: { id: string }[] }>(response);
  return Array.isArray(models)
    ? models.flatMap(({ id }) => (typeof id === 'string' && id ? [id] : []))
    : [];
}
