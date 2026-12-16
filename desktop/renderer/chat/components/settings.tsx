import { localized } from '../../../shared/i18n';
import { t } from '../../locales/chat';
import { t as commonText } from '../../shared/locales/common';
import { EmptyResults } from '../../shared/components/empty-results';
import { SegmentedTabs } from '../../shared/components/segmented-tabs';
import { SettingsItem, type SettingsDetail } from '../../shared/components/settings-surface';
import { Icon } from '../../shared/icons/icon';
import { BeingModelSettings } from './being-model-settings';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ChatRuntime, ChatState } from '../models/chat';
import type { Preset } from '../../../shared/llm';
import { useModel } from '../../shared/hooks/use-model';
import { NavigationControls } from '../../shared/components/navigation-controls';

const baseUrls: Record<string, string> = {
  anthropic: 'https://api.anthropic.com',
  'openai-responses': 'https://api.openai.com/v1',
  deepseek: 'https://api.deepseek.com',
  kimi: 'https://api.moonshot.cn/v1',
  google: 'https://generativelanguage.googleapis.com',
  // Canonical self-hosted endpoint from loom-local a18812c (inferBaseUrl).
  'self-hosted': 'http://115.190.110.33:7860/v1',
};
const providerNames = localized((): Record<string, string> => ({
  anthropic: 'Anthropic',
  'openai-responses': 'OpenAI',
  openai: 'OpenAI',
  deepseek: 'DeepSeek',
  kimi: 'Kimi',
  google: 'Google',
  gemini: 'Google Gemini',
  groq: 'Groq',
  xai: 'xAI',
  glm: t('zhipu'),
  openrouter: 'OpenRouter',
  'self-hosted': t('selfHosted'),
  'portal-custom': t('customEndpoint'),
}));
const thinkingOptions = localized(() => [
  ['off', t('off')],
  ['low', t('low')],
  ['medium', t('medium')],
  ['high', t('high')],
]);
interface ModelDraft {
  preset: Preset;
  route: 'official' | 'openrouter';
  model: string;
  provider: string;
  baseUrl: string;
  apiKey: string;
  api?: string;
}

