import { localized } from '../../../shared/i18n';
import type { SaveSettings } from '../../../shared/types';
import type {
  SubagentConfig,
  SubagentProfile,
  SubagentSetup,
} from '../../../shared/subagent/tasks';
import { defaultThinkingLevels } from '../../../shared/subagent/model';
import { t } from '../../locales/portal';
import { t as commonText } from '../../shared/locales/common';

export type ModelPatch = Pick<
  SaveSettings,
  | 'subagentSetup'
  | 'subagentProfile'
  | 'subagentSelfHostedModel'
  | 'subagentInherit'
  | 'subagentConcurrency'
  | 'subagentDefaultThinking'
>;

export const thinkingLabels = localized((): Record<string, string> => ({
  off: commonText('close'),
  minimal: t('minimal'),
  low: t('low'),
  medium: t('medium'),
  high: t('high'),
  xhigh: t('veryHigh'),
  max: t('maximum'),
}));

export type ModelEditorTarget =
  | { action: 'current'; config: SubagentConfig }
  | { action: 'add' }
  | { action: 'edit'; profile: SubagentProfile };

export function customModel(source?: SubagentProfile | SubagentConfig): SubagentSetup {
  const provider = source?.provider || 'portal-custom';
  return {
    provider,
    model: source?.model || '',
    base_url: provider === 'portal-custom' ? source?.base_url || '' : '',
    api: (provider === 'portal-custom' && source?.api) || 'openai-completions',
    api_key: '',
    thinking: source?.thinking || 'medium',
  };
}

export function modelDraft(source?: SubagentProfile | SubagentConfig) {
  const inherit = !!source && ('selfHosted' in source ? source.selfHosted : source.inherit_model);
  const thinking = source && 'inherit_model' in source ? source.default_thinking : source?.thinking;
  return {
    inherit,
    selfHostedModel: (inherit && source?.model) || '',
    defaultThinking: defaultThinkingLevels.find((level) => level === thinking) ?? 'medium',
    custom: customModel(inherit ? undefined : source),
  };
}

export function modelPatch(draft: ReturnType<typeof modelDraft>): ModelPatch {
  if (draft.inherit) {
    return {
      subagentInherit: true,
      subagentSelfHostedModel: draft.selfHostedModel,
      subagentDefaultThinking: draft.defaultThinking,
    };
  }
  const { provider, model, api, base_url, api_key, thinking } = draft.custom;
  return {
    subagentInherit: false,
    subagentSetup: {
      provider,
      model: model.trim(),
      api_key,
      thinking,
      ...(provider === 'portal-custom' && { base_url: base_url?.trim(), api }),
    },
  };
}

export function endpointId(model: Pick<SubagentSetup, 'provider' | 'base_url' | 'api'>) {
  return model.provider === 'portal-custom'
    ? `${model.base_url?.trim().replace(/\/+$/, '')} · ${model.api}`
    : model.provider;
}
