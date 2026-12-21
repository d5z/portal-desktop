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
import { t as webText } from './locales';
import { deploymentConnection, type WebConnection } from './connection';

function HomeModelAccess({
  connection,
  compact,
}: {
  connection: WebConnection;
  compact?: boolean;
}) {
  const [status, setStatus] = useState<'idle' | 'checking' | 'verified' | 'failed'>('idle');
  useEffect(() => {
    if (status !== 'checking') return;
    const controller = new AbortController();
    void appIdentity(connection, controller.signal).then(
      () => {
        if (!controller.signal.aborted) setStatus('verified');
      },
      () => {
        if (!controller.signal.aborted) setStatus('failed');
      },
    );
    return () => controller.abort();
  }, [connection, status]);
  return (
    <div className="settings-section-card home-model-access">
      <SettingsItem
        label={compact ? portalText('beingModel') : portalText('modelSettingsUnavailable')}
        description={
          compact ? webText('phoneModelHelp') : portalText('youCanChatOverThisConnection')
        }
      >
        <button
          type="button"
          className="button"
          disabled={status === 'checking'}
          onClick={() => setStatus('checking')}
        >
          {portalText(status === 'checking' ? 'checking' : 'checkConnection')}
        </button>
      </SettingsItem>
      {status === 'verified' && (
        <p role="status">{webText(compact ? 'homeVerified' : 'modelDirectRequired')}</p>
      )}
      {status === 'failed' && <p role="alert">{webText('homeUnavailable')}</p>}
    </div>
  );
}

export default function WebModelSettings(props: ModelProps) {
  const { connection, onBusy } = props;
  const [selection, setTarget] = useState<'Heart' | 'subagent'>('Heart');
  const target = props.compact ? 'Heart' : selection;
  const [busy, setBusy] = useState(false);
  const id = useId();
  useEffect(() => onBusy(busy), [busy, onBusy]);
  useEffect(() => () => onBusy(false), [onBusy]);
  // A Home chat session does not carry the direct credential required by Heart.
  const direct = !connection.portalAccount && !!connection.token;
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
                label: value === 'Heart' ? portalText('beingModel') : 'subagent',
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
          {direct ? (
            <DirectModelSettings
              key={connection.endpoint}
              {...props}
              onBusy={setBusy}
              onDetailChange={target === 'Heart' ? props.onDetailChange : undefined}
            />
          ) : (
            <HomeModelAccess
              compact={props.compact}
              key={connection.endpoint}
              connection={connection}
            />
          )}
        </div>
        <div
          className="model-target-content"
          role="tabpanel"
          id={id + 'subagent-panel'}
          aria-labelledby={id + 'subagent'}
          hidden={target !== 'subagent'}
        >
          <div className="settings-section-card">
            <SettingsItem label="subagent" description={webText('subagentDesktop')}>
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

function DirectModelSettings({ connection, close, onDetailChange, onBusy }: ModelProps) {
  const [error, setError] = useState('');
  const [model, setModel] = useState<{
    state: ChatState;
    runtime: Pick<ChatRuntime, 'request' | 'loadLlmConfig' | 'applyConfigChange'>;
  }>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void deploymentConnection(connection)
      .then((resolved) => {
        if (signal.aborted) return;
        const state = new ChatState();
        const scheduler = createStreamScheduler(signal);
        const transport = createChatTransport(state, { connection: resolved }, signal, scheduler);
        const modelTransport = {
          ...transport,
          fetch(input: string, init: RequestInit = {}) {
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
      .catch((reason: Error) => {
        if (!signal.aborted) setError(reason.message);
      });
    return () => controller.abort();
  }, [connection]);
  if (error) return <p role="alert">{error}</p>;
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
