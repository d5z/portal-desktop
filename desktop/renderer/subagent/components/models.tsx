import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PortalAPI } from '../../../shared/host/portal';
import type { Preset } from '../../../shared/llm';
import type { SubagentAPI, SubagentConfig, SubagentStatus } from '../../../shared/subagent/tasks';
import type { SettingsDetail } from '../../shared/components/settings-surface';
import { t } from '../../locales/portal';
import { t as commonText } from '../../shared/locales/common';
import { errorText } from '../../shared/models/store';
import { selfHostedCatalog, selfHostedModelIds } from '../models/catalog';
import { thinkingLabels, type ModelEditorTarget, type ModelPatch } from '../models/model-profiles';
import { ModelEditor } from './model-editor';
import { ModelProfiles } from './model-profiles';
import styles from './model-profiles.module.scss';

export function SubagentModels({
  active,
  endpoint,
  api,
  presets,
  busy,
  onApplying,
  onDetailChange,
  onSave,
}: {
  active: boolean;
  endpoint: string;
  api: SubagentAPI & Pick<PortalAPI, 'onPortal'>;
  presets?: Preset[];
  busy: boolean;
  onApplying: (busy: boolean) => void;
  onDetailChange?: (detail: SettingsDetail | null) => void;
  onSave: (patch: ModelPatch) => Promise<void>;
}) {
  const [editor, setEditor] = useState<ModelEditorTarget>();
  const returnFocus = useRef('');
  const [models, setModels] = useState<string[]>();
  const saving = useRef(false);
  const [config, setConfig] = useState<SubagentConfig | null>(null);
  const [configError, setConfigError] = useState('');
  const configRevision = useRef(0);
  const [status, setStatus] = useState<SubagentStatus | null>(null);
  const [statusError, setStatusError] = useState('');
  const statusRevision = useRef(0);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const refreshStatus = useCallback(async () => {
    const revision = ++statusRevision.current;
    try {
      if (!api.subagentStatus) throw new Error(t('statusUpgradeRequired'));
      const next = await api.subagentStatus();
      if (revision === statusRevision.current) {
        setStatus(next);
        setStatusError('');
      }
    } catch (error) {
      if (revision === statusRevision.current) setStatusError(errorText(error));
    }
  }, [api]);
  const refreshConfig = useCallback(async () => {
    const revision = ++configRevision.current;
    try {
      const next = await api.subagentConfig();
      if (revision === configRevision.current) {
        setConfig(next);
        setConfigError('');
      }
    } catch (error) {
      if (revision === configRevision.current) {
        setConfig(null);
        setConfigError(errorText(error));
      }
    }
  }, [api]);
  useEffect(() => {
    void refreshConfig();
    void refreshStatus();
    const unsubscribeTasks = api.onSceneTasks?.(() => {
      void refreshStatus();
    });
    const unsubscribePortal = api.onPortal?.(() => {
      void refreshConfig();
      void refreshStatus();
    });
    return () => {
      configRevision.current += 1;
      statusRevision.current += 1;
      unsubscribeTasks?.();
      unsubscribePortal?.();
      saving.current = false;
      onApplying(false);
    };
  }, [api, refreshConfig, refreshStatus, onApplying]);

  useEffect(() => {
    if (!active || !endpoint || !editor || models) return;
    const controller = new AbortController();
    const { signal } = controller;
    void selfHostedCatalog(endpoint, signal)
      .then((ids) => {
        if (!signal.aborted) setModels(ids);
      })
      .catch(() => {
        /* The local default and Being presets remain available offline. */
      });
    return () => controller.abort();
  }, [active, endpoint, editor, models]);

  const openEditor = (target: ModelEditorTarget) => {
    returnFocus.current =
      target.action === 'current'
        ? 'subagent-change-model'
        : target.action === 'add'
          ? 'subagent-add-model'
          : 'subagent-edit-' + target.profile.id;
    setNotice('');
    setError('');
    setEditor(target);
  };
  const leaveEditor = useCallback(() => {
    if (saving.current) return;
    setEditor(undefined);
    setError('');
  }, []);
  useLayoutEffect(() => {
    if (!active || !editor) return;
    const title =
      editor.action === 'current'
        ? t('changeSubagentModel')
        : editor.action === 'add'
          ? t('addModel')
          : t('editModel');
    onDetailChange?.({ id: 'subagent/editor', title, back: leaveEditor });
    return () => onDetailChange?.(null);
  }, [active, editor, leaveEditor, onDetailChange]);
  useEffect(() => {
    if (!active || busy || editor || !returnFocus.current) return;
    const button =
      document.getElementById(returnFocus.current) ?? document.getElementById('subagent-add-model');
    button?.focus({ preventScroll: true });
    returnFocus.current = '';
  }, [active, busy, editor]);
  const save = async (patch: ModelPatch) => {
    if (busy || saving.current) return;
    saving.current = true;
    onApplying(true);
    setNotice('');
    setError('');
    try {
      await onSave(patch);
      if (!saving.current) return;
      await Promise.all([refreshConfig(), refreshStatus()]);
      if (!saving.current) return;
      setEditor(undefined);
      const action = patch.subagentProfile?.action;
      setNotice(
        !action
          ? t('modelApplied')
          : action === 'remove'
            ? t('profileRemoved')
            : action === 'default'
              ? t('defaultSaved')
              : t('profileSaved'),
      );
    } catch (error) {
      if (saving.current) setError(errorText(error));
    } finally {
      if (saving.current) {
        saving.current = false;
        onApplying(false);
      }
    }
  };
  const configured = Boolean(config?.provider && config.model);
  const ready = Boolean(
    configured &&
    config?.enabled !== false &&
    config?.api_key_configured &&
    status?.ready &&
    !statusError,
  );
  const source = config?.inherit_model
    ? t('selfHostedModelDefault')
    : config?.provider === 'portal-custom'
      ? t('customEndpoint')
      : config?.provider;
  const thinking = config?.inherit_model
    ? (config.default_thinking ?? config.thinking)
    : config?.thinking;
  const credentials = config?.inherit_model
    ? config.api_key_configured
      ? t('automaticBeingAuthentication')
      : t('credentialsNotReady')
    : config?.api_key_configured
      ? t('apiKeySaved')
      : t('noSavedApiKey');
  return (
    <div className="settings-body llm-route-settings" aria-busy={busy}>
      {!editor ? (
        <>
          <section className="llm-current" aria-label={t('currentSubagentModel')}>
            <div className="llm-current-top">
              <div className="current-model-caption">
                <span
                  className={`model-indicator${ready ? '' : ' missing-key'}`}
                  aria-hidden="true"
                />
                {ready
                  ? t('inUse')
                  : config?.enabled === false
                    ? commonText('disabled')
                    : configured
                      ? t('saved')
                      : t('modelConfiguration')}
              </div>
              <button
                id="subagent-change-model"
                type="button"
                className="llm-custom-link"
                disabled={busy || (!config && !configError)}
                onClick={
                  configError
                    ? () => {
                        void refreshConfig();
                        void refreshStatus();
                      }
                    : () => config && openEditor({ action: 'current', config })
                }
              >
                {configError ? commonText('retry') : configured ? t('change') : t('configure')}
              </button>
            </div>
            <h3 className="model-name">
              {config?.model ||
                (configError
                  ? t('couldntLoadModelConfiguration')
                  : config
                    ? t('noModelConfigured')
                    : t('loadingModels'))}
            </h3>
            {configured && (
              <ul className={styles.facts}>
                <li>
                  {[source, config?.inherit_model ? undefined : config?.api]
                    .filter(Boolean)
                    .join(' · ')}
                </li>
                {thinking && (
                  <li>
                    {t('reasoningEffortValue', { value: thinkingLabels[thinking] || thinking })}
                  </li>
                )}
                {!!config?.max_concurrent && (
                  <li>
                    {t('concurrencyLimitMaxConcurrent', { max_concurrent: config.max_concurrent })}
                  </li>
                )}
                <li>{credentials}</li>
              </ul>
            )}
          </section>
          {notice && (
            <p className={styles.notice} role="status">
              {notice}
            </p>
          )}
          {(configError || statusError || (status && status.health !== 'ok')) && (
            <section
              className={styles.health}
              data-error={!!(configError || statusError || status?.health === 'error') || undefined}
              aria-label={t('subagentStatus')}
              role="alert"
            >
              {!configError && (
                <strong>
                  {statusError
                    ? t('couldntLoadStatus')
                    : status?.health === 'warning'
                      ? t('runtimeNotReady')
                      : t('runtimeError')}
                </strong>
              )}
              <p>{configError || statusError || status?.message}</p>
              {!configError && !statusError && status?.lastTask?.error && (
                <p>{status.lastTask.error}</p>
              )}
            </section>
          )}

          {error && (
            <section className={styles.health} data-error role="alert">
              {error}
            </section>
          )}
          {config?.profiles && endpoint && (
            <ModelProfiles
              profiles={config.profiles}
              endpoint={endpoint}
              busy={busy}
              onOpen={openEditor}
              onSave={save}
            />
          )}
        </>
      ) : (
        <ModelEditor
          target={editor}
          profiles={config?.profiles || []}
          endpoint={endpoint}
          models={selfHostedModelIds(presets, models ?? [])}
          active={active}
          busy={busy}
          error={error}
          onCancel={leaveEditor}
          onSave={save}
        />
      )}
    </div>
  );
}
