import { localized } from '../desktop/shared/i18n';
import { useLocale } from '../desktop/renderer/shared/hooks/use-locale';
import { t } from './locales';
import { t as sharedText } from '../desktop/shared/locales/common';
import { t as commonText } from '../desktop/renderer/shared/locales/common';
import { EmptyResults } from '../desktop/renderer/shared/components/empty-results';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { installWebViewport } from './viewport';
import { HomePanel } from './home-panel';
import { Town } from '../desktop/renderer/town/page';
import { TownModel } from '../desktop/renderer/town/models/town';
import { definitions } from '../desktop/renderer/town/models/views';
import { TownAuth } from '../desktop/renderer/town/components/auth';
import { TownComposer } from '../desktop/renderer/town/components/composer';
import { SceneStore } from '../desktop/renderer/shared/models/scene';
import { Dialog } from '../desktop/renderer/shared/components/dialog';
import { useModel } from '../desktop/renderer/shared/hooks/use-model';
import { createTownAPI } from './town-api';
import {
  saveConnection,
  parseWebConnection,
  readConnection,
  deploymentConnection,
  type WebConnection,
} from './connection';
import { Icon } from '../desktop/renderer/shared/icons/web';
import { loadScenes, type WebScenes } from './scenes';
import { ChatHistoryPicker } from '../desktop/renderer/shared/components/chat-history-picker';
import { ChatSceneStatuses } from '../desktop/renderer/shared/models/chat-scene-statuses';
import { isChatSceneActivityMap } from '../desktop/shared/chat/activity';
import {
  tabs,
  primaryTab,
  TabNavigation,
  ChatWelcome,
  TownHome,
  DiscoverHome,
  SettingsPage,
} from './screens';
import logo from '../resources/branding/logo.png';
import logoWhite from '../resources/branding/logo-white.png';
import type { InstallController } from './install';
import { loadTownConnection, pairingPrompt } from './town-connection';

