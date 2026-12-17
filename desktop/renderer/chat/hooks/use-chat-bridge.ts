import { applyPortalTheme } from '../../shared/desktop-theme';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { t } from '../../locales/chat';
import { useFloatingComposer } from '../components/floating-composer';
import type { ChatViewProps } from '../components/messages';
import { ConversationSearch, searchEntries } from '../history/conversation-search';
import type { ChatPanel } from '../models/chat';
import type { HistoryScope } from '../models/scenes';
import type { useChatLayout } from './use-chat-layout';

// Bind one session to the host. Search requests and panel preferences live with this binding.
export function useChatBridge(
  { state, runtime, bridge, mobileWeb }: ChatViewProps,
  { composer, reader: { releaseAnchor, scrollLock } }: ReturnType<typeof useChatLayout>,
  pendingReveal: RefObject<{ seq: number; sceneId?: string } | null>,
  changeScope: (scope: HistoryScope) => void,
) {
  const floating = useFloatingComposer(bridge);
  const [panel, setPanel] = useState<ChatPanel>(null),
    [panelReturnsToSettings, setPanelReturnsToSettings] = useState(false);
  const [readingSize, setReadingSize] = useState(16);
  const [topInset, setTopInset] = useState(0);
  const [showReasoning, setShowReasoning] = useState(() => {
    try {
      return localStorage.getItem('beings:show-reasoning') === 'true';
    } catch {
      return false;
    }
  });
  const [theme, setTheme] = useState<'light' | 'dark'>(() =>
    state.params.get('theme') === 'dark' ? 'dark' : 'light',
  );
  const resetSearchIndex = useRef<() => void>(() => {});
  useEffect(() => {
    resetSearchIndex.current();
  }, [state.historyEpoch]);
  useEffect(() => {
    const search = new ConversationSearch(
      (path, init) => runtime.request(path, init),
      () => runtime.historySearchCache(),
    );
    const abort = new AbortController();
    let searchQuery = '';
    const publishSearch = (loading: boolean, error = '') =>
      bridge.send({
        type: 'beings:search-index',
        query: searchQuery,
        entries: searchEntries(search.rows, searchQuery),
        loading,
        error,
      });
    resetSearchIndex.current = () => {
      if (searchQuery.trim()) publishSearch(false);
    };
    let historyReady: Promise<void>;
    bridge.start(
      runtime,
      {
        floatingComposer: floating.connect,
        floatingComposerPlacement: floating.setPlacement,
        panel: (value, returnToSettings = false) => {
          setPanel((current) => (current === value ? null : value));
          setPanelReturnsToSettings(Boolean(value && returnToSettings));
        },
        theme: (value, palette) => {
          if (mobileWeb) applyPortalTheme(value, palette);
          else setTheme(value);
        },
        reading: setReadingSize,
        topInset: setTopInset,
        reasoning: (show) => {
          setShowReasoning(show);
          try {
            if (!state.host) localStorage.setItem('beings:show-reasoning', String(show));
          } catch {
            /* In-memory preference remains usable. */
          }
        },
        search: (query) => {
          searchQuery = query;
          bridge.send({
            type: 'beings:search-index',
            query,
            entries: [],
            loading: Boolean(query.trim()),
            error: '',
          });
          if (!query.trim()) return;
          const current = () => !abort.signal.aborted && query === searchQuery;
          void runtime
            .refreshHistory()
            .then(() => {
              if (current())
                return search.sync(abort.signal, () => {
                  if (searchQuery.trim()) publishSearch(true);
                });
            })
            .then(
              () => {
                if (current()) publishSearch(false);
              },
              () => {
                if (current()) publishSearch(false, t('historyPartial'));
              },
            );
        },
        jump: (id) => {
          const rows = search.rows;
          const rowIndex = rows.findIndex((row) => `history-${row.seq}` === id);
          if (rowIndex < 0) return;
          runtime.revealHistory(rows.slice(Math.max(0, rowIndex - 10), rowIndex + 11));
          releaseAnchor();
          scrollLock.current = false;
          state.historyScope = 'all';
          pendingReveal.current = { seq: rows[rowIndex].seq };
          bridge.send({ type: 'beings:history-scope-state', scope: 'all' });
          state.changed();
        },
        reveal: (seq, sceneId) => {
          pendingReveal.current = { seq, sceneId };
          state.changed();
        },
        focus: () => composer.current?.focus(),
        scope: changeScope,
      },
      () => historyReady,
    );
    historyReady = runtime.start();
    state.host?.actions.ready();
    if (!state.embedded) composer.current?.focus();
    else {
      bridge.send({ type: 'beings:chat-autofocus-request' });
      if (state.currentScene.sceneId && !state.params.has('home_session'))
        bridge.send({ type: 'beings:work-progress-refresh', sceneId: state.currentScene.sceneId });
    }
    return () => {
      abort.abort();
      resetSearchIndex.current = () => {};
    };
  }, [
    bridge,
    runtime,
    state,
    releaseAnchor,
    scrollLock,
    changeScope,
    composer,
    pendingReveal,
    floating.connect,
    floating.setPlacement,
  ]);
  useEffect(() => {
    bridge.send({
      type: 'beings:history-scope-state',
      scope: state.historyScope,
      sceneId: state.currentScene.sceneId,
    });
  }, [bridge, state.historyScope, state.currentScene.sceneId]);
  useEffect(() => {
    bridge.send({
      type: 'beings:scene-sbs-state',
      sceneId: state.currentScene.sceneId,
      show: state.showSbsMessages,
    });
  }, [bridge, state.currentScene.sceneId, state.showSbsMessages]);
  useEffect(() => {
    if (mobileWeb) bridge.send({ type: 'beings:chat-panel', panel });
  }, [bridge, mobileWeb, panel]);
  useEffect(() => {
    if (mobileWeb) applyPortalTheme(theme);
    else if (!state.host) document.documentElement.dataset.theme = theme;
  }, [theme, state, mobileWeb]);
  useEffect(() => {
    if (!state.host) document.title = state.name;
  }, [state.name, state]);
  const close = () => {
    setPanel(null);
    if (panelReturnsToSettings) bridge.send({ type: 'beings:settings-route-dismissed' });
    setPanelReturnsToSettings(false);
    composer.current?.focus();
  };

  return {
    floating,
    panel,
    setPanel,
    panelReturnsToSettings,
    readingSize,
    topInset,
    showReasoning,
    close,
  };
}
