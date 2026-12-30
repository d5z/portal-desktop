import { TOWN_ENABLED } from '../../../shared/environment';
import { useState } from 'react';
import { MAX_CHAT_HISTORY_LIMIT, validChatHistoryLimit } from '../../../shared/chat/history';
import { t } from '../../locales/app';
import { t as commonText } from '../../shared/locales/common';
import { ChatLayoutChoice, ChatLayoutSample } from '../../shared/components/chat-layout-choice';
import { SettingsItem } from '../../shared/components/settings-surface';
import type { ChatLayout } from '../../shared/lib/chat-layout';
import type { ThemeControls } from './appearance-theme';
import { AppearanceTheme } from './appearance-theme';

export function AppearanceSettings({
  app,
  active,
  onDefineTheme,
}: {
  app: ThemeControls & {
    chatLayout: ChatLayout;
    setChatLayout(layout: ChatLayout): void;
    readingSize: number;
    setReadingSize(size: number): void;
    showReasoning: boolean;
    setShowReasoning(show: boolean): void;
    chatHistoryLimit: number;
    setChatHistoryLimit(limit: number): void;
    sceneCreationEnabled?: boolean;
    setSceneCreationEnabled?(enabled: boolean): void;
  };
  active: boolean;
  onDefineTheme?: () => void;
}) {
  const [draft, setDraft] = useState<string>();
  const historyLimit = draft ?? String(app.chatHistoryLimit);

  return (
    <section
      className="settings-group appearance-settings-group"
      aria-labelledby="settings-appearance"
    >
      <h3 id="settings-appearance">{t('appearance')}</h3>
      {active && <AppearanceTheme app={app} onDefineTheme={onDefineTheme} />}
      <div className="settings-section-card">
        <div className="reading-setting">
          <label htmlFor="reading-size">
            {t('readingSize')}{' '}
            <output id="reading-size-value" htmlFor="reading-size">
              {app.readingSize} px
            </output>
          </label>
          <input
            id="reading-size"
            type="range"
            min="13"
            max="21"
            step="1"
            value={app.readingSize}
            style={{
              backgroundImage: `linear-gradient(to right, var(--accent) ${((app.readingSize - 13) / 8) * 100}%, var(--line) ${((app.readingSize - 13) / 8) * 100}%)`,
            }}
            aria-describedby="reading-size-help"
            onChange={(event) => app.setReadingSize(Number(event.target.value))}
          />
          <div className="reading-sample" aria-label={t('readingSizePreview')}>
            <span>{commonText('preview')}</span>
            <ChatLayoutSample layout={app.chatLayout} size={app.readingSize}>
              {t('startWithASmallIdeaToday')}
            </ChatLayoutSample>
          </div>
          <div className="reading-setting-footer">
            <p id="reading-size-help">
              {TOWN_ENABLED ? t('appliesToChatAndTownContent') : t('appliesToChatContent')}
            </p>
            <button id="reading-reset" type="button" onClick={() => app.setReadingSize(16)}>
              {t('restoreDefaults')}
            </button>
          </div>
        </div>
      </div>
      <h3>{t('readingAndChat')}</h3>
      <div className="settings-section-card">
        <SettingsItem label={commonText('messageLayout')} description={t('flowLayoutDescription')}>
          <ChatLayoutChoice
            value={app.chatLayout}
            onChange={(layout) => app.setChatLayout(layout)}
          />
        </SettingsItem>
        <SettingsItem
          label={t('showReasoning')}
          htmlFor="show-reasoning"
          descriptionId="show-reasoning-help"
          description={t('showReasoningAndToolCallsReturned')}
        >
          <input
            id="show-reasoning"
            type="checkbox"
            role="switch"
            aria-label={t('showReasoning')}
            aria-describedby="show-reasoning-help"
            checked={app.showReasoning}
            onChange={(event) => app.setShowReasoning(event.target.checked)}
          />
        </SettingsItem>
        <form
          className="reading-setting history-setting"
          onSubmit={(event) => {
            event.preventDefault();
            const next = Number(historyLimit);
            app.setChatHistoryLimit(next);
            if (app.chatHistoryLimit === next) setDraft(undefined);
          }}
        >
          <SettingsItem
            label={t('messagesPerHistoryLoad')}
            descriptionId="chat-history-limit-help"
            description={t('choose1MaxChatHistoryLimit', { MAX_CHAT_HISTORY_LIMIT })}
          >
            <span className="history-setting-input">
              <input
                id="chat-history-limit"
                aria-label={t('messagesPerHistoryLoad')}
                type="number"
                min="1"
                max={MAX_CHAT_HISTORY_LIMIT}
                step="1"
                required
                value={historyLimit}
                aria-describedby="chat-history-limit-help"
                onChange={(event) => setDraft(event.target.value)}
              />
              <span aria-hidden="true">{t('messages')}</span>
            </span>
            <button
              type="submit"
              disabled={
                !validChatHistoryLimit(Number(historyLimit)) ||
                Number(historyLimit) === app.chatHistoryLimit
              }
            >
              {commonText('save')}
            </button>
          </SettingsItem>
        </form>
        {app.setSceneCreationEnabled && (
          <SettingsItem
            label={t('allowNewChats')}
            htmlFor="enable-scene-creation"
            descriptionId="scene-creation-help"
            description={t('showNewChatAtTheTop')}
          >
            <input
              id="enable-scene-creation"
              type="checkbox"
              role="switch"
              aria-label={t('allowNewChats')}
              aria-describedby="scene-creation-help"
              checked={app.sceneCreationEnabled}
              onChange={(event) => app.setSceneCreationEnabled?.(event.target.checked)}
            />
          </SettingsItem>
        )}
      </div>
    </section>
  );
}
