import { SearchResultContent } from '../../shared/components/search-result-content';
import { t } from '../../locales/app';
import { t as commonText } from '../../shared/locales/common';
import { EmptyResults } from '../../shared/components/empty-results';
import { Icon } from '../../shared/icons/icon';
import { useEffect, useRef } from 'react';
import type { AppModel } from '../models/app';
import { useModel } from '../../shared/hooks/use-model';
import { Dialog } from '../../shared/components/dialog';

export function ChatSearch({ model }: { model: AppModel }) {
  const app = useModel(model),
    input = useRef<HTMLInputElement>(null),
    results = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);
  const query = app.searchOpen ? app.search.trim() : '',
    matches = app.searchEntries;
  useEffect(() => {
    if (!app.searchOpen) return;
    app.searchEntries = [];
    app.searchLoading = Boolean(app.search.trim());
    app.searchError = '';
    app.changed();
    const timer = setTimeout(
      () => app.post({ type: 'beings:search-request', query: app.search }),
      wasOpen.current ? 200 : 0,
    );
    return () => clearTimeout(timer);
  }, [app, app.search, app.searchOpen]);
  const close = () => {
    app.closeSearch();
    document.getElementById('toggle-chat-search')?.focus();
  };
  useEffect(() => {
    if (app.searchOpen) input.current?.focus();
    else if (wasOpen.current) document.getElementById('toggle-chat-search')?.focus();
    wasOpen.current = app.searchOpen;
  }, [app.searchOpen]);
  return (
    <Dialog
      id="chat-search-panel"
      data-ui-dialog-motion="none"
      aria-label={t('findChats')}
      open={app.searchOpen}
      onClose={close}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          close();
          return;
        }
        const buttons = [...results.current!.querySelectorAll<HTMLButtonElement>('button')],
          index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        if (event.target === input.current && event.key === 'Enter') {
          event.preventDefault();
          buttons[0]?.click();
        }
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          buttons[Math.min(index + 1, buttons.length - 1)]?.focus();
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault();
          if (index <= 0) input.current?.focus();
          else buttons[index - 1]?.focus();
        }
      }}
    >
      <div className="chat-search-field">
        <Icon name="search-wide" className="search-symbol" />
        <input
          id="chat-search-input"
          ref={input}
          type="search"
          maxLength={500}
          placeholder={t('searchChatHistory')}
          aria-label={t('searchHistoryLabel')}
          autoComplete="off"
          value={app.search}
          onChange={(event) => {
            app.search = event.target.value;
            app.changed();
          }}
        />
        <button
          id="close-chat-search"
          className="icon-button close"
          aria-label={t('closeSearch')}
          onClick={close}
        />
      </div>
      <div id="chat-search-results" ref={results} role="list" aria-label={t('chatResults')}>
        {matches.map((entry) => (
          <div role="listitem" key={entry.id}>
            <button
              className="chat-search-result"
              title={entry.text}
              onClick={() => {
                close();
                const seq = /^history-(\d+)$/.exec(entry.id)?.[1];
                if (
                  seq &&
                  app.snapshot?.chatSessions?.some((scene) => scene.scene_id === entry.sceneId)
                ) {
                  void app.run(() => app.changeChatSession('select', entry.sceneId!, Number(seq)));
                  return;
                }
                app.navigate('chat');
                app.post({ type: 'beings:search-jump', id: entry.id });
              }}
            >
              <SearchResultContent
                title={
                  app.chatSceneTitle(entry.sceneId) ||
                  entry.sceneLabel ||
                  entry.sceneId ||
                  t('chatHistory')
                }
                author={entry.role === 'user' ? t('you') : 'Being'}
                text={entry.text}
                query={query}
                at={entry.at}
              />
            </button>
          </div>
        ))}
      </div>
      {query && !app.searchLoading && !app.searchError && !matches.length ? (
        <EmptyResults
          compact
          title={t('noMatchingMessages')}
          description={t('tryOtherWordsFromTheMessage')}
          action={{
            label: commonText('clearSearch'),
            onClick: () => {
              app.search = '';
              app.changed();
              input.current?.focus();
            },
          }}
        />
      ) : (
        <p id="chat-search-status" role="status">
          {!query
            ? t('searchMessagesBetweenYouAndBeing')
            : app.searchError ||
              (app.searchLoading
                ? t('searchingAllHistoryFoundLength', { length: matches.length })
                : t('matchCount', {
                    value: matches.length === 200 ? t('recentResults') : matches.length,
                  }))}
          {app.searchError && (
            <button
              className="text-button"
              onClick={() => app.post({ type: 'beings:search-request', query: app.search })}
            >
              {commonText('retry')}
            </button>
          )}
        </p>
      )}
    </Dialog>
  );
}
