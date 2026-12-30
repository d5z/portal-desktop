import { useEffect, useRef, useState } from 'react';
import {
  defaultSelfHostedModelId,
  defaultThinkingLevels,
  hasSubagentModel,
  requiresThinking,
  type DefaultThinking,
} from '../../../shared/subagent/model';
import type { SubagentProfile, SubagentSetup } from '../../../shared/subagent/tasks';
import { workRunGroupLimit } from '../../../shared/work/executor';
import { t } from '../../locales/portal';
import { SettingsField } from '../../shared/components/settings-surface';
import { t as commonText } from '../../shared/locales/common';
import {
  customModel,
  endpointId,
  modelDraft,
  modelPatch,
  thinkingLabels,
  type ModelEditorTarget,
  type ModelPatch,
} from '../models/model-profiles';
import { selfHostedCatalog } from '../models/catalog';
import styles from './model-profiles.module.scss';

export function ModelEditor({
  target,
  endpoint,
  profiles,
  being,
  active,
  busy,
  error,
  onCancel,
  onSave,
}: {
  target: ModelEditorTarget;
  endpoint: string;
  profiles: SubagentProfile[];
  being: string;
  active: boolean;
  busy: boolean;
  error: string;
  onCancel: () => void;
  onSave: (patch: ModelPatch) => void;
}) {
  const source = useRef<HTMLSelectElement>(null);
  const editing = target.action === 'edit' ? target.profile : undefined;
  const current = target.action === 'current' ? target.config : undefined;
  const [name, setName] = useState(editing && editing.name !== editing.model ? editing.name : '');
  const [draft, setDraft] = useState(() => modelDraft(current || editing));
  const [concurrency, setConcurrency] = useState(
    String(current?.max_concurrent ?? workRunGroupLimit),
  );
  const { inherit, custom } = draft;
  const [catalog, setCatalog] = useState<string[] | null>();
  useEffect(() => {
    if (!active || !current || !endpoint || !being) return;
    const controller = new AbortController();
    const { signal } = controller;
    void selfHostedCatalog(being, endpoint, signal)
      .catch(() => null)
      .then((ids) => {
        if (!signal.aborted) setCatalog(ids);
      });
    return () => controller.abort();
  }, [active, current, endpoint, being]);
  const loading = !!current && !!being && !!endpoint && catalog === undefined;
  const models = catalog ?? [];
  const savedGatewayDefault = current?.model === '' && hasSubagentModel(current);
  const suggestedModel = models.includes(defaultSelfHostedModelId)
    ? defaultSelfHostedModelId
    : models[0];
  const selfHostedModel = models.length
    ? draft.selfHostedModel || (savedGatewayDefault ? '' : suggestedModel)
    : '';
  const description = models.length ? t('subagentModelHint') : undefined;

  const alwaysThinks = inherit && requiresThinking(selfHostedModel);
  const defaultThinking =
    alwaysThinks && draft.defaultThinking === 'off' ? 'low' : draft.defaultThinking;
  const updateCustom = (patch: Partial<SubagentSetup>) =>
    setDraft((previous) => ({ ...previous, custom: { ...previous.custom, ...patch } }));
  const customProfiles = profiles.filter((p) => !p.selfHosted);
  const endpoints = new Map(
    customProfiles.filter((p) => p.api_key_configured).map((p) => [endpointId(p), p]),
  );
  const selected = endpoints.get(endpointId(custom));
  const selectedProfile = customProfiles.find(
    (p) => p.model === custom.model && endpointId(p) === endpointId(custom),
  );
  const displayName = name.trim() || (inherit ? selfHostedModel : custom.model.trim());
  const unchanged =
    editing &&
    displayName === editing.name &&
    !custom.api_key &&
    endpointId(custom) === endpointId(editing) &&
    custom.model.trim() === editing.model &&
    custom.thinking === editing.thinking;
  useEffect(() => {
    if (active) source.current?.focus({ preventScroll: true });
  }, [active]);

  const submit = () => {
    if (inherit && loading) return;
    const patch = modelPatch({ ...draft, selfHostedModel, defaultThinking });
    if (target.action === 'current') patch.subagentConcurrency = Number(concurrency);
    else
      patch.subagentProfile = {
        action: target.action,
        endpoint,
        ...(editing && { id: editing.id }),
        name: displayName,
      };
    onSave(patch);
  };
  return (
    <form
      className={styles.editor}
      aria-label={t('subagentSettings')}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {current && (
        <SettingsField
          htmlFor="subagent-source"
          label={t('defaultSubagentModel')}
          descriptionId="subagent-source-help"
          description={description}
        >
          <select
            ref={source}
            id="subagent-source"
            aria-describedby={description && 'subagent-source-help'}
            value={inherit ? 'hosted:' + selfHostedModel : (selectedProfile?.id ?? 'custom')}
            onChange={(event) => {
              const choice = event.target.value;
              if (choice.startsWith('hosted:')) {
                setDraft({
                  ...draft,
                  inherit: true,
                  selfHostedModel: choice.slice('hosted:'.length),
                  custom: customModel(),
                });
              } else {
                const profile = customProfiles.find((p) => p.id === choice);
                setDraft({ ...draft, inherit: false, custom: customModel(profile) });
              }
            }}
            disabled={busy}
          >
            {(!models.length || savedGatewayDefault) && (
              <option value="hosted:" disabled={loading}>
                {loading ? t('loadingModels') : t('gatewayDefaultModel')}
              </option>
            )}
            {models.length > 0 && (
              <optgroup label={t('selfHosted')}>
                {selfHostedModel && !models.includes(selfHostedModel) && (
                  <option value={'hosted:' + selfHostedModel}>{selfHostedModel}</option>
                )}
                {models.map((model) => (
                  <option key={model} value={'hosted:' + model}>
                    {model}
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label={t('customModels')}>
              {customProfiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name === p.model ? p.model : p.name + ' · ' + p.model}
                </option>
              ))}
              <option value="custom">{t('newCustomModel')}</option>
            </optgroup>
          </select>
        </SettingsField>
      )}
      {!inherit && (
        <>
          {endpoints.size > 0 && (
            <SettingsField htmlFor="subagent-saved-endpoint" label={t('savedEndpoint')}>
              <select
                id="subagent-saved-endpoint"
                value={selected ? endpointId(selected) : ''}
                disabled={busy}
                onChange={(event) => {
                  const next = customModel(endpoints.get(event.target.value));
                  setDraft({
                    ...draft,
                    custom: { ...next, model: custom.model, thinking: custom.thinking },
                  });
                }}
              >
                <option value="">{t('newEndpoint')}</option>
                {[...endpoints.keys()].map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))}
              </select>
            </SettingsField>
          )}
          <div className={styles.pair}>
            <SettingsField htmlFor="subagent-custom-provider" label={t('provider')}>
              <select
                ref={current ? undefined : source}
                id="subagent-custom-provider"
                value={custom.provider || 'portal-custom'}
                onChange={(event) => updateCustom({ provider: event.target.value, api_key: '' })}
                disabled={busy}
              >
                {[
                  'portal-custom',
                  'openrouter',
                  'openai',
                  'anthropic',
                  'google',
                  'gemini',
                  'groq',
                  'xai',
                ].map((value) => (
                  <option key={value} value={value}>
                    {value === 'portal-custom' ? t('customEndpoint') : value}
                  </option>
                ))}
              </select>
            </SettingsField>
            <SettingsField htmlFor="subagent-custom-model" label={t('modelName')}>
              <input
                id="subagent-custom-model"
                required
                value={custom.model}
                onChange={(event) => updateCustom({ model: event.target.value })}
                disabled={busy}
              />
            </SettingsField>
          </div>
          {custom.provider === 'portal-custom' && (
            <div className={styles.pair}>
              <SettingsField htmlFor="subagent-custom-url" label={t('endpointUrl')}>
                <input
                  id="subagent-custom-url"
                  required
                  type="url"
                  value={custom.base_url || ''}
                  onChange={(event) => updateCustom({ base_url: event.target.value, api_key: '' })}
                  disabled={busy}
                  spellCheck={false}
                />
              </SettingsField>
              <SettingsField htmlFor="subagent-custom-api" label={t('apiProtocol')}>
                <select
                  id="subagent-custom-api"
                  value={custom.api || 'openai-completions'}
                  onChange={(event) => updateCustom({ api: event.target.value, api_key: '' })}
                  disabled={busy}
                >
                  {[
                    'openai-completions',
                    'openai-responses',
                    'anthropic-messages',
                    'google-generative-ai',
                  ].map((value) => (
                    <option key={value}>{value}</option>
                  ))}
                </select>
              </SettingsField>
            </div>
          )}
          <SettingsField htmlFor="subagent-custom-key" label={t('apiKey')}>
            <input
              id="subagent-custom-key"
              type="password"
              autoComplete="off"
              placeholder={selected ? t('reuseSavedKey') : t('enterAKeyOrLeaveBlank')}
              value={custom.api_key}
              onChange={(event) => updateCustom({ api_key: event.target.value })}
              disabled={busy}
            />
          </SettingsField>
        </>
      )}

      <div className={styles.pair}>
        {!current && (
          <SettingsField htmlFor="subagent-profile-name" label={t('profileLabel')}>
            <input
              id="subagent-profile-name"
              maxLength={256}
              placeholder={t('profileLabelHint')}
              value={name}
              onChange={(event) => setName(event.target.value)}
              disabled={busy}
            />
          </SettingsField>
        )}
        <SettingsField htmlFor="subagent-custom-thinking" label={t('reasoningEffort')}>
          <select
            id="subagent-custom-thinking"
            value={inherit ? defaultThinking : custom.thinking}
            onChange={(event) => {
              if (inherit)
                setDraft({ ...draft, defaultThinking: event.target.value as DefaultThinking });
              else updateCustom({ thinking: event.target.value });
            }}
            disabled={busy}
          >
            {(inherit ? defaultThinkingLevels : Object.keys(thinkingLabels())).map((value) => (
              <option key={value} value={value} disabled={alwaysThinks && value === 'off'}>
                {thinkingLabels()[value]}
              </option>
            ))}
          </select>
        </SettingsField>
        {current && (
          <SettingsField
            htmlFor="subagent-concurrency"
            label={t('maximumConcurrentTasks')}
            descriptionId="subagent-concurrency-help"
            description={t('concurrencyHelp')}
          >
            <input
              id="subagent-concurrency"
              aria-describedby="subagent-concurrency-help"
              type="number"
              min={1}
              step={1}
              required
              value={concurrency}
              onChange={(event) => setConcurrency(event.target.value)}
              disabled={busy}
            />
          </SettingsField>
        )}
      </div>
      {current && <p className="field-help">{t('modelRestartWarning')}</p>}
      {target.action === 'add' && <p className="field-help">{t('profileVerification')}</p>}
      {error && (
        <section className={styles.health} data-error role="alert">
          <strong>{t('subagentSettingsNotApplied')}</strong>
          <p>{error}</p>
        </section>
      )}
      <div className={`settings-actions ${styles.footer}`}>
        <button type="button" disabled={busy} onClick={onCancel}>
          {commonText('cancel')}
        </button>
        <button type="submit" disabled={busy || unchanged || (inherit && loading)}>
          {current
            ? busy
              ? t('verifyingAndApplying')
              : t('verifyAndApplySubagentSettings')
            : busy
              ? t('validating')
              : t('saveVerifiedModel')}
        </button>
      </div>
    </form>
  );
}
