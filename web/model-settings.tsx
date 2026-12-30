import { useEffect, useId, useState } from 'react';
import { SegmentedTabs } from '../desktop/renderer/shared/components/segmented-tabs';
import { ChatSettings } from '../desktop/renderer/chat/components/settings';
import { ChatState, type ChatRuntime } from '../desktop/renderer/chat/models/chat';
import { createChatTransport } from '../desktop/renderer/chat/runtime/transport';
import { createModelSettings } from '../desktop/renderer/chat/runtime/model-settings';
import { createStreamScheduler } from '../desktop/renderer/chat/runtime/scheduler';
import {
  SettingsItem,
  type SettingsDetail,
} from '../desktop/renderer/shared/components/settings-surface';
import { t as appText } from '../desktop/renderer/locales/app';
import { t } from '../desktop/renderer/shared/locales/common';
import { t as portalText } from '../desktop/renderer/locales/portal';
import { appIdentity } from './home';
import { llmPaths } from '../desktop/shared/llm';
import { t as webText } from './locales';
import { deploymentConnection, type WebConnection } from './connection';

export default function WebModelSettings(props: ModelProps) {
  const { connection, onBusy } = props;
  const [selection, setTarget] = useState<'Heart' | 'subagent'>('Heart');
  const target = props.compact ? 'Heart' : selection;
  const [busy, setBusy] = useState(false);
  const id = useId();
  useEffect(() => onBusy(busy), [busy, onBusy]);
  useEffect(() => () => onBusy(false), [onBusy]);
  return (
    <div id="subagent-model-panel" className="embedded-model-settings">
      <aside id="settings-panel" aria-label={t('modelSettings')}>
        {!props.compact && (
          <div className="model-target-header">
            <SegmentedTabs
              className="model-targets"
              label={portalText('modelToConfigure')}
              value={target}
              options={(['Heart', 'subagent'] as const).map((value) => ({
                value,
                label: value === 'Heart' ? portalText('beingModel') : webText('subagent'),
                disabled: busy,
                id: id + value,
                controls: id + value + '-panel',
              }))}
              onChange={setTarget}
            />
          </div>
        )}
        <div
          className="model-target-content"
          role={props.compact ? undefined : 'tabpanel'}
          id={id + 'Heart-panel'}
          aria-labelledby={props.compact ? undefined : id + 'Heart'}
          hidden={target !== 'Heart'}
        >
          <BeingModelSettings
            key={connection.endpoint}
            {...props}
            onBusy={setBusy}
            onDetailChange={target === 'Heart' ? props.onDetailChange : undefined}
          />
        </div>
        <div
          className="model-target-content"
          role="tabpanel"
          id={id + 'subagent-panel'}
          aria-labelledby={id + 'subagent'}
          hidden={target !== 'subagent'}
        >
          <div className="settings-section-card">
            <SettingsItem label={webText('subagent')} description={webText('subagentDesktop')}>
              {null}
            </SettingsItem>
          </div>
        </div>
      </aside>
    </div>
  );
}

type ModelProps = {
  compact?: boolean;
  connection: WebConnection;
  close(): void;
  onDetailChange?: (detail: SettingsDetail | null) => void;
  onBusy(busy: boolean): void;
};

function BeingModelSettings({ connection, close, onDetailChange, onBusy }: ModelProps) {
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<
    'modelAccessDenied' | 'modelCatalogUnsupported' | 'modelUnavailable' | 'homeUnavailable'
  >();
  const [model, setModel] = useState<{
    state: ChatState;
    runtime: Pick<ChatRuntime, 'request' | 'loadLlmConfig' | 'applyConfigChange'>;
  }>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setError(undefined);
    setModel(undefined);
    let checkingIdentity = true;
    void deploymentConnection(connection)
      .then(async (resolved) => {
        if (signal.aborted) return;
        const state = new ChatState();
        const scheduler = createStreamScheduler(signal);
        const transport = createChatTransport(state, { connection: resolved }, signal);
        let initial: Response | undefined;
        if (resolved.portalAccount) {
          await appIdentity(resolved, signal);
          checkingIdentity = false;
          initial = await transport.fetch(transport.apiUrl(llmPaths.config), {
            signal: AbortSignal.timeout(15000),
          });
          if (signal.aborted) return;
          const config = await initial
            .clone()
            .json()
            .catch(() => null);
          if (signal.aborted) return;
          if (initial.status === 404 && config?.error === 'heart_catalog_unsupported') {
            setError('modelCatalogUnsupported');
            return;
          }
          if (
            !initial.ok ||
            !config ||
            typeof config !== 'object' ||
            Array.isArray(config) ||
            config.error
          ) {
            setError(initial.status === 403 ? 'modelAccessDenied' : 'modelUnavailable');
            return;
          }
        } else if (!resolved.token) {
          setError('modelUnavailable');
          return;
        }
        if (signal.aborted) return;
        const modelTransport = {
          ...transport,
          fetch(input: string, init: RequestInit = {}) {
            // ChatSettings loads config on mount. Reuse the successful capability check.
            if (
              initial &&
              input === transport.apiUrl(llmPaths.config) &&
              (init.method ?? 'GET') === 'GET'
            ) {
              const response = initial;
              initial = undefined;
              return Promise.resolve(response);
            }
            const headers = new Headers(init.headers);
            if (resolved.relaySecret) headers.set('X-Relay-Secret', resolved.relaySecret);
            return transport.fetch(input, {
              ...init,
              headers,
              cache: 'no-store',
              redirect: 'error',
            });
          },
        };
        const { loadLlmConfig, applyConfigChange } = createModelSettings(
          state,
          { historyOwner: () => null },
          signal,
          modelTransport,
          scheduler,
          state.changed,
          () => state.dotClass,
        );
        setModel({
          state,
          runtime: {
            loadLlmConfig,
            applyConfigChange,
            request: (path, init) => modelTransport.fetch(transport.apiUrl(path), init),
          },
        });
      })
      .catch(() => {
        if (!signal.aborted) setError(checkingIdentity ? 'homeUnavailable' : 'modelUnavailable');
      });
    return () => controller.abort();
  }, [connection, attempt]);
  if (error)
    return (
      <div className="settings-section-card home-model-access">
        <SettingsItem
          label={portalText('modelSettingsUnavailable')}
          description={
            error === 'modelAccessDenied'
              ? webText('modelAccessDenied')
              : error === 'modelCatalogUnsupported'
                ? webText('modelCatalogUnsupported')
                : error === 'modelUnavailable'
                  ? webText('modelUnavailable')
                  : webText('homeUnavailable')
          }
        >
          <button
            type="button"
            className="primary"
            onClick={() => setAttempt((value) => value + 1)}
          >
            {t('retry')}
          </button>
        </SettingsItem>
      </div>
    );
  if (!model) return <p role="status">{appText('loadingModels')}</p>;
  return (
    <ChatSettings
      {...model}
      open
      contentOnly
      target="Heart"
      staged={false}
      pending={false}
      close={close}
      onBusy={onBusy}
      onDetailChange={onDetailChange}
    />
  );
}
