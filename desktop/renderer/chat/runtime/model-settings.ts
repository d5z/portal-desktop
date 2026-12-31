import { t } from '../../locales/chat-runtime';
import { llmPaths, type LlmConfig } from '../../../shared/llm';
import { readModelUpdate } from '../models/being-model';
import type { ChatState, RuntimeOptions } from '../models/chat';

import { readLlmResponse } from '../../shared/services/being-model';
import type { createStreamScheduler } from './scheduler';
import type { createChatTransport } from './transport';

type ModelOptions = Pick<RuntimeOptions, 'onSbs'> & {
  historyOwner(): { loadSbsState(): Promise<boolean | undefined> } | null;
};

export function createModelSettings(
  state: ChatState,
  options: ModelOptions,
  lifetime: AbortSignal,
  { fetch, apiUrl, canConfigureSbs, configHeaders }: ReturnType<typeof createChatTransport>,
  { setTimeout, clearTimeout }: ReturnType<typeof createStreamScheduler>,
  changed: () => void,
  effectiveDotClass: () => string,
) {
  let configStatusTimer: ReturnType<typeof setTimeout> = null,
    configReadRevision = 0;
  function setConfigStatus(text: string, className = '') {
    clearTimeout(configStatusTimer);
    state.configStatus = text;
    state.configStatusClass = className;
    changed();
  }
  async function loadLlmConfig() {
    const revision = ++configReadRevision,
      sbsRevision = sbsConfigRevision;
    state.configLoading = true;
    changed();
    try {
      const res = await fetch(apiUrl(llmPaths.config), { cache: 'no-store' });
      const cfg = await readLlmResponse<LlmConfig>(res);
      if (!res.ok) throw new Error(cfg.error || t('unableToLoadModelSettingsCheck'));
      if (revision !== configReadRevision) return;
      state.config = cfg;
      if (sbsRevision === sbsConfigRevision && typeof cfg.sbs_enabled === 'boolean')
        setSbsEnabled(cfg.sbs_enabled, false);
    } catch (e) {
      if (!lifetime.aborted && revision === configReadRevision)
        setConfigStatus(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      if (revision === configReadRevision) {
        state.configLoading = false;
        changed();
      }
    }
  }
  async function applyConfigChange(patch: Record<string, unknown>) {
    ++configReadRevision;
    state.configLoading = false;
    setConfigStatus(t('applyingSettings'), 'applying');
    try {
      const res = await fetch(apiUrl(llmPaths.config), {
        method: 'PATCH',
        headers: configHeaders(),
        body: JSON.stringify(patch),
      });
      const data = await readModelUpdate(res, patch, () =>
        fetch(apiUrl(llmPaths.config), { cache: 'no-store' }),
      );
      if (data.needs_key) {
        setConfigStatus(data.error || t('enterTheProvidersApiKey'), 'error');
        return { ...data, ok: false, http_status: data.http_status || res.status };
      }
      const saved = res.ok && data.ok;
      if (data.config && (saved || data.rolled_back)) {
        state.config = data.config;
        if (typeof patch.model === 'string') state.beingModel.confirm(data.config);
      }
      if (!saved) {
        setConfigStatus(data.error || t('unableToSaveSettingsTryAgain'), 'error');
        return { ...data, ok: false, http_status: data.http_status || res.status };
      }
      setConfigStatus(
        data.rolled_back ? t('restoredTheLastWorkingConfiguration') : t('settingsUpdated'),
        'success',
      );
      configStatusTimer = setTimeout(() => setConfigStatus(''), 3000);
      return data;
    } catch (e) {
      if (!lifetime.aborted) setConfigStatus(e instanceof Error ? e.message : String(e), 'error');
      return null;
    }
  }

  // ── SBS switch: the dot is the switch ──
  // The dot already carries the connection state (colour); SBS rides on top of it
  // as liveliness — breathing when the being's own heartbeat runs, dim and still
  // when it only wakes for you. applyDotClass publishes both layers together.
  let sbsEnabled = state.sbsEnabled;
  let sbsTransition = ''; // '' | 'waking' | 'sleeping'
  let sbsTransitionTimer: ReturnType<typeof setTimeout> = null;
  let sbsToggling = false;
  let sbsConfigRevision = 0;
  let sbsLoading: Promise<boolean | undefined> | null = null;

  function applyDotClass() {
    if (options.historyOwner?.()) sbsEnabled = state.sbsEnabled;
    state.sbsEnabled = sbsEnabled;
    const status = effectiveDotClass();
    state.dotClass = [
      status,
      sbsTransition || (!sbsEnabled && status !== 'thinking' ? 'sbs-off' : ''),
    ]
      .filter(Boolean)
      .join(' ');
    changed();
  }

  // `animate` is false on load — a dot that ripples every time you open Loom
  // would be announcing a state change that did not happen.
  function setSbsEnabled(enabled: boolean, animate: boolean) {
    const changed = enabled !== sbsEnabled;
    sbsEnabled = enabled;
    sbsConfigRevision++;
    state.sbsKnown = true;
    options.onSbs?.(enabled);
    clearTimeout(sbsTransitionTimer);
    if (!animate || !changed) {
      sbsTransition = '';
      applyDotClass();
      return;
    }
    sbsTransition = enabled ? 'waking' : 'sleeping';
    applyDotClass();
    // Keyframe durations live in CSS (#status-dot.waking / .sleeping); these must
    // match, otherwise the class is dropped mid-animation and the dot snaps.
    sbsTransitionTimer = setTimeout(
      () => {
        sbsTransition = '';
        applyDotClass();
      },
      enabled ? 600 : 800,
    );
  }

  async function toggleSbs() {
    if (!canConfigureSbs) return;
    if (sbsToggling) return;
    sbsToggling = true;
    try {
      const next = !sbsEnabled;
      const data = await applyConfigChange({
        sbs_enabled: next ? 'on' : 'off',
      });
      // Trust the server's echo, not our optimistic guess: a rejected patch must
      // leave the dot showing what the being is actually doing.
      if (data && data.ok && typeof data.config?.sbs_enabled === 'boolean') {
        setSbsEnabled(data.config.sbs_enabled, true);
      }
    } finally {
      sbsToggling = false;
    }
  }

  function loadSbsState(): Promise<boolean | undefined> {
    if (!canConfigureSbs) return Promise.resolve(undefined);
    const owner = options.historyOwner?.();
    if (owner) return owner.loadSbsState();
    // Initial loading and the desktop refresh can ask together. Share that read,
    // and never let an older response undo a newer confirmed config change.
    if (sbsLoading) return sbsLoading;
    const revision = sbsConfigRevision;
    sbsLoading = (async () => {
      try {
        const res = await fetch(apiUrl(llmPaths.config), {
          cache: 'no-store',
        });
        if (!res.ok) return;
        const cfg = await readLlmResponse<LlmConfig>(res);
        if (revision !== sbsConfigRevision) return sbsEnabled;
        if (typeof cfg.sbs_enabled !== 'boolean') return;
        setSbsEnabled(cfg.sbs_enabled, false);
        return cfg.sbs_enabled;
      } catch {
        return undefined;
      } finally {
        sbsLoading = null;
      }
    })();
    return sbsLoading;
  }

  return { applyDotClass, loadLlmConfig, applyConfigChange, toggleSbs, loadSbsState };
}
