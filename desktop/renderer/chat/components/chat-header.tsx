import { useEffect, useState } from 'react';
import { t } from '../../locales/chat';
import { t as commonText } from '../../shared/locales/common';
import { useConfirmation } from '../../shared/components/confirmation-dialog';
import { SbsControl } from '../../shared/components/sbs-control';
import type { ChatRuntime, ChatPanel } from '../models/chat';
import type { HistoryScope } from '../models/scenes';
import type { ChatViewProps } from './messages';

export function ChatHeader({
  view: { state, runtime, bridge },
  homeChat,
  currentSceneName,
  changeScope,
  setPanel,
}: {
  view: ChatViewProps;
  homeChat: boolean;
  currentSceneName: string;
  changeScope(scope: HistoryScope): void;
  setPanel(panel: ChatPanel): void;
}) {
  return (
    <>
      <header id="header">
        <SbsControl
          unavailable={homeChat}
          known={state.sbsKnown}
          enabled={state.sbsEnabled}
          origin={state.sbsStreamingOrigin}
          phase={state.sbsActivityPhase}
          showContent={state.showSbsMessages}
          allScenes={state.historyScope === 'all'}
          onVisibility={(show) => state.setShowSbsMessages(show)}
          onToggle={() => void runtime.toggleSbs()}
        />
        <button id="being-name" type="button" onClick={() => setPanel('being')}>
          {state.name}
        </button>
        <span className="header-spacer" />
        <a
          href="https://beings.town"
          target="_blank"
          rel="noopener noreferrer"
          className="btn-icon"
          title="Beings Town"
          aria-label="Beings Town"
        >
          ⌂
        </a>
        <button
          className="btn-icon"
          type="button"
          onClick={() => setPanel('privacy')}
          aria-label={t('privacy')}
        >
          🛡
        </button>
        <button
          id="settings-btn"
          className="btn-icon"
          type="button"
          onClick={() =>
            state.embedded && state.desktop
              ? bridge.send({ type: 'beings:model-settings' })
              : setPanel('model')
          }
          aria-label={commonText('modelSettings')}
        >
          ⚙
        </button>
      </header>
      {!state.mainSceneId && !state.embedded && (
        <div className="chat-history-scope">
          <label className="chat-scope-switch">
            <input
              type="checkbox"
              checked={state.historyScope === 'all'}
              disabled={!state.currentScene.sceneId}
              onChange={(event) => changeScope(event.target.checked ? 'all' : 'current')}
            />
            {t('showAllConversationContext')}
          </label>
          <span className="chat-scope-caption" title={state.currentScene.sceneId}>
            {state.currentScene.sceneId
              ? state.historyScope === 'all'
                ? t('sendToCurrentscenename', { currentSceneName })
                : currentSceneName
              : t('includeMessagesWithoutAConversation')}
          </span>
        </div>
      )}
      {!state.historyLoading && !state.historyLoadFailed && (
        <>
          <LegacyDraftImport runtime={runtime} />
          <LegacyHistoryImport key={state.historyEpoch} runtime={runtime} />
        </>
      )}
    </>
  );
}

function LegacyHistoryImport({ runtime }: { runtime: ChatRuntime }) {
  const [available, setAvailable] = useState(false);
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<Awaited<ReturnType<ChatRuntime['importLegacyHistory']>>>();
  const [failed, setFailed] = useState(false);
  const { confirm, cancel, dialog } = useConfirmation();
  useEffect(() => {
    let current = true;
    setAvailable(false);
    setResult(undefined);
    void runtime
      .legacyHistoryAvailable()
      .then((available) => {
        if (current) setAvailable(available);
      })
      .catch(() => {});
    return () => {
      current = false;
      cancel();
    };
  }, [runtime, cancel]);
  if (result)
    return (
      <div className="chat-legacy-import">
        <span role="status">
          {result.importedCount ? t('historyImported', result) : t('historyAlreadyPresent', result)}
        </span>
        <button type="button" onClick={() => setResult(undefined)}>
          {commonText('close')}
        </button>
      </div>
    );
  if (!available) return null;
  const importHistory = async () => {
    const cache = runtime.historySearchCache();
    const accepted = await confirm({
      title: t('importLegacyHistory'),
      message: t('confirmLegacyHistoryOwnership'),
      buttons: [commonText('cancel'), t('confirmAndImportHistory')],
    });
    if (!accepted || cache !== runtime.historySearchCache()) return;
    setImporting(true);
    setFailed(false);
    try {
      const counts = await runtime.importLegacyHistory();
      if (cache !== runtime.historySearchCache()) return;
      setAvailable(false);
      setResult(counts);
    } catch {
      setFailed(true);
    } finally {
      setImporting(false);
    }
  };
  return (
    <>
      <div className="chat-legacy-import">
        <span>{t('legacyHistoryAvailable')}</span>
        <button type="button" disabled={importing} onClick={() => void importHistory()}>
          {importing ? t('importingHistory') : t('importLegacyHistory')}
        </button>
        {failed && <span role="status">{t('historyImportFailed')}</span>}
      </div>
      {dialog}
    </>
  );
}

function LegacyDraftImport({ runtime }: { runtime: ChatRuntime }) {
  const [available, setAvailable] = useState(false);
  const [failed, setFailed] = useState(false);
  const { confirm, cancel, dialog } = useConfirmation();
  useEffect(() => {
    let active = true;
    setAvailable(false);
    void runtime
      .legacyDrafts?.(false)
      .then((found) => {
        if (active) setAvailable(found);
      })
      .catch(() => {});
    return () => {
      active = false;
      cancel();
    };
  }, [runtime, cancel]);
  if (!available) return null;
  const recover = async () => {
    if (
      !(await confirm({
        title: t('recoverLegacyDrafts'),
        message: t('confirmLegacyDrafts'),
        buttons: [commonText('cancel'), t('recoverLegacyDrafts')],
      }))
    )
      return;
    try {
      await runtime.legacyDrafts?.(true);
      setAvailable(false);
    } catch {
      setFailed(true);
    }
  };
  return (
    <>
      <div className="chat-legacy-import">
        <button type="button" onClick={() => void recover()}>
          {t('recoverLegacyDrafts')}
        </button>
        {failed && <span role="status">{t('historyImportFailed')}</span>}
      </div>
      {dialog}
    </>
  );
}
