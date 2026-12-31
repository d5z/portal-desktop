import { HEART_MODELS_ENABLED } from '../../../shared/environment';
import { t } from '../../locales/portal';
import { t as appText } from '../../locales/app';
import { BEING_PANEL_WIDTH } from './being-pager';
import { t as commonText } from '../../shared/locales/common';
import { llmPaths, type LlmConfig } from '../../../shared/llm';
import { SegmentedTabs } from '../../shared/components/segmented-tabs';
import { WorkspaceDrawer } from '../../shared/components/workspace-drawer';
import { SettingsItem, type SettingsDetail } from '../../shared/components/settings-surface';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { PanelResizeHandle, usePanelWidth } from '../../shared/components/panel-resize';
import { ChatSettings } from '../../chat/components/settings';
import { readModelUpdate } from '../../chat/models/being-model';
import { ChatState, type ChatRuntime } from '../../chat/models/chat';

import { errorText } from '../../shared/models/store';
import type { AppModel } from '../models/app';
import { beingModelRequest, readLlmResponse } from '../../shared/services/being-model';
import { SubagentModels } from '../../subagent/components/models';

export function SubagentModelSettings({
  app,
  embedded = false,
  onBusyChange,
  onDetailChange,
}: {
  app: AppModel;
  embedded?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onDetailChange?: (detail: SettingsDetail | null) => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [width, setWidth] = usePanelWidth('being', BEING_PANEL_WIDTH);
  const [beingBusy, setBeingBusy] = useState(false);
  const [applying, setApplying] = useState(false);
  const busy = beingBusy || applying;
  const requestedTarget = HEART_MODELS_ENABLED ? app.modelSettingsTarget : 'subagent';
  const [target, setTarget] = useState<'Heart' | 'subagent'>(requestedTarget || 'Heart');
  const targetId = useId();
  useEffect(() => {
    closeButton.current?.focus();
  }, []);
  useEffect(() => {
    if (requestedTarget) setTarget(requestedTarget);
  }, [requestedTarget]);
  useEffect(() => onBusyChange?.(busy), [busy, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);
  const canConfigureBeing = app.hasToken;
  const endpoint = canConfigureBeing ? app.snapshot?.settings.endpoint : undefined;
  const beingModel = app.beingModel;
  const being = useMemo(() => {
    const state = new ChatState(beingModel);
    let revision = 0;
    const runtime: Pick<ChatRuntime, 'loadLlmConfig' | 'applyConfigChange'> &
      Partial<Pick<ChatRuntime, 'request'>> = {
      request: (path, init) => beingModelRequest(endpoint, path, init),
      async loadLlmConfig() {
        const request = ++revision;
        state.configLoading = true;
        state.configStatus = '';
        state.changed();
        try {
          if (!app.hasToken) throw new Error(t('thisConnectionCantConfigureTheBeing'));
          const response = await beingModelRequest(endpoint, llmPaths.config);
          const config = await readLlmResponse<LlmConfig>(response);
          if (!response.ok) throw new Error(config.error || t('couldntLoadBeingModelSettings'));
          if (request === revision) {
            state.config = config;
            if (state.beingModel.current === undefined) state.beingModel.setCurrent(config);
          }
        } catch (error) {
          if (request === revision) {
            state.configStatus = errorText(error);
            state.configStatusClass = 'error';
          }
        } finally {
          if (request === revision) {
            state.configLoading = false;
            state.changed();
          }
        }
      },
      async applyConfigChange(patch) {
        ++revision;
        state.configLoading = false;
        try {
          if (!app.hasToken) throw new Error(t('thisConnectionCantConfigureTheBeing'));
          const response = await beingModelRequest(endpoint, llmPaths.config, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(patch),
          });
          const data = await readModelUpdate(response, patch, () =>
            beingModelRequest(endpoint, llmPaths.config),
          );
          const result = {
            ...data,
            ok: response.ok && data.ok && !data.needs_key,
            http_status: data.http_status || response.status,
          };
          if ((result.ok || result.rolled_back) && result.config) {
            state.config = result.config;
            if (typeof patch.model === 'string') state.beingModel.confirm(result.config);
          }
          state.configStatus = result.ok
            ? result.rolled_back
              ? t('restoredTheLastWorkingConfiguration')
              : t('beingModelUpdated')
            : result.error || t('couldntSaveSettings');
          state.configStatusClass = result.ok ? 'success' : 'error';
          return result;
        } catch (error) {
          state.configStatus = errorText(error);
          state.configStatusClass = 'error';
          return { ok: false };
        } finally {
          state.changed();
        }
      },
    };
    return {
      state,
      runtime,
      dispose: () => {
        ++revision;
      },
    };
  }, [app, endpoint, beingModel]);

  useEffect(() => () => being.dispose(), [being]);
  const close = () => {
    if (!busy) app.closeSubagentSettings();
  };
  const Panel = embedded ? 'div' : WorkspaceDrawer;
  return (
    <Panel
      id="subagent-model-panel"
      ref={panel}
      className={embedded ? 'embedded-model-settings' : undefined}
      style={embedded ? undefined : { width, flexBasis: width }}
    >
      {!embedded && (
        <PanelResizeHandle
          panel={panel}
          label={t('resizeModelSettings')}
          width={width}
          onResize={setWidth}
          initial={BEING_PANEL_WIDTH}
          min={240}
          max={640}
          reserve={396}
        />
      )}
      <aside
        id="settings-panel"
        aria-label={commonText('modelSettings')}
        onKeyDown={(event) => {
          if (!embedded && event.key === 'Escape') {
            event.stopPropagation();
            close();
          }
        }}
      >
        <div className="settings-header panel-header" hidden={embedded}>
          <div>
            <div className="settings-title-line">
              <h2>{commonText('modelSettings')}</h2>
            </div>
            {HEART_MODELS_ENABLED && <p>{t('beingAndSubagentModels')}</p>}
          </div>
          <button
            ref={closeButton}
            type="button"
            className="btn-close"
            aria-label={t('closeModelSettings')}
            disabled={busy}
            onClick={close}
          >
            ✕
          </button>
        </div>
        {HEART_MODELS_ENABLED && (
          <>
            <div className="model-target-header">
              <SegmentedTabs
                className="model-targets"
                label={t('modelToConfigure')}
                value={target}
                options={(
                  [
                    ['Heart', t('beingModel')],
                    ['subagent', 'subagent'],
                  ] as const
                ).map(([value, label]) => ({
                  value,
                  label,
                  disabled: busy,
                  id: `${targetId}-${value}`,
                  controls: `${targetId}-${value}-panel`,
                }))}
                onChange={setTarget}
              />
            </div>
            <div
              className="model-target-content"
              id={`${targetId}-Heart-panel`}
              role="tabpanel"
              aria-labelledby={`${targetId}-Heart`}
              hidden={target !== 'Heart'}
            >
              {canConfigureBeing ? (
                <ChatSettings
                  state={being.state}
                  runtime={being.runtime}
                  onDetailChange={target === 'Heart' ? onDetailChange : undefined}
                  open
                  contentOnly
                  target="Heart"
                  staged={false}
                  pending={false}
                  close={close}
                  onBusy={setBeingBusy}
                />
              ) : (
                <div className="settings-section-card">
                  <SettingsItem
                    label={t('modelSettingsUnavailable')}
                    description={
                      app.beingConnected
                        ? t('youCanChatOverThisConnection')
                        : t('connectABeingToConfigureModels')
                    }
                  >
                    {app.beingConnected && (
                      <button
                        type="button"
                        className="button"
                        disabled={!!app.homeBusy}
                        onClick={() => void app.homeAction('retry-being')}
                      >
                        {app.homeBusy === 'retry-being' ? t('checking') : t('checkConnection')}
                      </button>
                    )}
                  </SettingsItem>
                </div>
              )}
            </div>
          </>
        )}
        <div
          className="model-target-content"
          id={`${targetId}-subagent-panel`}
          role={HEART_MODELS_ENABLED ? 'tabpanel' : undefined}
          aria-labelledby={HEART_MODELS_ENABLED ? `${targetId}-subagent` : undefined}
          hidden={target !== 'subagent'}
        >
          {!HEART_MODELS_ENABLED && app.homeState?.localPortalUnavailable ? (
            <p className="field-help">{appText('localPortalUnavailableForThisBeing')}</p>
          ) : app.homeState?.subagentModelsUnavailable ? (
            <p className="field-help">{appText('subagentModelsUnavailable')}</p>
          ) : (
            <SubagentModels
              key={JSON.stringify([
                endpoint,
                app.homeState?.accountId,
                app.homeState?.sessionVersion,
              ])}
              active={target === 'subagent'}
              endpoint={endpoint || ''}
              api={app.api}
              being={app.snapshot?.settings.being || ''}
              busy={busy}
              onApplying={setApplying}
              onDetailChange={onDetailChange}
              onSave={async (patch) => {
                if (!app.snapshot) throw new Error(t('connectABeingToConfigureModels'));
                const source = app.chatSource;
                const next = await app.api.save({ ...app.snapshot.settings, ...patch });
                if (source === app.chatSource) app.applySnapshot(next, !patch.subagentProfile);
              }}
            />
          )}
        </div>
      </aside>
    </Panel>
  );
}
