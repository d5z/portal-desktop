import { localized } from '../../../shared/i18n';
import { t } from '../../locales/chat';
import { t as commonText } from '../../shared/locales/common';
import { llmPaths, type ConfigResult } from '../../../shared/llm';
import type { SettingsDetail } from '../../shared/components/settings-surface';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { ChatRuntime, ChatState } from '../models/chat';

import { useModel } from '../../shared/hooks/use-model';
import { NavigationControls } from '../../shared/components/navigation-controls';
import { readLlmResponse } from '../../shared/services/being-model';
import { useModelCatalog, type CatalogModel } from '../hooks/use-model-catalog';
import { customModelId, customProtocols } from '../models/model-history';
import { ModelResults, capabilities } from './model-results';

const emptyCustom = { base_url: '', model: '', provider: 'openai' };
const thinkingOptions = localized(() => [
  ['off', t('off')],
  ['low', t('low')],
  ['medium', t('medium')],
  ['high', t('high')],
]);
export function BeingModelSettings({
  state,
  runtime,
  open,
  close,
  back,
  contentOnly = false,
  inlineEditing = false,
  onDetailChange,
  onBusy,
  mobilePage = false,
  fallback,
}: {
  state: ChatState;
  runtime: Pick<ChatRuntime, 'loadLlmConfig' | 'applyConfigChange'> &
    Partial<Pick<ChatRuntime, 'request'>>;
  open: boolean;
  close: () => void;
  back?: () => void;
  contentOnly?: boolean;
  inlineEditing?: boolean;
  onDetailChange?: (detail: SettingsDetail | null) => void;
  onBusy?: (busy: boolean) => void;
  mobilePage?: boolean;
  fallback: ReactNode;
}) {
  useModel(state);
  const [picker, setPicker] = useState(false);
  const [routeId, setRouteId] = useState('');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<CatalogModel | null>(null);
  const [key, setKey] = useState('');
  const [needsKey, setNeedsKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ConfigResult | null>(null);
  const [custom, setCustom] = useState(emptyCustom);
  const selectedCustom = customModelId(custom);
  const keyInput = useRef<HTMLInputElement>(null),
    recentCustom = useRef<HTMLButtonElement>(null),
    customUrlInput = useRef<HTMLInputElement>(null),
    closeButton = useRef<HTMLButtonElement>(null),
    changeButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const id = (name: string) => `${contentOnly ? 'Heart-' : ''}${name}`;
  const {
    legacy,
    routes,
    routeLoading,
    routeError,
    route,
    currentRoute,
    currentCustom,
    history,
    current,
    currentName,
    activeProvider,
    activeModel,
    currentHasKey,
    refreshRoutes,
    keySaved,
    catalog,
  } = useModelCatalog(state, runtime, open, picker ? routeId : undefined);
  const disabled = busy || state.configLoading;
  const showKey =
    routeId !== 'custom' && route && (needsKey || (!route.has_key && !route.keyless_in_loom));
  useEffect(() => {
    onBusy?.(busy);
  }, [busy, onBusy]);
  useEffect(() => {
    if (!open || legacy) return;
    closeButton.current?.focus();
  }, [open, runtime, legacy]);
  useEffect(() => {
    setPicker(false);
    setSelected(null);
    setCustom(emptyCustom);
    setNeedsKey(false);
    setKey('');
    setFailure(null);
  }, [open, runtime]);

  useEffect(() => {
    if (picker && routeId === 'custom') (recentCustom.current || customUrlInput.current)?.focus();
  }, [picker, routeId]);
  useEffect(() => {
    if (!picker && !disabled && !routeLoading && restoreFocus.current) {
      const frame = requestAnimationFrame(() => {
        const button = changeButton.current;
        if (!button || button.disabled) return;
        button.focus();
        restoreFocus.current = false;
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [picker, disabled, routeLoading]);
  function chooseRoute(value: string) {
    setRouteId(value);
    setQuery('');
    setSelected(null);
    setKey('');
    setNeedsKey(false);
    setFailure(null);
  }
  function showPicker() {
    setCustom(currentCustom || emptyCustom);
    chooseRoute(currentCustom ? 'custom' : currentRoute?.id || routes[0]?.id || 'custom');
    setPicker(true);
    refreshRoutes();
  }
  function chooseCustom(entry: typeof emptyCustom) {
    setCustom(entry);
    setKey('');
    setNeedsKey(false);
    setFailure(null);
    if (entry === emptyCustom) customUrlInput.current?.focus();
  }
  function refreshAfterSave(config: ConfigResult['config']) {
    refreshRoutes();
    // Some PATCH responses only echo the active model. GET owns the history.
    if (config && config.history === undefined && (history.custom.size || routeId === 'custom'))
      void runtime.loadLlmConfig();
  }
  function leavePicker() {
    restoreFocus.current = true;
    setPicker(false);
    setSelected(null);
    setKey('');
    setFailure(null);
  }
  useLayoutEffect(() => {
    if (legacy) return;
    onDetailChange?.(
      picker ? { id: 'Heart/picker', title: t('changeBeingModel'), back: leavePicker } : null,
    );
    return () => onDetailChange?.(null);
  }, [picker, legacy, onDetailChange]);
  async function saveKey() {
    if (disabled || !key.trim() || !route) return;
    setBusy(true);
    setFailure(null);
    try {
      const response = await runtime.request!(llmPaths.keys, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ route: route.id, api_key: key.trim() }),
      });
      const data = await readLlmResponse<{ ok?: boolean }>(response);
      if (!response.ok || !data.ok) throw new Error(data.error || t('unableToSaveApiKey'));
      if (!mounted.current) return;
      setKey('');
      setNeedsKey(false);
      keySaved(route.id);
    } catch (error) {
      if (mounted.current)
        setFailure({
          error: error instanceof Error ? error.message : t('unableToSaveApiKey'),
        });
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  async function apply(modelId = selected?.id) {
    if (disabled) return;
    const patch =
      routeId === 'custom'
        ? {
            provider: custom.provider,
            base_url: custom.base_url.trim(),
            model: (modelId ?? custom.model).trim(),
            ...(key.trim() ? { api_key: key.trim() } : {}),
          }
        : route && modelId
          ? {
              provider: route.id,
              model: modelId,
              ...(route.base_url !== undefined ? { base_url: route.base_url } : {}),
            }
          : null;
    if (!patch) return;
    if (!patch.model || (routeId === 'custom' && !patch.base_url)) {
      setFailure({ error: t('enterBothTheEndpointAndModel') });
      return;
    }
    if (routeId === 'custom') {
      try {
        if (!['https:', 'http:'].includes(new URL(patch.base_url!).protocol)) throw new Error();
      } catch {
        setFailure({ error: t('enterAValidHttpOrHttps') });
        return;
      }
    }
    setBusy(true);
    setFailure(null);
    try {
      const result = await runtime.applyConfigChange(patch);
      if (!mounted.current) return;
      const confirmed = result && (result.ok || result.rolled_back) ? result.config : undefined;
      if (confirmed) refreshAfterSave(confirmed);
      if (result?.ok && !result.rolled_back && confirmed) {
        leavePicker();
      } else {
        setFailure(result || { error: state.configStatus || t('connectionTestFailedTryAgain') });
        if (result?.needs_key || result?.http_status === 401 || result?.http_status === 403) {
          setNeedsKey(true);
          requestAnimationFrame(() => keyInput.current?.focus());
        }
      }
    } catch (error) {
      if (mounted.current)
        setFailure({
          error: error instanceof Error ? error.message : t('connectionTestFailed'),
        });
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  async function changeThinking(thinking: string) {
    if (disabled) return;
    setBusy(true);
    try {
      const result = await runtime.applyConfigChange({ thinking });
      if (result?.ok) refreshAfterSave(result.config);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  const modelId = routeId === 'custom' ? custom.model : selected?.id;
  const status = failure?.http_status;
  const routeName = route?.name || routeId;
  const humanError =
    status === 400 || status === 404
      ? t('modelUnavailable', { routeName, value: modelId || t('thisModel') })
      : status === 401 || status === 403
        ? t('keyRejected', { routeName, status })
        : status && status >= 500
          ? t('routeUnavailable', { routeName, status })
          : '';
  const failureText = failure?.rolled_back
    ? t('testRollback')
    : failure?.needs_key
      ? t('invalidRouteKey')
      : humanError || failure?.error || t('connectionTestFailedTryAgain');
  const errorView = failure && (
    <div className="llm-switch-error" role="alert">
      <p>{failureText}</p>
      {!!failure.candidates?.length && (
        <div className="llm-candidates">
          <span>{t('didYouMean')}</span>
          {failure.candidates.slice(0, 3).map((candidate) => (
            <button
              type="button"
              key={candidate}
              disabled={disabled}
              onClick={() => {
                if (routeId === 'custom') setCustom((value) => ({ ...value, model: candidate }));
                else
                  setSelected(
                    catalog.list.models.find((item) => item.id === candidate) || { id: candidate },
                  );
                if (!showKey) void apply(candidate);
                else setFailure(null);
              }}
            >
              {candidate}
            </button>
          ))}
        </div>
      )}
      {!failure.needs_key && (status || failure.error) && (
        <details>
          <summary>{t('technicalDetails')}</summary>
          <pre>
            {t('routeDiagnostics', {
              status: status || '—',
              route: failure.route || route?.id || custom.provider,
              model: failure.model || modelId || '',
              endpoint:
                failure.base_url ||
                route?.base_url ||
                (routeId === 'custom' ? custom.base_url : ''),
              error: failure.error || '',
            })}
          </pre>
        </details>
      )}
    </div>
  );
  if (legacy) return fallback;
  const Root = contentOnly ? 'section' : 'aside';
  return (
    <Root
      id={contentOnly ? undefined : 'settings-panel'}
      className={contentOnly ? 'model-settings-content' : `side-panel${open ? ' active' : ''}`}
      inert={!open}
      aria-hidden={!open}
      aria-label={commonText('modelSettings')}
      data-mobile-page={mobilePage || undefined}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && (!contentOnly || selected || picker)) {
          event.preventDefault();
          event.stopPropagation();
          if (disabled) return;
          if (selected) {
            setSelected(null);
            setFailure(null);
          } else if (picker) leavePicker();
          else close();
        }
      }}
    >
      {!contentOnly && (
        <div className="settings-header panel-header">
          <div className="settings-heading-copy">
            <div className="settings-title-line">
              <h2 id={id('settings-title')}>{commonText('modelSettings')}</h2>
              {!mobilePage && (
                <NavigationControls appearance="chat" back={disabled ? undefined : back} />
              )}
            </div>
            <p>{t('chooseAModelForThisBeing')}</p>
          </div>
          <button
            ref={closeButton}
            className="btn-close"
            type="button"
            aria-label={mobilePage ? t('backToChat') : t('closeModelSettings')}
            disabled={disabled}
            onClick={close}
          >
            {mobilePage ? '‹' : '✕'}
          </button>
        </div>
      )}
      <div className="settings-body llm-route-settings" aria-busy={disabled}>
        {(!picker || inlineEditing) && (
          <div id={id('llm-overview')}>
            {!onDetailChange && (
              <div className="settings-section-heading">
                <h3>{t('model')}</h3>
              </div>
            )}
            <section id={id('llm-current')} className="llm-current" aria-label={t('currentModel')}>
              <div className="llm-current-top">
                <div className="current-model-caption">
                  <span
                    className={`model-indicator${activeModel && currentHasKey === false ? ' missing-key' : ''}`}
                  />
                  {t('inUse')}
                </div>
                <button
                  ref={changeButton}
                  type="button"
                  className="llm-custom-link"
                  disabled={disabled || (!routes.length && (routeLoading || !!routeError))}
                  onClick={showPicker}
                >
                  {t('change')}
                </button>
              </div>
              <h3 className="model-name">
                {currentName ||
                  (state.configLoading
                    ? t('loadingModel')
                    : state.configStatusClass === 'error'
                      ? t('unableToLoadModelSettings')
                      : t('noModelConfigured'))}
              </h3>
              {activeModel && (
                <div className="model-detail" title={activeModel}>
                  {currentCustom
                    ? `${t('custom')} · ${currentCustom.base_url}`
                    : `${currentRoute?.name || activeProvider || t('custom')} · ${currentName}`}
                </div>
              )}
              {capabilities(current) && <p className="hint">{capabilities(current)}</p>}
            </section>
            <div className="model-parameter">
              <div className="parameter-heading">{t('reasoningDepth')}</div>
              <div
                className="toggle-group"
                id={id('cfg-thinking')}
                role="group"
                aria-label={t('reasoningDepth')}
              >
                {thinkingOptions().map(([value, label]) => (
                  <button
                    type="button"
                    key={value}
                    data-val={value}
                    className={(state.config.thinking || 'medium') === value ? 'active' : ''}
                    aria-pressed={(state.config.thinking || 'medium') === value}
                    disabled={disabled}
                    onClick={() => void changeThinking(value)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
        {picker && (
          <div id={id('llm-picker')}>
            <button
              type="button"
              className="step2-back"
              hidden={Boolean(onDetailChange)}
              disabled={disabled}
              onClick={leavePicker}
            >
              {inlineEditing ? t('collapseModelPicker') : t('backToModel')}
            </button>
            <div className="settings-section-heading">
              <h3>{t('route')}</h3>
            </div>
            <div className="llm-route-list" role="group" aria-label={t('modelRoute')}>
              {routes.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-label={item.name || item.id}
                  className={item.id === routeId ? 'active' : ''}
                  aria-pressed={item.id === routeId}
                  disabled={disabled}
                  onClick={() => chooseRoute(item.id)}
                >
                  <span
                    className={`model-indicator${item.has_key || item.keyless_in_loom ? '' : ' missing-key'}`}
                    title={
                      item.keyless_in_loom
                        ? t('noKeyRequired')
                        : item.has_key
                          ? t('keySaved')
                          : t('keyMissing')
                    }
                  />
                  {item.name || item.id}
                </button>
              ))}
              <button
                type="button"
                className={routeId === 'custom' ? 'active' : ''}
                aria-pressed={routeId === 'custom'}
                disabled={disabled}
                onClick={() => chooseRoute('custom')}
              >
                {t('custom')}
              </button>
            </div>
            {showKey && (
              <div className="llm-key-card">
                <strong>
                  {route.name || route.id} {t('noValidKeyYet')}
                </strong>
                <label className="field-label" htmlFor={id('llm-key-input')}>
                  {t('apiKey')}
                </label>
                <input
                  ref={keyInput}
                  id={id('llm-key-input')}
                  type="password"
                  className="field-input"
                  autoComplete="off"
                  placeholder={route.key_hint ? route.key_hint + '…' : t('enterApiKey')}
                  value={key}
                  disabled={disabled}
                  onChange={(event) => setKey(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      void saveKey();
                    }
                  }}
                />
                <p className="hint">{t('keyPrivacy')}</p>
                <button
                  type="button"
                  className="btn-apply"
                  disabled={disabled || !key.trim()}
                  onClick={() => void saveKey()}
                >
                  {busy ? commonText('saving') : t('saveAndLoadModels')}
                </button>
              </div>
            )}
            {routeId === 'custom' ? (
              <div className="llm-custom-form">
                {history.custom.size > 0 && (
                  <section className="settings-section" aria-label={t('recent')}>
                    <div className="settings-section-heading">
                      <h3>{t('recent')}</h3>
                      <button
                        type="button"
                        className="llm-custom-link"
                        disabled={disabled}
                        onClick={() => chooseCustom(emptyCustom)}
                      >
                        {t('newCustomModel')}
                      </button>
                    </div>
                    {[...history.custom].map(([id, entry], index) => {
                      const active = id === selectedCustom;
                      return (
                        <button
                          type="button"
                          key={id}
                          ref={index === 0 ? recentCustom : undefined}
                          className={`llm-model-row${active ? ' selected' : ''}`}
                          aria-pressed={active}
                          disabled={disabled}
                          onClick={() => chooseCustom(entry)}
                        >
                          <span className="model-option-name">{entry.model}</span>
                          <span className="llm-model-meta">
                            <span>{entry.base_url}</span>
                            <span>{customProtocols().get(entry.provider)}</span>
                          </span>
                        </button>
                      );
                    })}
                  </section>
                )}
                {(
                  [
                    ['base_url', t('endpoint'), 'https://…/v1'],
                    ['model', t('modelId'), t('routeIdPlaceholder')],
                  ] as const
                ).map(([field, label, placeholder]) => (
                  <div className="settings-section" key={field}>
                    <label className="field-label" htmlFor={id('llm-custom-' + field)}>
                      {label}
                    </label>
                    <input
                      id={id('llm-custom-' + field)}
                      ref={field === 'base_url' ? customUrlInput : undefined}
                      className="field-input"
                      type={field === 'base_url' ? 'url' : 'text'}
                      placeholder={placeholder}
                      autoComplete="off"
                      spellCheck={false}
                      disabled={disabled}
                      value={custom[field]}
                      onChange={(event) => {
                        setCustom((value) => ({
                          ...value,
                          [field]: event.target.value,
                        }));
                        setFailure(null);
                      }}
                    />
                  </div>
                ))}
                <div className="settings-section">
                  <label className="field-label" htmlFor={id('llm-custom-protocol')}>
                    {t('protocol')}
                  </label>
                  <select
                    id={id('llm-custom-protocol')}
                    className="field-input"
                    disabled={disabled}
                    value={custom.provider}
                    onChange={(event) =>
                      setCustom((value) => ({
                        ...value,
                        provider: event.target.value,
                      }))
                    }
                  >
                    {[...customProtocols()].map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="settings-section">
                  <label className="field-label" htmlFor={id('llm-custom-key')}>
                    {t('apiKey')}
                  </label>
                  <input
                    ref={keyInput}
                    id={id('llm-custom-key')}
                    type="password"
                    className="field-input"
                    autoComplete="off"
                    value={key}
                    disabled={disabled}
                    onChange={(event) => setKey(event.target.value)}
                  />
                  <p className="hint">{t('keyOptional')}</p>
                </div>
                <button
                  type="button"
                  className="btn-apply"
                  disabled={disabled}
                  onClick={() => void apply()}
                >
                  {busy ? t('testingConnection') : t('testAndSwitch')}
                </button>
              </div>
            ) : (
              <ModelResults
                catalog={catalog}
                history={history.catalog}
                listId={id('llm-model-list')}
                query={query}
                setQuery={setQuery}
                busy={busy}
                disabled={disabled}
                selected={selected}
                onSelect={(model) => {
                  setSelected(model);
                  setFailure(null);
                }}
                onApply={showKey ? undefined : apply}
              >
                {errorView}
              </ModelResults>
            )}
            {(routeId === 'custom' || !selected) && errorView}
          </div>
        )}
        {routeError && (
          <div role="alert" className="llm-switch-error">
            {routeError}
            <button
              type="button"
              className="llm-custom-link"
              disabled={disabled || routeLoading}
              onClick={refreshRoutes}
            >
              {t('retryRoute')}
            </button>
          </div>
        )}
        {!picker && state.configStatus && (
          <div id={id('cfg-status')} role="status" className={state.configStatusClass}>
            {state.configStatus}
          </div>
        )}
      </div>
    </Root>
  );
}