const places = localized(() => [
  ['chat', t('chat')],
  ['town', t('town')],
  ['discover', t('discover')],
  ['settings', commonText('settings')],
  ['directory', t('townServices')],
  ['announcements', commonText('announcements')],
  ['contacts', commonText('contacts')],
  ['bonfire', commonText('bonfire')],
  ['firesides', commonText('fireside')],
  ['mail', commonText('directMessages')],
  ['seeds', t('seedGarden')],
  ['embers', commonText('bookshelf')],
  ['scrolls', commonText('scrolls')],
  ['kits', t('groveMarketplace')],
]);
const readRoute = () => {
  const [view, id] = location.hash.slice(1).split('/');
  return {
    view: places().some(([key]) => key === view) ? view : 'chat',
    id: id && /^[\w-]{1,160}$/.test(id) ? id : undefined,
  };
};
export function WebApp({ installation }: { installation: InstallController }) {
  useLocale();
  const [connection, setConnection] = useState(readConnection);
  const [route, setRoute] = useState(readRoute);
  const [settings, setSettings] = useState(false);
  const [showHome, setShowHome] = useState(false);
  const [pairPrompt, setPairPrompt] = useState<string>();
  useEffect(() => {
    void loadTownConnection()
      .then((value) => setPairPrompt(pairingPrompt(value)))
      .catch(() => {});
  }, []);
  const [toast, setToast] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [chatActions, setChatActions] = useState(false);
  const [refreshId, setRefreshId] = useState('');
  const refreshRef = useRef('');
  refreshRef.current = refreshId;
  const [search, setSearch] = useState('');
  const [entries, setEntries] = useState<{ id: string; text: string; sceneId: string }[]>([]);
  const [status, setStatus] = useState('connecting');
  const [displayName, setDisplayName] = useState('');
  const [sceneGroup, setSceneGroup] = useState<WebScenes>();
  const [sceneActivity, setSceneActivity] = useState<ChatSceneStatuses['current']>();
  const sceneStatuses = useRef<ChatSceneStatuses>(null);
  const [sceneError, setSceneError] = useState('');
  const [chatSource, setChatSource] = useState('');
  const [chatPanel, setChatPanel] = useState<string | null>(null);
  const [sceneSwitching, setSceneSwitching] = useState(false);
  const sourceConnection = useRef<WebConnection | null>(null);
  const sceneRef = useRef<WebScenes | undefined>(undefined);
  const revisionRef = useRef('');
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      return localStorage.getItem('town-web:theme') === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });
  const [readingSize, setReadingSize] = useState(() => {
    try {
      const size = Number(localStorage.getItem('town-web:reading'));
      return [14, 16, 18, 20].includes(size) ? size : 16;
    } catch {
      return 16;
    }
  });
  const frame = useRef<HTMLIFrameElement>(null);
  const appearanceRef = useRef({ theme, readingSize });
  appearanceRef.current = { theme, readingSize };
  const connectionRef = useRef(connection);
  connectionRef.current = connection;
  const notify = (message: unknown) =>
    setToast(message instanceof Error ? message.message : String(message));
  const navigate = (view: string, id?: string) => {
    if (!places().some(([key]) => key === view)) return;
    location.hash = view + (id ? '/' + encodeURIComponent(id) : '');
  };
  const post = (message: unknown) => {
    if (!revisionRef.current || !message || typeof message !== 'object') return;
    frame.current?.contentWindow?.postMessage(
      { revision: revisionRef.current, ...message },
      location.origin,
    );
  };
  const refreshChat = () => {
    if (!frame.current || refreshRef.current) return;
    const id = crypto.randomUUID();
    refreshRef.current = id;
    setRefreshId(id);
    post({ type: 'beings:chat-refresh', id });
  };
  useEffect(() => {
    if (!refreshId) return;
    const timer = setTimeout(() => {
      setRefreshId('');
      notify(t('refreshTimedOutCheckYourConnection'));
    }, 30000);
    return () => clearTimeout(timer);
  }, [refreshId]);
  useEffect(() => {
    setEntries([]);
    if (searchOpen) post({ type: 'beings:search-request', query: search });
  }, [searchOpen, search, chatSource]);
  const selectScene = (group: WebScenes, historySeq?: number) => {
    setSceneSwitching(true);
    post({
      type: 'beings:session-select',
      scene: group.scenes.find((scene) => scene.scene_id === group.active),
      scenes: group.scenes,
      historySeq,
      scope: group.scope,
    });
  };
  const openHistory = (id: string, historySeq?: number) => {
    if (!sceneRef.current) return;
    const next: WebScenes = { ...sceneRef.current, active: id, scope: 'current' };
    sceneRef.current = next;
    setSceneGroup(next);
    selectScene(next, historySeq);
  };
  const navigateTab = (view: string) => {
    const group = sceneRef.current;
    if (view === 'chat' && group && group.active !== group.scenes[0].scene_id)
      openHistory(group.scenes[0].scene_id);
    navigate(view);
  };
  useEffect(() => {
    setShowHome(false);
    setDisplayName('');
    setStatus('connecting');
    setChatSource('');
    setRefreshId('');
    setSceneGroup(undefined);
    setSceneActivity(undefined);
    sceneStatuses.current = null;
    sceneRef.current = undefined;
    revisionRef.current = '';
    setSceneError('');
    setChatPanel(null);
    setSceneSwitching(false);
    sourceConnection.current = connection;
    if (!connection) return;
    try {
      const group = loadScenes(connection.endpoint);
      sceneStatuses.current = new ChatSceneStatuses();
      sceneRef.current = group;
      setSceneGroup(group);
      revisionRef.current = crypto.randomUUID();
      const scene = group.scenes.find((item) => item.scene_id === group.active)!;
      setChatSource(
        `./conversation.html?${new URLSearchParams({ history_scope: connection.endpoint, name: connection.name, main_scene_id: group.scenes[0].scene_id, scene_id: scene.scene_id, scene_label: scene.scene_meta.scene_label, scene_strict: '1', scene_scope: group.scope, revision: revisionRef.current })}`,
      );
    } catch (error) {
      setSceneError(error instanceof Error ? error.message : t('couldntLoadChats'));
    }
  }, [connection]);
  const [resources] = useState(() => {
    const transport = createTownAPI();
    const scenes = new SceneStore();
    const town = new TownModel(
      transport.api,
      notify,
      navigate,
      scenes,
      () => {
        if (!connectionRef.current) {
          setSettings(true);
          return;
        }
        const reference = scenes.reference;
        if (!reference?.selection) return;
        navigate('chat');
        post({
          type: 'beings:scene-draft',
          id: crypto.randomUUID(),
          expiresAt: Date.now() + 2500,
          text: t('shareQuote', {
            title: reference.selection.title,
            id: reference.selection.id,
            excerpt: reference.selection.excerpt,
          }),
        });
      },
      post,
      () => {},
      () => Boolean(connectionRef.current),
    );
    town.supportsLocalKits = false;
    return { transport, town, scenes };
  });
  const town = useModel(resources.town);
  useEffect(() => installWebViewport(), []);
  useEffect(() => {
    const stop = town.start();
    const change = () => setRoute(readRoute());
    window.addEventListener('hashchange', change);
    return () => {
      stop();
      resources.transport.dispose();
      window.removeEventListener('hashchange', change);
    };
  }, [resources, town]);
  useEffect(() => {
    resources.scenes.configure(connection?.name || '', connection?.endpoint || '');
  }, [resources, connection]);
  useEffect(() => {
    const view =
      route.view === 'directory'
        ? 'town'
        : ['town', 'discover', 'settings'].includes(route.view)
          ? 'chat'
          : route.view;
    resources.scenes.enter(view as Parameters<SceneStore['enter']>[0]);
    town.show(view, route.id);
    town.changed();
  }, [route, resources, town]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('town-web:theme', theme);
    } catch {
      /* Theme still works. */
    }
    post({ type: 'beings:appearance', theme });
  }, [theme]);
  useEffect(() => {
    document.documentElement.style.setProperty('--reading-size', readingSize + 'px');
    try {
      localStorage.setItem('town-web:reading', String(readingSize));
    } catch {
      /* In-memory preference. */
    }
    post({ type: 'beings:reading', size: readingSize });
  }, [readingSize]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), 4500);
    return () => clearTimeout(timer);
  }, [toast]);
  const receive = useEffectEvent((event: MessageEvent) => {
    const data = event.data;
    if (
      event.origin !== location.origin ||
      event.source !== frame.current?.contentWindow ||
      !data ||
      typeof data !== 'object' ||
      !revisionRef.current ||
      data.revision !== revisionRef.current
    )
      return;
    if (data.type === 'beings:chat-refreshed' && data.id === refreshRef.current) {
      setRefreshId('');
      if (data.ok === false) notify(t('refreshFailed'));
    }
    if (data.type === 'beings:session-selected' && data.sceneId === sceneRef.current?.active)
      setSceneSwitching(false);
    if (
      (data.type === 'beings:scene-activity' || data.type === 'beings:scene-history-status') &&
      sceneStatuses.current &&
      sceneRef.current &&
      isChatSceneActivityMap(data.activity)
    ) {
      const statuses = sceneStatuses.current;
      if (data.type === 'beings:scene-activity') statuses.observe(data.activity);
      else statuses.recover(data.activity);
      setSceneActivity(statuses.current);
    }
    if (
      data.type === 'beings:chat-panel' &&
      (data.panel === null || ['model', 'being', 'privacy'].includes(data.panel))
    )
      setChatPanel(data.panel);
    if (data.type === 'beings:scene-tasks-request') {
      if (sceneRef.current) {
        selectScene(sceneRef.current);
        const sceneIds = sceneStatuses.current?.unobservedSceneIds(sceneRef.current.scenes);
        if (sceneIds?.length)
          post({
            type: 'beings:scene-history-status-request',
            sceneIds,
          });
      }
      post({ type: 'beings:appearance', theme: appearanceRef.current.theme });
      post({
        type: 'beings:reading',
        size: appearanceRef.current.readingSize,
      });
    }
    if (
      data.type === 'beings:being-name' &&
      typeof data.name === 'string' &&
      data.name.length <= 128
    )
      setDisplayName(data.name.trim());
    if (data.type === 'beings:open-place' && typeof data.view === 'string')
      navigate(data.view, typeof data.id === 'string' ? data.id : undefined);
    if (
      data.type === 'beings:connection' &&
      ['online', 'connecting', 'reconnecting', 'degraded', 'offline'].includes(data.state)
    )
      setStatus(data.state);
    if (data.type === 'beings:open-settings') navigate('settings');
    if (data.type === 'beings:chat-search') setSearchOpen(true);
    if (
      data.type === 'beings:search-index' &&
      data.query === search &&
      Array.isArray(data.entries) &&
      data.entries.length <= 2000 &&
      data.entries.every(
        (entry: { id?: unknown; text?: unknown; sceneId?: unknown }) =>
          typeof entry?.id === 'string' &&
          /^history-\d+$/.test(entry.id) &&
          typeof entry.sceneId === 'string' &&
          entry.sceneId.length <= 256 &&
          typeof entry.text === 'string' &&
          entry.text.length <= 1100,
      )
    )
      setEntries(data.entries);
    if (data.type === 'beings:scene-draft-result' && !resources.town.receiveContactDraft(data))
      notify(data.ok ? t('quoteAddedToYourDraft') : t('finishYourCurrentDraftBeforeAdding'));
    if (
      data.type === 'beings:scene-select' &&
      typeof data.text === 'string' &&
      data.text.length <= 12000
    )
      post({
        type: 'beings:scene-draft',
        id: crypto.randomUUID(),
        text: t('shareConversation', { text: data.text }),
        expiresAt: Date.now() + 2500,
      });
    if (data.type === 'beings:scene-capture') post({ type: 'beings:scene-captured', id: data.id });
  });
  useEffect(() => {
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, []);
  const title = places().find(([key]) => key === route.view)?.[1] || t('chat');
  const activeTab = primaryTab(route.view);
  const home = tabs().some((tab) => tab.view === route.view);
  const themedLogo = theme === 'dark' ? logoWhite : logo;
  const searchTerm = search.trim().toLocaleLowerCase();
  return (
    <div
      className="web-app"
      data-view={route.view}
      data-chat-panel={route.view === 'chat' ? chatPanel : undefined}
    >
      <aside className="ios-sidebar">
        <a className="ios-brand" href="#chat" onClick={() => navigateTab('chat')}>
          <img src={themedLogo} alt="" />
          <span>Beings Town</span>
        </a>
        <TabNavigation active={activeTab} navigate={navigateTab} />

        <button
          className="ios-sidebar-profile"
          aria-label={t('beingConnectionSettings')}
          onClick={() => setSettings(true)}
        >
          <span className="ios-sidebar-avatar">
            <img src={themedLogo} alt="" />
          </span>
          <span>
            <strong>{connection?.name || t('yourBeing')}</strong>
            <small>
              <span className={`web-dot ${connection && status === 'online' ? 'online' : ''}`} />
              {connection
                ? status === 'online'
                  ? commonText('connected')
                  : t('connecting')
                : t('notConnected')}
            </small>
          </span>
          <Icon name="chevron" size={16} />
        </button>
      </aside>
      <main className="web-main">
        <header className={`ios-header${route.view === 'chat' && connection ? ' compact' : ''}`}>
          <div>
            {!home && (
              <button
                className="ios-back"
                onClick={() => navigate(route.id ? route.view : activeTab)}
                aria-label={
                  route.id
                    ? t('backToList')
                    : t('backToValue', { value: activeTab === 'town' ? t('town') : t('discover') })
                }
              >
                <Icon name="back" size={23} />
              </button>
            )}
            <div>
              <h1>{route.view === 'chat' ? displayName || connection?.name || 'Being' : title}</h1>
              {route.view === 'chat' && connection && (
                <small className="web-connection-state">
                  <span className={`web-dot ${status === 'online' ? 'online' : ''}`} />
                  {status === 'online'
                    ? commonText('connected')
                    : status === 'offline'
                      ? t('notConnected')
                      : t('connecting')}
                </small>
              )}
            </div>
          </div>
          <div className="ios-header-actions">
            {route.view === 'chat' && (
              <button
                className="web-home-trigger"
                aria-label="Being Home"
                title="Being Home"
                onClick={() => setShowHome(true)}
              >
                <Icon name="grid" size={18} />
                <span>Being Home</span>
              </button>
            )}
            {route.view === 'chat' && connection && (
              <button
                className="ios-round-button web-chat-refresh"
                aria-label={refreshId ? t('refreshingChat') : t('refreshChat')}
                title={t('refreshChat')}
                aria-busy={Boolean(refreshId)}
                disabled={Boolean(refreshId) || sceneSwitching || !chatSource}
                onClick={refreshChat}
              >
                <Icon name="refresh" size={21} />
              </button>
            )}
            {route.view === 'chat' && connection && (
              <button
                className="ios-round-button ios-mobile-chat-menu"
                aria-label={t('moreChatActions')}
                onClick={() => setChatActions(true)}
              >
                <Icon name="more" />
              </button>
            )}
            {route.view === 'chat' ? (
              <button
                className="ios-header-avatar"
                aria-label={t('beingConnectionSettings')}
                onClick={() => setSettings(true)}
              >
                <img src={themedLogo} alt="" />
                <span className={`web-dot ${connection && status === 'online' ? 'online' : ''}`} />
              </button>
            ) : route.view === 'town' ? (
              <button
                className="ios-round-button"
                aria-label={t('connectTown')}
                onClick={() => void town.pairing.show()}
              >
                <Icon name="link" />
              </button>
            ) : (
              <button
                className="ios-round-button"
                aria-label={theme === 'light' ? t('switchToDarkMode') : t('switchToLightMode')}
                onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}
              >
                <Icon name={theme === 'light' ? 'moon' : 'sun'} />
              </button>
            )}
          </div>
        </header>
        <section
          className="web-chat"
          aria-busy={sceneSwitching}
          hidden={route.view !== 'chat'}
          aria-label={t('beingChat')}
        >
          {connection && sceneGroup && sceneGroup.scenes.length > 1 && (
            <div className="web-scene-toolbar">
              <ChatHistoryPicker
                sessions={sceneGroup.scenes}
                mainTitle={sceneGroup.generatedMainTitle ? sharedText('mainChat') : undefined}
                current={sceneGroup.active}
                activity={sceneActivity}
                select={openHistory}
                disabled={sceneSwitching}
              />
            </div>
          )}
          {sceneError && (
            <p className="form-error" role="alert">
              {sceneError}
            </p>
          )}
          {connection && (
            <div className="web-chat-tools">
              <button
                onClick={() => {
                  setSearchOpen(true);
                }}
              >
                <Icon name="search" size={17} />
                {t('searchChats')}
              </button>
              <button onClick={() => post({ type: 'beings:chat-action', action: 'model' })}>
                <Icon name="sliders" size={17} />
                {commonText('modelSettings')}
              </button>
              <button onClick={() => post({ type: 'beings:chat-action', action: 'being' })}>
                <Icon name="info" size={17} />
                {t('aboutBeing')}
              </button>
            </div>
          )}
          {connection ? (
            sourceConnection.current === connection &&
            chatSource && (
              <iframe
                inert={sceneSwitching}
                key={connection.endpoint + connection.token + connection.relaySecret}
                ref={frame}
                src={chatSource}
                title={t('beingChat')}
                referrerPolicy="no-referrer"
                sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-downloads"
                onLoad={() => {
                  post({ type: 'beings:appearance', theme });
                  post({ type: 'beings:reading', size: readingSize });
                }}
              />
            )
          ) : (
            <ChatWelcome connect={() => setSettings(true)} logo={themedLogo} />
          )}
        </section>
        <section className="ios-scroll-page" hidden={route.view === 'chat'}>
          {route.view === 'town' && (
            <TownHome
              navigate={navigate}
              paired={town.live?.phase === 'connected'}
              pair={() => void town.pairing.show()}
            />
          )}
          {route.view === 'discover' && <DiscoverHome navigate={navigate} />}
          {route.view === 'settings' && (
            <SettingsPage
              installation={installation}
              name={connection?.name}
              townName={town.live?.display || town.live?.beingId}
              connected={Boolean(connection)}
              theme={theme}
              setTheme={setTheme}
              readingSize={readingSize}
              setReadingSize={setReadingSize}
              connect={() => setSettings(true)}
              openHome={() => setShowHome(true)}
              pair={() => void town.pairing.show()}
              logo={themedLogo}
            />
          )}
          <div className="web-town" hidden={home}>
            <div className="ios-detail-description">
              {route.view === 'kits'
                ? t('marketplaceIntro')
                : definitions()[route.view === 'directory' ? 'town' : route.view]?.description}
            </div>
            <Town model={town} />
          </div>
        </section>
        <TabNavigation active={activeTab} navigate={navigateTab} mobile />
      </main>
      <TownAuth model={town} pairPrompt={pairPrompt} />
      {showHome && <HomePanel connection={connection} close={() => setShowHome(false)} />}
      <TownComposer model={town} />
      <Dialog
        open={chatActions}
        onClose={() => setChatActions(false)}
        id="ios-chat-actions"
        aria-labelledby="ios-chat-actions-title"
        dismissOnBackdrop
      >
        <div className="dialog-heading">
          <h2 id="ios-chat-actions-title">{t('chatOptions')}</h2>
          <button
            className="close"
            aria-label={t('closeChatOptions')}
            onClick={() => setChatActions(false)}
          />
        </div>
        <div className="ios-action-list">
          <button
            onClick={() => {
              setChatActions(false);
              setSearchOpen(true);
            }}
          >
            <Icon name="search" />
            {t('searchChats')}
          </button>
          <button
            onClick={() => {
              setChatActions(false);
              post({ type: 'beings:chat-action', action: 'model' });
            }}
          >
            <Icon name="sliders" />
            {commonText('modelSettings')}
          </button>
          <button
            onClick={() => {
              setChatActions(false);
              post({ type: 'beings:chat-action', action: 'being' });
            }}
          >
            <Icon name="info" />
            {t('aboutBeing')}
          </button>
        </div>
      </Dialog>
      <Dialog
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        aria-labelledby="web-search-title"
        id="web-search"
      >
        <div className="dialog-heading">
          <h2 id="web-search-title">{t('searchChats')}</h2>
          <button
            className="close"
            aria-label={t('closeSearch')}
            onClick={() => setSearchOpen(false)}
          />
        </div>
        <div className="dialog-body">
          <input
            aria-label={t('searchMessages')}
            maxLength={500}
            autoFocus
            placeholder={t('searchChatHistory')}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <p className="field-help">{t('searchResultHint')}</p>
          <div className="web-search-results">
            {entries.map((entry) => (
              <button
                key={entry.id}
                onClick={() => {
                  navigate('chat');
                  setSearchOpen(false);
                  if (sceneGroup?.scenes.some((scene) => scene.scene_id === entry.sceneId))
                    openHistory(entry.sceneId, Number(entry.id.slice('history-'.length)));
                  else post({ type: 'beings:search-jump', id: entry.id });
                }}
              >
                {entry.text}
              </button>
            ))}
            {!entries.length &&
              (searchTerm ? (
                <EmptyResults
                  compact
                  title={t('noMatchingMessages')}
                  description={t('tryOtherWordsFromTheMessage')}
                  action={{ label: commonText('clearSearch'), onClick: () => setSearch('') }}
                />
              ) : (
                <EmptyResults compact title={t('searchMessages')} description={t('searchPrompt')} />
              ))}
          </div>
        </div>
      </Dialog>
      <ConnectionDialog
        open={settings}
        connection={connection}
        close={() => setSettings(false)}
        save={(value) => {
          setConnection(value);
          setEntries([]);
          setStatus('connecting');
          setSettings(false);
          if (value) navigate('chat');
        }}
      />
      {toast && (
        <div className="web-toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}

function ConnectionDialog({
  open,
  connection,
  close,
  save,
}: {
  open: boolean;
  connection: WebConnection | null;
  close(): void;
  save(value: WebConnection | null): void;
}) {
  const [link, setLink] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setLink('');
      setError('');
    }
  }, [open]);
  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      const parsed = parseWebConnection(link);
      const resolved = await deploymentConnection(parsed);
      const url = new URL(resolved.api + '/api/status');
      url.searchParams.set('token', parsed.token);
      const response = await fetch(url, {
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error(t('verificationFailed', { status: response.status }));
      const data = await response.json();
      if (!data || typeof data !== 'object' || Array.isArray(data))
        throw new Error(t('beingReturnedAnInvalidResponse'));
      saveConnection(parsed);
      save(parsed);
    } catch (reason) {
      setError(
        reason instanceof TypeError
          ? t('connectionTroubleshooting')
          : reason instanceof Error
            ? reason.message
            : t('connectionFailedTryAgain'),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      busy={busy}
      aria-labelledby="web-settings-title"
      id="web-settings"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="dialog-heading">
          <h2 id="web-settings-title">{t('connectBeing')}</h2>
          <button
            type="button"
            className="close"
            aria-label={t('closeSettings')}
            disabled={busy}
            onClick={close}
          />
        </div>
        <div className="dialog-body">
          <h3>{t('connectYourBeing')}</h3>
          <p className="field-help">{t('pasteTheFullLoomLinkIncluding')}</p>
          {connection && (
            <p className="web-current">
              {t('currentBeing')}
              {connection.name}
            </p>
          )}
          <label htmlFor="web-link">{t('loomLink')}</label>
          <input
            id="web-link"
            type="password"
            autoComplete="off"
            placeholder="https://example.com/your-being/?token=…"
            value={link}
            disabled={busy}
            onChange={(event) => setLink(event.target.value)}
            required
          />
          <p className="field-help">{t('townUsesASeparateIdentityPair')}</p>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="dialog-footer">
          {connection && (
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => {
                try {
                  saveConnection(null);
                  save(null);
                } catch (reason) {
                  setError(
                    reason instanceof Error
                      ? reason.message
                      : t('couldntClearTheConnectionTryAgain'),
                  );
                }
              }}
            >
              {t('disconnectBeing')}
            </button>
          )}
          <button className="primary" disabled={busy || !link.trim()}>
            {busy ? t('verifying') : t('connectBeing')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
