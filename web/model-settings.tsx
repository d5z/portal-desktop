import { useEffect, useState } from 'react';
import { ChatSettings } from '../desktop/renderer/chat/components/settings';
import { ChatState, type ChatRuntime } from '../desktop/renderer/chat/models/chat';
import { createChatTransport } from '../desktop/renderer/chat/runtime/transport';
import { createModelSettings } from '../desktop/renderer/chat/runtime/model-settings';
import { createStreamScheduler } from '../desktop/renderer/chat/runtime/scheduler';
import type { SettingsDetail } from '../desktop/renderer/shared/components/settings-surface';
import { t as appText } from '../desktop/renderer/locales/app';
import { t } from '../desktop/renderer/shared/locales/common';
import { deploymentConnection, type WebConnection } from './connection';

export default function WebModelSettings({
  connection,
  close,
  onDetailChange,
  onBusy,
}: {
  connection: WebConnection;
  close(): void;
  onDetailChange(detail: SettingsDetail | null): void;
  onBusy(busy: boolean): void;
}) {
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
        const { loadLlmConfig, applyConfigChange } = createModelSettings(
          state,
          { historyOwner: () => null },
          signal,
          transport,
          scheduler,
          state.changed,
          () => state.dotClass,
        );
        setModel({
          state,
          runtime: {
            loadLlmConfig,
            applyConfigChange,
            request: (path, init = {}) =>
              transport.fetch(transport.apiUrl(path), {
                ...init,
                headers: { ...transport.configHeaders(), ...init.headers },
              }),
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
    <div id="subagent-model-panel" className="embedded-model-settings">
      <aside id="settings-panel" aria-label={t('modelSettings')}>
        <div className="model-target-content">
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
        </div>
      </aside>
    </div>
  );
}