function LegacyChatSettings({
  state,
  runtime,
  open,
  close,
  back,
  target = 'Heart',
  onTarget,
  staged = false,
  pending = false,
  contentOnly = false,
  inlineEditing = false,
  onDetailChange,
  onBusy,
  copyPreset,
  catalogHint,
  onEnableSubagent,
  mobilePage = false,
}: {
  state: ChatState;
  runtime: Pick<ChatRuntime, 'loadLlmConfig' | 'applyConfigChange'> &
    Partial<Pick<ChatRuntime, 'request'>>;
  open: boolean;
  close: () => void;
  back?: () => void;
  target?: 'Heart' | 'subagent';
  onTarget?: (target: 'Heart' | 'subagent') => void;
  staged?: boolean;
  pending?: boolean;
  contentOnly?: boolean;
  inlineEditing?: boolean;
  onDetailChange?: (detail: SettingsDetail | null) => void;
  onBusy?: (busy: boolean) => void;
  copyPreset?: Preset;
  catalogHint?: string;
  onEnableSubagent?: () => Promise<void>;
  mobilePage?: boolean;
}) {
  useModel(state);
  const subagent = target === 'subagent';
  const fieldId = (name: string) => (contentOnly ? `${target}-${name}` : name);
  const [thinking, setThinking] = useState('medium');
  const [draft, setDraft] = useState<ModelDraft | null>(null);
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const [query, setQuery] = useState(''),
    [temperature, setTemperature] = useState(1);
  const keyInput = useRef<HTMLInputElement>(null),
    closeButton = useRef<HTMLButtonElement>(null);
  const draftTitle = draft?.preset.label;
  useLayoutEffect(() => {
    onDetailChange?.(
      draftTitle
        ? {
            id: `${target}/edit`,
            title: draftTitle,
            back: () => {
              setDraft(null);
              setError('');
            },
          }
        : null,
    );
    return () => onDetailChange?.(null);
  }, [draftTitle, target, onDetailChange]);
  useEffect(() => {
    if (open) {
      void runtime.loadLlmConfig();
      closeButton.current?.focus();
    } else {
      setDraft(null);
      setError('');
      setQuery('');
    }
  }, [open, runtime]);
  useEffect(() => setTemperature(state.config.temperature ?? 1), [state.config.temperature]);
  const presets = Array.isArray(state.config.presets) ? state.config.presets : [];
  const current = state.config.model
    ? presets.find(
        (p) =>
          p.model === state.config.model &&
          (!state.config.provider || p.provider === state.config.provider),
      )
    : undefined;
  const provider = state.config.provider || current?.provider;
  const search = query.trim().toLocaleLowerCase();
  const groups = new Map<string, Preset[]>();
  for (const preset of presets.filter(
    (p) =>
      p !== current &&
      [p.label, p.model, p.provider, providerNames()[p.provider] || '']
        .join(' ')
        .toLocaleLowerCase()
        .includes(search),
  )) {
    groups.set(preset.provider, [...(groups.get(preset.provider) || []), preset]);
  }
  const disabled = busy || state.configLoading;
  useEffect(() => {
    onBusy?.(busy);
  }, [busy, onBusy]);
  async function enableSubagent() {
    if (disabled || !onEnableSubagent) return;
    setBusy(true);
    state.configStatus = '';
    state.changed();
    try {
      await onEnableSubagent();
      state.config = { ...state.config, enabled: true };
      state.configStatus = t('subagentStarted');
      state.configStatusClass = 'success';
    } catch (error) {
      state.configStatus =
        error instanceof Error ? error.message : t('unableToStartSubagentTryAgain');
      state.configStatusClass = 'error';
    } finally {
      state.changed();
      setBusy(false);
    }
  }
  const Root = contentOnly ? 'section' : 'aside';
  function select(preset: Preset) {
    if (disabled) return;
    if (preset.provider === 'self-hosted' && !subagent) {
      void selectSelfHosted(preset);
      return;
    }
    setError('');
    setThinking(state.config.thinking || 'medium');
    setDraft({
      preset,
      model: preset.model,
      provider: subagent && preset.base_url ? 'portal-custom' : preset.provider,
      baseUrl: preset.base_url || baseUrls[preset.provider] || '',
      api: preset.api || 'openai-completions',
      apiKey: '',
      route: 'official',
    });
  }
  async function selectSelfHosted(preset: Preset) {
    setBusy(true);
    setDraft(null);
    setError('');
    try {
      await runtime.applyConfigChange({
        model: preset.model,
        provider: preset.provider,
        base_url: baseUrls['self-hosted'],
      });
      // applyConfigChange owns the confirmed config and error status.
      // Never promote a failed or rolled-back switch to the current model.
    } finally {
      setBusy(false);
    }
  }
  const custom = draft?.preset.id === '__custom';
  const update = (patch: Partial<ModelDraft>) =>
    setDraft((value) => (value ? { ...value, ...patch } : value));
  async function apply() {
    if (!draft || disabled) return;
    const model = (
      draft.route === 'openrouter' ? `${draft.preset.provider}/${draft.preset.model}` : draft.model
    ).trim();
    if (!model || (subagent && !draft.provider)) {
      setError(subagent ? t('chooseModelProvider') : t('enterTheModelName'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await runtime.applyConfigChange({
        model,
        ...(draft.provider.trim() ? { provider: draft.provider.trim() } : {}),
        ...((!subagent || draft.provider === 'portal-custom') && draft.baseUrl.trim()
          ? { base_url: draft.baseUrl.trim() }
          : {}),
        ...(subagent && draft.provider === 'portal-custom'
          ? { api: draft.api || 'openai-completions' }
          : {}),
        ...(subagent ? { thinking } : {}),
        ...(draft.apiKey.trim() ? { api_key: draft.apiKey.trim() } : {}),
      });
      if (result?.needs_key) {
        setError(result.error || t('enterTheProvidersApiKey'));
        keyInput.current?.focus();
      } else if (result?.ok) setDraft(null);
      else setError(state.configStatus || t('unableToSwitchCheckYourConnection'));
    } finally {
      setBusy(false);
    }
  }
  async function patch(value: Record<string, string | number>) {
    if (disabled) return;
    setBusy(true);
    try {
      await runtime.applyConfigChange(value);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Root
      id={contentOnly ? undefined : 'settings-panel'}
      className={contentOnly ? 'model-settings-content' : `side-panel${open ? ' active' : ''}`}
      inert={!open}
      aria-hidden={!open}
      aria-label={commonText('modelSettings')}
      data-mobile-page={mobilePage || undefined}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && (draft || !contentOnly)) {
          event.preventDefault();
          event.stopPropagation();
          if (disabled) return;
          if (draft) {
            setDraft(null);
            setError('');
          } else close();
        }
      }}
    >
      {!contentOnly && (
        <div className="settings-header panel-header">
          <div className="settings-heading-copy">
            <div className="settings-title-line">
              <h2 id={fieldId('settings-title')}>{commonText('modelSettings')}</h2>
              {!mobilePage && (
                <NavigationControls appearance="chat" back={disabled ? undefined : back} />
              )}
            </div>
            <p>
              {subagent
                ? staged
                  ? t('selectASubagentModelToInstall')
                  : t('configureTheModelForLocalSubagents')
                : t('chooseAModelForThisBeing')}
            </p>
          </div>
          <button
            ref={closeButton}
            className="btn-close"
            type="button"
            aria-label={mobilePage ? t('backToChat') : t('closeModelSettings')}
            onClick={close}
            disabled={disabled}
          >
            {mobilePage ? (
              <Icon
                name="back-wide"
                width="22"
                height="22"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
              />
            ) : (
              '✕'
            )}
          </button>
        </div>
      )}
      <div className="settings-body" aria-busy={disabled}>
        {onTarget && (
          <SegmentedTabs
            choice
            className="model-targets"
            label={t('configureModelFor')}
            value={target}
            options={[
              {
                value: 'Heart',
                label: t('beingModel'),
                disabled: disabled || staged,
                title: staged ? t('connectFirstToConfigureTheBeing') : undefined,
              },
              { value: 'subagent', label: 'subagent', disabled },
            ]}
            onChange={onTarget}
          />
        )}
        {subagent && state.config.enabled === false && !(onDetailChange && draft) && (
          <div className="subagent-disabled-notice" role="status">
            <strong>{t('subagentDisabled')}</strong>
            <p>{onEnableSubagent ? t('subagentSaved') : t('subagentDisabledHelp')}</p>
            {onEnableSubagent && (
              <button
                type="button"
                className="subagent-enable-button"
                disabled={disabled}
                onClick={() => {
                  void enableSubagent();
                }}
              >
                {busy ? t('starting') : t('startSubagent')}
              </button>
            )}
          </div>
        )}
        <div id={fieldId('llm-step1')} hidden={!!draft && !inlineEditing}>
          <section
            id={fieldId('llm-current')}
            className={`llm-current${subagent && state.config.enabled === false ? ' is-disabled' : ''}`}
            aria-label={t('currentModel')}
          >
            <div className="current-model-caption">
              <span className="model-indicator" />
              {subagent && state.config.enabled === false
                ? commonText('disabled')
                : pending
                  ? t('unsavedSettings')
                  : t('inUse')}
            </div>
            <h3 className="model-name">
              {current?.label ||
                state.config.model ||
                (state.configLoading ? t('loadingModel') : t('noModelConfigured'))}
            </h3>
            {state.config.model && (
              <div className="model-detail">
                {providerNames()[provider || ''] || provider || t('custom')}
                <span> / </span>
                {state.config.model}
              </div>
            )}
            {subagent && state.config.model && (
              <button
                type="button"
                className="llm-custom-link"
                disabled={disabled}
                onClick={() =>
                  select({
                    id: '__custom',
                    provider: state.config.provider || '',
                    model: state.config.model || '',
                    base_url: state.config.base_url,
                    api: state.config.api,
                    label: t('editSubagentModel'),
                  })
                }
              >
                {t('editSettings')}
              </button>
            )}
          </section>

          {subagent && (
            <SettingsItem label={t('useBeingsCurrentModel')} description={catalogHint}>
              <button
                type="button"
                className="secondary"
                aria-label={t('useBeingsCurrentModel')}
                disabled={disabled || !copyPreset}
                onClick={() => {
                  if (copyPreset) select(copyPreset);
                }}
              >
                {t('use')}
              </button>
            </SettingsItem>
          )}

          <section className="model-catalog" aria-labelledby={fieldId('model-catalog-title')}>
            <div className="settings-section-heading">
              <h3 id={fieldId('model-catalog-title')}>{t('switchModel')}</h3>
              <button
                className="llm-custom-link"
                type="button"
                disabled={disabled}
                onClick={() =>
                  select({
                    id: '__custom',
                    label: t('customModel'),
                    model: '',
                    provider: '',
                  })
                }
              >
                <span aria-hidden="true">＋</span> {t('custom')}
              </button>
            </div>
            <div className="model-search" hidden={!presets.length}>
              <Icon
                name="search"
                width="16"
                height="16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
              />
              <input
                type="search"
                aria-label={t('searchModels')}
                placeholder={t('searchModelsOrProviders')}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <div id={fieldId('llm-preset-list')} className="llm-list">
              {[...groups]
                .sort(([a], [b]) =>
                  a === b ? 0 : a === 'self-hosted' ? -1 : b === 'self-hosted' ? 1 : 0,
                )
                .map(([name, items]) => (
                  <div className="provider-group" key={name}>
                    <div className="provider-group-label">{providerNames()[name] || name}</div>
                    <div className="provider-items">
                      {items.map((preset) => (
                        <button
                          key={preset.id}
                          className="llm-item"
                          type="button"
                          disabled={disabled}
                          onClick={() => select(preset)}
                        >
                          <span className="model-option-name">{preset.label}</span>
                          <span className="model-option-detail">
                            {subagent
                              ? t('selectThisModel')
                              : preset.provider === 'self-hosted'
                                ? t('noKeyRequiredClickToSwitch')
                                : preset.has_key === false
                                  ? t('keyRequired')
                                  : t('selectThisModel')}
                            <span aria-hidden="true">↗</span>
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              {!groups.size &&
                (state.configLoading ? (
                  <p className="model-empty" role="status">
                    {t('loadingAvailableModels')}
                  </p>
                ) : search ? (
                  <EmptyResults
                    compact
                    title={t('noMatchingModels')}
                    description={t('tryAnotherModelOrProvider')}
                    action={{ label: commonText('clearSearch'), onClick: () => setQuery('') }}
                  />
                ) : (
                  <p className="model-empty">{t('noOtherPresetsAddACustom')}</p>
                ))}
            </div>
          </section>

          {!subagent && (
            <details className="model-parameters">
              <summary>
                <span>{t('generationParameters')}</span>
                <span className="parameter-summary">
                  {t('reasoningHeading')}{' '}
                  {thinkingOptions().find(
                    ([value]) => value === (state.config.thinking || 'medium'),
                  )?.[1] || state.config.thinking}
                  <Icon
                    name="chevron-down"
                    width="14"
                    height="14"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                  />
                </span>
              </summary>
              <div className="model-parameter">
                <div className="parameter-heading">
                  <span>{t('reasoningEffort')}</span>
                  <span className="parameter-hint">
                    {t('balanceResponseSpeedAndReasoningDepth')}
                  </span>
                </div>
                <div
                  className="toggle-group"
                  id={fieldId('cfg-thinking')}
                  role="group"
                  aria-label={t('reasoningEffort')}
                >
                  {thinkingOptions().map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      data-val={value}
                      className={(state.config.thinking || 'medium') === value ? 'active' : ''}
                      aria-pressed={(state.config.thinking || 'medium') === value}
                      disabled={disabled}
                      onClick={() => void patch({ thinking: value })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="model-parameter">
                <div className="parameter-heading">
                  <label htmlFor={fieldId('cfg-temperature')}>{t('responseRandomness')}</label>
                  <output id={fieldId('cfg-temperature-val')} htmlFor={fieldId('cfg-temperature')}>
                    {temperature.toFixed(1)}
                  </output>
                </div>
                <div className="slider-row">
                  <input
                    type="range"
                    id={fieldId('cfg-temperature')}
                    min="0"
                    max="1"
                    step="0.1"
                    value={temperature}
                    disabled={disabled}
                    onChange={(event) => setTemperature(Number(event.target.value))}
                    onPointerUp={(event) =>
                      void patch({
                        temperature: Number(event.currentTarget.value),
                      })
                    }
                    onKeyUp={(event) => {
                      if (
                        ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(
                          event.key,
                        )
                      )
                        void patch({
                          temperature: Number(event.currentTarget.value),
                        });
                    }}
                  />
                </div>
                <div className="parameter-scale">
                  <span>{t('moreConsistent')}</span>
                  <span>{t('moreVaried')}</span>
                </div>
              </div>
            </details>
          )}
          {!subagent && (
            <button
              className="btn-rollback"
              type="button"
              disabled={disabled}
              onClick={() => void patch({ rollback: 'true' })}
            >
              <span aria-hidden="true">↶</span> {t('restoreLastWorkingSettings')}
            </button>
          )}
        </div>

        {draft && (
          <div
            id={fieldId('llm-step2')}
            aria-labelledby={fieldId('step2-title')}
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' &&
                event.target instanceof HTMLInputElement &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                void apply();
              }
            }}
          >
            <button
              className="step2-back"
              hidden={Boolean(onDetailChange)}
              type="button"
              disabled={busy}
              onClick={() => {
                setDraft(null);
                setError('');
              }}
              aria-label={inlineEditing ? t('collapseSettings') : t('backToModelList')}
            >
              {inlineEditing ? t('collapseSettings') : t('backToModelsArrow')}
            </button>
            <div className="model-form-heading">
              <h3 id={fieldId('step2-title')} hidden={Boolean(onDetailChange)}>
                {draft.preset.label}
              </h3>
              <p>
                {subagent
                  ? t('copiedModelSettings')
                  : custom
                    ? t('enterTheModelNameAndProvider')
                    : t('confirmTheConnectionMethodToApply')}
              </p>
            </div>
            <div
              className="settings-section"
              id={fieldId('s2-model-section')}
              hidden={!custom && !subagent}
            >
              <label className="field-label" htmlFor={fieldId('s2-model')}>
                {t('modelName')}
              </label>
              <input
                id={fieldId('s2-model')}
                className="field-input"
                placeholder={t('modelIdSuppliedByTheProvider')}
                value={draft.model}
                onChange={(event) => update({ model: event.target.value })}
                disabled={disabled}
                autoComplete="off"
              />
            </div>
            <div
              className="settings-section"
              id={fieldId('s2-route-section')}
              hidden={custom || subagent}
            >
              <span className="field-label">{t('connectionMethod')}</span>
              <div
                className="toggle-group"
                id={fieldId('s2-route')}
                role="group"
                aria-label={t('connectionMethod')}
              >
                {(['official', 'openrouter'] as const).map((route) => (
                  <button
                    type="button"
                    key={route}
                    data-val={route}
                    className={draft.route === route ? 'active' : ''}
                    aria-pressed={draft.route === route}
                    disabled={disabled}
                    onClick={() =>
                      update({
                        route,
                        apiKey: route === draft.route ? draft.apiKey : '',
                        provider: route === 'openrouter' ? 'openrouter' : draft.preset.provider,
                        baseUrl:
                          route === 'openrouter'
                            ? 'https://openrouter.ai/api/v1'
                            : baseUrls[draft.preset.provider] || '',
                      })
                    }
                  >
                    {route === 'official' ? t('directToProvider') : 'OpenRouter'}
                  </button>
                ))}
              </div>
            </div>
            <div className="settings-section">
              <label className="field-label" htmlFor={fieldId('s2-provider')}>
                {t('provider')}
              </label>
              {subagent ? (
                <select
                  id={fieldId('s2-provider')}
                  className="field-input"
                  value={draft.provider}
                  disabled={disabled}
                  onChange={(event) => update({ provider: event.target.value, apiKey: '' })}
                >
                  <option value="" disabled>
                    {t('selectProvider')}
                  </option>
                  {[
                    'anthropic',
                    'openai',
                    'openrouter',
                    'gemini',
                    'groq',
                    'xai',
                    'portal-custom',
                  ].map((value) => (
                    <option key={value} value={value}>
                      {value === 'portal-custom'
                        ? t('customEndpoint')
                        : providerNames()[value] || value}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id={fieldId('s2-provider')}
                  className="field-input"
                  placeholder={t('eGOpenaiResponses')}
                  readOnly={!custom}
                  value={draft.provider}
                  disabled={disabled}
                  onChange={(event) => update({ provider: event.target.value })}
                  autoComplete="off"
                />
              )}
            </div>
            <div
              className="settings-section"
              hidden={subagent && draft.provider !== 'portal-custom'}
            >
              <label className="field-label" htmlFor={fieldId('s2-base-url')}>
                {t('endpoint')}
              </label>
              <input
                id={fieldId('s2-base-url')}
                className="field-input"
                placeholder="https://…"
                readOnly={!custom && !subagent}
                value={draft.baseUrl}
                disabled={disabled}
                onChange={(event) => update({ baseUrl: event.target.value })}
                spellCheck={false}
                autoComplete="off"
              />
            </div>
            <div className="settings-section">
              <label className="field-label" htmlFor={fieldId('s2-api-key')}>
                {t('apiKey')}
              </label>
              <input
                ref={keyInput}
                id={fieldId('s2-api-key')}
                className="field-input"
                type="password"
                autoComplete="off"
                placeholder={t('enterApiKey')}
                value={draft.apiKey}
                disabled={disabled}
                onChange={(event) => update({ apiKey: event.target.value })}
              />
              <p id={fieldId('s2-key-hint')} className="hint">
                {subagent
                  ? t('localKeyReuse')
                  : custom || draft.route === 'openrouter'
                    ? t('enterTheProvidersKeyOrLeave')
                    : draft.preset.has_key === false
                      ? t('thisProviderNeedsAKeyEnter')
                      : draft.preset.has_key
                        ? t('keyConfiguredLeaveBlankToReuse')
                        : t('enterANewKeyToUpdate')}
              </p>
            </div>
            {subagent && draft.provider === 'portal-custom' && (
              <div className="settings-section">
                <label className="field-label" htmlFor={fieldId('s2-api')}>
                  {t('apiProtocol')}
                </label>
                <select
                  id={fieldId('s2-api')}
                  className="field-input"
                  value={draft.api}
                  disabled={disabled}
                  onChange={(event) => update({ api: event.target.value })}
                >
                  {[
                    'openai-completions',
                    'openai-responses',
                    'anthropic-messages',
                    'google-generative-ai',
                  ].map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {subagent && (
              <div className="settings-section">
                <label className="field-label" htmlFor={fieldId('subagent-thinking')}>
                  {t('reasoningEffort')}
                </label>
                <select
                  id={fieldId('subagent-thinking')}
                  className="field-input"
                  value={thinking}
                  disabled={disabled}
                  onChange={(event) => setThinking(event.target.value)}
                >
                  {['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
                <p className="hint">
                  {staged
                    ? inlineEditing
                      ? t('savePendingChangesAtTheTop')
                      : t('saveModelSettings')
                    : t('portalRestart')}
                </p>
              </div>
            )}
            {error && (
              <div id={fieldId('s2-error')} className="step2-error" role="alert">
                {error}
              </div>
            )}
            <div className="settings-actions">
              <button
                id={fieldId('s2-apply')}
                type="button"
                className="btn-apply"
                disabled={disabled}
                onClick={() => void apply()}
              >
                {busy
                  ? t('applying')
                  : subagent && staged
                    ? inlineEditing
                      ? t('addToPendingChanges')
                      : t('useSettingsAndReturn')
                    : t('saveAndUse')}
              </button>
            </div>
          </div>
        )}
        {state.configStatus && !draft && (
          <div id={fieldId('cfg-status')} className={state.configStatusClass} role="status">
            {state.configStatus}
          </div>
        )}
      </div>
    </Root>
  );
}

export function ChatSettings(props: Parameters<typeof LegacyChatSettings>[0]) {
  if (props.target === 'subagent' || !props.runtime.request)
    return <LegacyChatSettings {...props} />;
  return <BeingModelSettings {...props} fallback={<LegacyChatSettings {...props} />} />;
}
