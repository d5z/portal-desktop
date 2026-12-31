import { applyPortalTheme } from '../../shared/desktop-theme';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { t } from '../../locales/chat';
import type { ChatLayout } from '../../shared/lib/chat-layout';
import { useFloatingComposer } from '../components/floating-composer';
import type { ChatViewProps } from '../components/messages';
import { ConversationSearch } from '../history/conversation-search';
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
  const [chatLayout, setChatLayout] = useState<ChatLayout>();
  const [readingSize, setReadingSize] = useState(16);
  const [topInset, setTopInset] = useState(0);
  const [showReasoning, setShowReasoning] = useState(() => {
    try {
      if (mobileWeb) return localStorage.getItem('town-web:activity-details') !== 'false';
      return localStorage.getItem('beings:show-reasoning') === 'true';
    } catch {
      return Boolean(mobileWeb);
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
    let searchCache: ReturnType<typeof runtime.historySearchCache> | undefined;
    let searching = new AbortController();
    let navigation = 0;
    const publishSearch = (loading: boolean, error = '') =>
      bridge.send({
        type: 'beings:search-index',
        query: searchQuery,
        entries: search.entries(searchQuery),
        loading,
        error,
      });
    const invalidateSearch = () => {
      if (searchCache && searchCache !== runtime.historySearchCache()) {
        searching.abort();
        searchCache = undefined;
        publishSearch(false, t('historyPartial'));
      }
    };
    resetSearchIndex.current = invalidateSearch;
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
        reading: (size, layout) => {
          setReadingSize(size);
          if (layout) setChatLayout(layout);
        },
        topInset: setTopInset,
        reasoning: (show) => {
          setShowReasoning(show);
          try {
            if (!state.host && !mobileWeb)
              localStorage.setItem('beings:show-reasoning', String(show));
          } catch {
            /* In-memory preference remains usable. */
          }
        },
        search: (query) => {
          searching.abort();
          searching = new AbortController();
          const signal = AbortSignal.any([abort.signal, searching.signal]);
          searchQuery = query;
          searchCache = undefined;
          bridge.send({
            type: 'beings:search-index',
            query,
            entries: [],
            loading: Boolean(query.trim()),
            error: '',
          });
          if (!query.trim()) return;
          const current = () => !signal.aborted && query === searchQuery;
          void runtime
            .refreshHistory()
            .then(() => {
              if (!current()) return;
              searchCache = runtime.historySearchCache();
              return search.sync(
                signal,
                () => {
                  if (current()) publishSearch(true);
                },
                query,
              );
            })
            .then(
              () => {
                if (!current()) return;
                invalidateSearch();
                if (current()) publishSearch(false);
              },
              () => {
                if (current()) publishSearch(false, t('historyPartial'));
              },
            );
        },
        jump: async (id) => {
          const row = search.rows.find((row) => `history-${row.seq}` === id);
          if (!row) return;
          const request = ++navigation;
          const cache = runtime.historySearchCache();
          const current = () =>
            request === navigation &&
            !abort.signal.aborted &&
            cache === runtime.historySearchCache();
          const context = await cache
            .readMessages(Array.from({ length: 21 }, (_, i) => Math.max(1, row.seq - 10) + i))
            .catch(() => []);
          if (!current()) return;
          if (context.some((item) => item.seq === row.seq)) runtime.revealHistory(context);
          else if (
            !(await runtime.loadHistoryTarget(row.seq, row.scene_id || '', !row.scene_id)) ||
            !current()
          )
            return;
          releaseAnchor();
          scrollLock.current = false;
          state.historyScope = 'all';
          pendingReveal.current = { seq: row.seq };
          bridge.send({ type: 'beings:history-scope-state', scope: 'all' });
          state.changed();
        },
        reveal: (seq, sceneId) => {
          navigation++;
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
    mobileWeb,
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
    if (!mobileWeb && !state.host) document.documentElement.dataset.theme = theme;
  }, [theme, state, mobileWeb]);
  const title = state.displayName ?? state.name;
  useEffect(() => {
    if (!state.host) document.title = title;
  }, [title, state]);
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
    chatLayout,
    topInset,
    showReasoning,
    close,
  };
}
