import type { TomlTable } from 'smol-toml';
import { defaultThinkingLevels, type DefaultThinking } from '../../shared/subagent/model';
import type { SubagentSetup } from '../../shared/subagent/tasks';
import { t } from '../locales/subagent';

export type Model = Omit<SubagentSetup, 'enabled' | 'api_key'> & { api_key?: string };
export type StoredProfile = Model & {
  id: string;
  name: string;
  self_hosted: boolean;
  desktop_fallback_from?: string;
};

export function readProfiles(value: unknown, defaultId: unknown): StoredProfile[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(t('configReadFailed'));
  const ids = new Set<string>();
  for (const p of value) {
    if (
      !p ||
      typeof p.id !== 'string' ||
      !p.id ||
      ids.has(p.id) ||
      typeof p.name !== 'string' ||
      typeof p.self_hosted !== 'boolean' ||
      typeof p.provider !== 'string' ||
      !p.provider ||
      typeof p.model !== 'string' ||
      (!p.model &&
        !(p.self_hosted && p.provider === 'portal-custom' && p.api === 'openai-completions')) ||
      typeof p.thinking !== 'string' ||
      (p.self_hosted && !defaultThinkingLevels.includes(p.thinking)) ||
      ['api_key', 'api', 'base_url', 'desktop_fallback_from'].some(
        (key) => p[key] !== undefined && typeof p[key] !== 'string',
      )
    )
      throw new Error(t('configReadFailed'));
    ids.add(p.id);
  }
  if (ids.size && (typeof defaultId !== 'string' || !ids.has(defaultId)))
    throw new Error(t('configReadFailed'));
  return value;
}

export type PrivateSubagent = {
  max_concurrent?: number;
  default_thinking?: DefaultThinking;
  enabled?: boolean;
  desktop_retry_sync?: boolean;
  inherit_model?: boolean;
  model_source?: string;
  inherited_from?: string;
  desktop_home_owner?: string;
  validated_at?: number;
  model?: Partial<Model>;
  self_hosted_gateway?: Model;
  profiles?: StoredProfile[];
  default_profile?: string;
};

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)
    ? (value as Record<string, unknown>)
    : {};
}

// TOML is an external boundary. Validate the fields Desktop consumes once.
export function privateSubagent(document: TomlTable): PrivateSubagent {
  const sub = record(document.subagent);
  const model = record(sub.model);
  if (
    (document.subagent !== undefined && sub !== document.subagent) ||
    (sub.model !== undefined && model !== sub.model) ||
    ['enabled', 'desktop_retry_sync', 'inherit_model'].some(
      (key) => sub[key] !== undefined && typeof sub[key] !== 'boolean',
    ) ||
    ['model_source', 'inherited_from', 'desktop_home_owner', 'default_profile'].some(
      (key) => sub[key] !== undefined && typeof sub[key] !== 'string',
    ) ||
    (sub.max_concurrent !== undefined &&
      (!Number.isSafeInteger(sub.max_concurrent) || Number(sub.max_concurrent) < 0)) ||
    (sub.default_thinking !== undefined &&
      !defaultThinkingLevels.includes(sub.default_thinking as DefaultThinking)) ||
    (sub.validated_at !== undefined &&
      (typeof sub.validated_at !== 'number' || !Number.isFinite(sub.validated_at))) ||
    ['provider', 'model', 'base_url', 'api', 'thinking', 'api_key'].some(
      (key) => model[key] !== undefined && typeof model[key] !== 'string',
    )
  )
    throw new Error(t('configReadFailed'));
  const profiles = readProfiles(sub.profiles, sub.default_profile);
  return { ...sub, model, profiles } as PrivateSubagent;
}
