import { useSwipe } from './swipe';
import type { LetterEntry } from '../desktop/renderer/chat/components/letter-card';
import {
  activeDesktopTheme,
  defaultThemes,
  dialogueThemeKey,
  readBeingThemeProposal,
} from '../desktop/shared/theme';
import { BeingOrb, useBeingStatus } from '../desktop/renderer/app/components/being-orb';
import { IconButton } from '../desktop/renderer/shared/components/icon-button';
import { Icon as Glyph } from '../desktop/renderer/shared/icons/icon';
import { t as appText } from '../desktop/renderer/locales/app';
import { SplitChatToggle } from '../desktop/renderer/shared/components/split-chat-toggle';
import { WebSettings } from './settings';
import { useWebAppearance } from './appearance';
import { useShortcutBindings } from '../desktop/renderer/shared/shortcuts';
import { dispatchShortcuts, useKeyboard } from '../desktop/renderer/shared/shortcuts';
import { localized } from '../desktop/shared/i18n';
import { useLocale } from '../desktop/renderer/shared/hooks/use-locale';
import { t } from './locales';
import { t as sharedText } from '../desktop/shared/locales/common';
import { t as commonText } from '../desktop/renderer/shared/locales/common';
import { EmptyResults } from '../desktop/renderer/shared/components/empty-results';
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { installWebViewport, phoneQuery } from './viewport';
import { HomePanel } from './home-panel';
import { Town } from '../desktop/renderer/town/page';
import { TownModel } from '../desktop/renderer/town/models/town';
import { definitions } from '../desktop/renderer/town/models/views';
import { TownAuth } from '../desktop/renderer/town/components/auth';
import { TownComposer } from '../desktop/renderer/town/components/composer';
import { SceneStore } from '../desktop/renderer/shared/models/scene';
import { Dialog } from '../desktop/renderer/shared/components/dialog';
import { Store } from '../desktop/renderer/shared/models/store';
import { useModel } from '../desktop/renderer/shared/hooks/use-model';
import { beingMonogram, resolveBeingDisplayName } from '../desktop/renderer/shared/lib/being-name';
import { createTownAPI, savedTownName } from './town-api';
import {
  CONNECTION_KEY,
  saveConnection,
  parseWebConnection,
  readConnection,
  deploymentConnection,
  type WebConnection,
} from './connection';
import { Icon } from '../desktop/renderer/shared/icons/web';
import { SceneCreationForm } from '../desktop/renderer/app/components/scene-creation-form';
import { editScenes, loadScenes, type WebScenes } from './scenes';
import { SbsControl } from '../desktop/renderer/shared/components/sbs-control';
import { ChatHistoryPicker } from '../desktop/renderer/shared/components/chat-history-picker';
import { ChatSceneStatuses } from '../desktop/renderer/shared/models/chat-scene-statuses';
import { isChatSceneActivityMap } from '../desktop/shared/chat/activity';
import {
  tabs,
  primaryTab,
  WebRail,
  MobileNavigation,
  ChatWelcome,
  TownHome,
  DiscoverHome,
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
const inactiveTown = new Store();
const readRoute = () => {
  const [view, id] = location.hash.slice(1).split('/');
  if (workspaceSize() === 'phone' && view !== 'settings') return { view: 'chat', id: undefined };
  return {
    view: places().some(([key]) => key === view) ? view : 'chat',
    id: id && /^[\w-]{1,160}$/.test(id) ? id : undefined,
  };
};
const wideQuery = '(min-width: 1024px)';
const workspaceSize = () =>
  matchMedia(wideQuery).matches ? 'wide' : matchMedia(phoneQuery).matches ? 'phone' : 'tablet';

export function WebApp({
  installation,
  account,
  letterEntry,
  logout,
  reread,
}: {
  installation: InstallController;
  account?: WebConnection;
  letterEntry?: LetterEntry | null;
  logout?: () => void;
  reread?: () => void;
}) {
  useLocale();
  // PortalEntry keys this component by account and Being. A rename must not reload chat.
  const [connection, setConnection] = useState(() => account ?? readConnection());
  const [login, setLogin] = useState(false);
  const [toast, setToast] = useState('');
  const appearance = useWebAppearance(setToast);
  useEffect(() => installWebViewport(), []);
  useEffect(() => {
    if (account) return;
    const onStorage = (event: StorageEvent) => {
      if (event.key !== CONNECTION_KEY && event.key !== null) return;
      if (!readConnection()) {
        setConnection(null);
        setLogin(false);
        setToast('');
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [account]);
  if (!connection)
    return (
      <>
        <div className="web-login">
          <ChatWelcome
            connect={() => setLogin(true)}
            logo={appearance.colorScheme === 'dark' ? logoWhite : logo}
          />
        </div>
        <ConnectionDialog
          open={login}
          close={() => setLogin(false)}
          save={(value) => {
            setLogin(false);
            location.hash = 'chat';
            setConnection(value);
          }}
        />
      </>
    );
  return (
    <Workspace
      installation={installation}
      connection={connection}
      profileName={account?.name}
      logout={logout}
      reread={reread}
      letterEntry={letterEntry}
      setConnection={setConnection}
      appearance={appearance}
      toast={toast}
      setToast={setToast}
    />
  );
}

function dismissNavigationPopovers() {
  document
    .querySelectorAll<HTMLElement>(
      '.web-rail-popover:popover-open, .web-chat-scene :popover-open, .web-scene-toolbar :popover-open',
    )
    .forEach((menu) => {
      menu.hidePopover();
    });
}

function Workspace({
  letterEntry,
  installation,
  connection,
  profileName,
  setConnection,
  logout,
  reread,
  appearance,
  toast,
  setToast,
}: {
  installation: InstallController;
  connection: WebConnection;
  profileName?: string;
  letterEntry?: LetterEntry | null;
  logout?: () => void;
  reread?: () => void;
  setConnection(value: WebConnection | null): void;
  appearance: ReturnType<typeof useWebAppearance>;
  toast: string;
  setToast(value: string): void;
}) {
  const [settingsTab, setSettingsTab] = useState('general');
  const [{ route, settingsOpen }, setLocation] = useState(() => {
    const page = readRoute();
    const settingsOpen = page.view === 'settings';
    return { route: settingsOpen ? { view: 'chat', id: undefined } : page, settingsOpen };
  });
  const [splitOpen, setSplitOpen] = useState(true);
  const [size, setSize] = useState(workspaceSize);
  const wide = size === 'wide';
  const phone = size === 'phone';
  // Only an explicitly opened or used panel follows the user into overlay mode.
  const [homeOpen, setHomeOpen] = useState<boolean>();
  const homeAction = useRef<HTMLButtonElement>(null);
  const focusHomeAction = useRef(false);
  const panelOpen = route.view === 'chat' && (wide || !settingsOpen) && (homeOpen ?? wide);
  // Only move focus on an explicit open or close, never on a breakpoint change.
  useLayoutEffect(() => {
    if (!focusHomeAction.current) return;
    focusHomeAction.current = false;
    homeAction.current?.focus({ preventScroll: true });
  }, [panelOpen]);
  useEffect(() => {
    const phoneMedia = matchMedia(phoneQuery);
    const wideMedia = matchMedia(wideQuery);
    const resize = () => setSize(workspaceSize());
    phoneMedia.addEventListener('change', resize);
    wideMedia.addEventListener('change', resize);
    resize();
    return () => {
      phoneMedia.removeEventListener('change', resize);
      wideMedia.removeEventListener('change', resize);
    };
  }, []);
  const closeHome = () => setHomeOpen(wide ? false : undefined);
  const [pairPrompt, setPairPrompt] = useState<string>();
  const [mobileTownName, setMobileTownName] = useState('');
  useEffect(() => {
    if (phone && connection.portalFetch) return;
    let active = true;
    void loadTownConnection()
      .then((value) => {
        if (!active) return;
        if (phone) setMobileTownName(savedTownName(value, connection.name));
        else setPairPrompt(pairingPrompt(value));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [phone, connection]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [refreshId, setRefreshId] = useState('');
  const refreshRef = useRef('');
  refreshRef.current = refreshId;
  const [search, setSearch] = useState('');
  const [entries, setEntries] = useState<{ id: string; text: string; sceneId: string }[]>([]);
  const [status, setStatus] = useState('connecting');
  const [chatName, setChatName] = useState('');
  const [directProfileName, setDirectProfileName] = useState('');
  const [creatingScene, setCreatingScene] = useState(false);
  const [sceneGroup, setSceneGroup] = useState<WebScenes>();
  const [sceneActivity, setSceneActivity] =
    useState<Pick<ChatSceneStatuses, 'current' | 'live' | 'liveSince'>>();
  const sceneStatuses = useRef<ChatSceneStatuses>(null);
  const [sceneError, setSceneError] = useState('');
  const [chatSource, setChatSource] = useState('');
  const [wake, setWake] = useState<boolean>();
  const [wakeUnavailable, setWakeUnavailable] = useState(false);
  const [wakeActivity, setWakeActivity] = useState<{ origin: string; phase?: string }>();
  const [sceneWake, setSceneWake] = useState<{ sceneId: string; show: boolean }>();
  const [allScenes, setAllScenes] = useState(false);
  const [wakeBusy, setWakeBusy] = useState(false);
  const [chatPanel, setChatPanel] = useState<string | null>(null);
  const [sceneSwitching, setSceneSwitching] = useState(false);
  const sourceConnection = useRef<WebConnection | null>(null);
  const sceneRef = useRef<WebScenes | undefined>(undefined);
  const revisionRef = useRef('');
  const {
    colorScheme: theme,
    desktopPalette,
    readingSize,
    chatLayout,
    chatHistoryLimit,
    showReasoning,
  } = appearance;
  const palette = desktopPalette === defaultThemes[theme] ? undefined : desktopPalette;
  const bindings = useShortcutBindings();
  const initialHistoryLimit = useEffectEvent(() => chatHistoryLimit);
  const wakeDisabled = wakeBusy || status !== 'online' || sceneSwitching;
  const toggleWake = () => {
    if (wakeDisabled || wake === undefined) return;
    setWakeBusy(true);
    post({ type: 'beings:sbs-toggle' });
  };
  const frame = useRef<HTMLIFrameElement>(null);
  const notify = useCallback(
    (message: unknown) => setToast(message instanceof Error ? message.message : String(message)),
    [setToast],
  );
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
      setToast(t('refreshTimedOutCheckYourConnection'));
    }, 30000);
    return () => clearTimeout(timer);
  }, [refreshId, setToast]);
  useEffect(() => {
    setEntries([]);
    if (searchOpen) post({ type: 'beings:search-request', query: search });
  }, [searchOpen, search, chatSource]);
  const selectScene = (group: WebScenes, historySeq?: number) => {
    setSceneSwitching(true);
    setAllScenes(group.scope === 'all');
    post({
      type: 'beings:session-select',
      scene: group.scenes.find((scene) => scene.scene_id === group.active),
      scenes: group.scenes,
      historySeq,
      scope: group.scope,
    });
  };
  const showScene = (next: WebScenes, historySeq?: number) => {
    if (sceneRef.current?.active !== next.active) setSceneWake(undefined);
    sceneRef.current = next;
    setSceneGroup(next);
    selectScene(next, historySeq);
  };
  const openHistory = (id: string, historySeq?: number) => {
    const group = sceneRef.current;
    if (group?.scenes.some((scene) => scene.scene_id === id))
      showScene({ ...group, active: id, scope: 'current' }, historySeq);
  };
  const updateScenes = async (change: { create: string } | { remove: string }) => {
    if (
      !sceneRef.current ||
      sourceConnection.current !== connection ||
      sceneSwitching ||
      ('create' in change && !appearance.sceneCreationEnabled)
    )
      throw Error(t('couldntLoadChats'));
    showScene(editScenes(connection.endpoint, sceneRef.current.active, change));
  };
  const openSearch = () => setSearchOpen(true);
  useKeyboard((event) => {
    if (document.querySelector('dialog[open], :popover-open')) return;
    dispatchShortcuts(event, {
      chat: () => navigateTab('chat'),
      settings: () => navigate('settings'),
      search: openSearch,
    });
  });
  const navigateTab = (view: string) => {
    const group = sceneRef.current;
    if (view === 'chat' && group && group.active !== group.scenes[0].scene_id)
      openHistory(group.scenes[0].scene_id);
    navigate(view);
  };
  useEffect(() => {
    setHomeOpen(undefined);
    setChatName('');
    setDirectProfileName('');
    setStatus('connecting');
    setChatSource('');
    setRefreshId('');
    setCreatingScene(false);
    setSceneGroup(undefined);
    setSceneActivity(undefined);
    sceneStatuses.current = null;
    sceneRef.current = undefined;
    revisionRef.current = '';
    setSceneError('');
    setWake(undefined);
    setWakeUnavailable(false);
    setWakeActivity(undefined);
    setSceneWake(undefined);
    setAllScenes(false);
    setWakeBusy(false);
    setChatPanel(null);
    setSceneSwitching(false);
    sourceConnection.current = connection;
    try {
      const group = loadScenes(connection.endpoint);
      sceneStatuses.current = new ChatSceneStatuses();
      sceneRef.current = group;
      setSceneGroup(group);
      revisionRef.current = crypto.randomUUID();
      const scene = group.scenes.find((item) => item.scene_id === group.active)!;
      setChatSource(
        `./conversation.html?${new URLSearchParams({ history_scope: connection.endpoint, history_limit: String(initialHistoryLimit()), name: connection.name, main_scene_id: group.scenes[0].scene_id, scene_id: scene.scene_id, scene_label: scene.scene_meta.scene_label, scene_strict: connection.portalFetch ? '0' : '1', scene_scope: group.scope, revision: revisionRef.current })}`,
      );
    } catch (error) {
      setSceneError(error instanceof Error ? error.message : t('couldntLoadChats'));
    }
  }, [connection]);
  const [resources, setResources] = useState<{ town: TownModel; scenes: SceneStore }>();
  useEffect(() => {
    if (phone) return;
    const transport = createTownAPI(connection.portalFetch ? connection : undefined);
    const scenes = new SceneStore();
    const town = new TownModel(
      transport.api,
      notify,
      navigate,
      scenes,
      () => {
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
      () => true,
    );
    town.supportsLocalKits = false;
    const stop = town.start();
    setResources({ town, scenes });
    return () => {
      stop();
      transport.dispose();
      setResources(undefined);
    };
  }, [phone, connection, notify]);
  const town = phone ? undefined : resources?.town;
  useModel(town ?? inactiveTown);
  const beingId = connection.beingId ?? connection.name;
  const beingName = resolveBeingDisplayName({
    homeOnly: !!connection.portalFetch,
    id: beingId,
    chatName,
    townName: phone ? mobileTownName : town?.displayName,
    profileName: connection.portalFetch ? profileName : directProfileName,
  });
  const monogram = beingMonogram(beingName, beingId);
  useEffect(() => {
    const change = () => {
      const page = readRoute();
      setLocation((previous) =>
        page.view === 'settings'
          ? { route: previous.route, settingsOpen: true }
          : { route: page, settingsOpen: false },
      );
    };
    if (phone)
      setLocation((prev) =>
        prev.route.view === 'chat' ? prev : { ...prev, route: { view: 'chat', id: undefined } },
      );
    window.addEventListener('hashchange', change);
    return () => {
      window.removeEventListener('hashchange', change);
    };
  }, [phone]);
  useEffect(() => {
    resources?.scenes.configure(connection.name, connection.endpoint);
  }, [resources, connection]);
  useEffect(() => {
    if (!town || !resources) return;
    const view =
      route.view === 'directory'
        ? 'town'
        : ['town', 'discover'].includes(route.view)
          ? 'chat'
          : route.view;
    resources.scenes.enter(view as Parameters<SceneStore['enter']>[0]);
    town.show(view, route.id);
    town.changed();
  }, [route, resources, town]);
  const sendLetter = () => {
    if (connection.portalFetch) post({ type: 'beings:letter', entry: letterEntry ?? null });
  };
  useEffect(sendLetter, [connection.portalFetch, letterEntry]);
  const sendAppearance = () => {
    post({
      type: 'beings:appearance',
      theme,
      palette,
      dialoguePreset: dialogueThemeKey(desktopPalette),
    });
  };
  useEffect(sendAppearance, [theme, palette, desktopPalette]);
  const sendDisplayName = () => post({ type: 'beings:display-name', name: beingName });
  useEffect(sendDisplayName, [beingName]);
  const sendPreferences = () => {
    sendDisplayName();
    sendLetter();
    sendAppearance();
    post({ type: 'beings:reading', size: readingSize, layout: chatLayout });
    post({ type: 'beings:history-limit', limit: chatHistoryLimit });
    post({ type: 'beings:reasoning-display', show: showReasoning });
    post({ type: 'beings:shortcut-bindings', bindings });
  };
  useLayoutEffect(() => {
    post({ type: 'beings:reading', size: readingSize, layout: chatLayout });
  }, [readingSize, chatLayout]);
  useEffect(() => {
    post({ type: 'beings:history-limit', limit: chatHistoryLimit });
  }, [chatHistoryLimit]);
  useEffect(() => {
    post({ type: 'beings:reasoning-display', show: showReasoning });
  }, [showReasoning]);
  useEffect(() => {
    post({ type: 'beings:shortcut-bindings', bindings });
  }, [bindings]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), 4500);
    return () => clearTimeout(timer);
  }, [toast, setToast]);
  const [menuOpen, setMenuOpen] = useState(false);
  const canOpenMenu =
    size === 'phone' && !settingsOpen && !panelOpen && !searchOpen && !creatingScene;
  useEffect(() => setMenuOpen(false), [route.view, route.id, size, settingsOpen]);
  useSwipe('.web-main', canOpenMenu && !menuOpen, () => setMenuOpen(true));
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
    if (data.type === 'beings:chat-pointerdown') {
      dismissNavigationPopovers();
      return;
    }
    if (
      data.type === 'beings:mobile-navigation' &&
      canOpenMenu &&
      route.view === 'chat' &&
      !chatPanel
    )
      setMenuOpen(true);
    if (data.type === 'beings:apply-theme-proposal') {
      const proposal = readBeingThemeProposal(data.proposal);
      if (!proposal) return;
      const { variant, surface, foreground, accent } = proposal;
      const current = activeDesktopTheme(appearance.themePreferences, variant);
      void appearance
        .changeDesktopTheme({
          variant,
          theme: { ...current, surface, foreground, ink: foreground, accent },
          activate: true,
        })
        .then(() => notify(appText('themeApplied')));
      return;
    }
    if (data.type === 'beings:letter-request') sendLetter();
    if (
      data.type === 'beings:open-letter' &&
      connection.portalFetch &&
      letterEntry != null &&
      data.at === letterEntry.at &&
      data.unread === letterEntry.unread
    )
      reread?.();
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
      setSceneActivity({
        current: statuses.current,
        live: statuses.live,
        liveSince: statuses.liveSince,
      });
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
      sendPreferences();
    }
    if (
      (data.type === 'beings:being-name' ||
        (!connection.portalFetch && data.type === 'beings:home-profile-name')) &&
      typeof data.name === 'string' &&
      data.name.length <= 128
    ) {
      if (data.type === 'beings:being-name') setChatName(data.name.trim());
      else setDirectProfileName(data.name.trim());
    }
    if (data.type === 'beings:open-place' && typeof data.view === 'string')
      navigate(data.view, typeof data.id === 'string' ? data.id : undefined);
    if (
      data.type === 'beings:connection' &&
      ['online', 'connecting', 'reconnecting', 'degraded', 'offline'].includes(data.state)
    )
      setStatus(data.state);
    if (
      data.type === 'beings:sbs-state' &&
      (typeof data.enabled === 'boolean' || data.known === false)
    ) {
      setWakeUnavailable(data.known === false);
      setWake(data.known === false ? undefined : data.enabled);
      setWakeBusy(false);
    }
    if (data.type === 'beings:sbs-activity') {
      if (data.origin === null || data.origin === '') setWakeActivity(undefined);
      else if (typeof data.origin === 'string' && data.origin.length <= 64)
        setWakeActivity({
          origin: data.origin,
          phase: ['thinking', 'working', 'replying'].includes(data.phase) ? data.phase : undefined,
        });
    }
    if (
      data.type === 'beings:scene-sbs-state' &&
      typeof data.sceneId === 'string' &&
      data.sceneId === sceneRef.current?.active &&
      typeof data.show === 'boolean'
    )
      setSceneWake({ sceneId: data.sceneId, show: data.show });
    if (
      data.type === 'beings:history-scope-state' &&
      (data.sceneId === undefined || data.sceneId === sceneRef.current?.active) &&
      (data.scope === 'current' || data.scope === 'all')
    )
      setAllScenes(data.scope === 'all');
    if (data.type === 'beings:open-settings') navigate('settings');
    if (data.type === 'beings:chat-search') openSearch();
    if (data.type === 'beings:home-chat') navigateTab('chat');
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
      setEntries(
        data.entries.filter(
          (entry: { sceneId: string }) =>
            !entry.sceneId ||
            sceneRef.current?.scenes.some((scene) => scene.scene_id === entry.sceneId),
        ),
      );
    if (data.type === 'beings:scene-draft-result' && !town?.receiveContactDraft(data))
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
    window.addEventListener('blur', dismissNavigationPopovers);
    return () => {
      window.removeEventListener('message', receive);
      window.removeEventListener('blur', dismissNavigationPopovers);
    };
  }, []);
  const title = places().find(([key]) => key === route.view)?.[1] || t('chat');
  const activeTab = primaryTab(route.view);
  const home = tabs().some((tab) => tab.view === route.view);
  const canSplit = wide && !home;
  const split = canSplit && splitOpen;
  const connectionLabel =
    status === 'offline'
      ? t('notConnected')
      : status === 'online'
        ? commonText('connected')
        : t('connecting');
  const currentScene = sceneGroup?.scenes.find((scene) => scene.scene_id === sceneGroup.active);
  const beingStatus = useBeingStatus(
    status === 'online',
    false,
    sceneGroup && sceneActivity?.live[sceneGroup.active],
    sceneGroup && sceneActivity?.liveSince.get(sceneGroup.active),
  );
  const refreshDisabled = Boolean(refreshId) || sceneSwitching || !chatSource;
  const currentTitle =
    sceneGroup?.generatedMainTitle && currentScene === sceneGroup.scenes[0]
      ? sharedText('mainChat')
      : currentScene?.scene_meta.scene_label;
  const picker = sceneGroup &&
    (sceneGroup.scenes.length > 1 || appearance.sceneCreationEnabled) && (
      <ChatHistoryPicker
        key={connection.endpoint}
        sessions={sceneGroup.scenes}
        mainTitle={sceneGroup.generatedMainTitle ? sharedText('mainChat') : undefined}
        current={sceneGroup.active}
        activity={sceneActivity?.current}
        select={openHistory}
        remove={(id) => updateScenes({ remove: id })}
        onCreate={appearance.sceneCreationEnabled ? () => setCreatingScene(true) : undefined}
        disabled={sceneSwitching}
      />
    );
  const visibleScene = sceneWake?.sceneId === sceneGroup?.active ? sceneWake : undefined;
  const openSettings = (tab: string) => {
    if (!wide && panelOpen) closeHome();
    setSettingsTab(tab);
    navigate('settings');
  };
  const about = (action: 'being' | 'privacy') => {
    navigate('chat');
    post({ type: 'beings:chat-action', action });
  };
  const signOut = () => {
    try {
      saveConnection(null);
    } catch (error) {
      notify(error);
      return;
    }
    setToast('');
    location.hash = 'chat';
    setConnection(null);
  };
  const searchTerm = search.trim().toLocaleLowerCase();
  return (
    <div
      className="web-app"
      data-view={route.view}
      data-chat-panel={route.view === 'chat' ? chatPanel : undefined}
    >
      {!phone && (
        <WebRail
          active={route.view}
          canReturnToMainChat={
            !sceneSwitching && (route.view !== 'chat' || currentScene !== sceneGroup?.scenes[0])
          }
          signOut={logout ?? signOut}
          about={about}
          name={beingName}
          initial={monogram.initial}
          navigate={navigateTab}
          searchOpen={searchOpen}
          search={openSearch}
        />
      )}
      {menuOpen && canOpenMenu && (
        <MobileNavigation
          active={route.view}
          logo={theme === 'dark' ? logoWhite : logo}
          navigate={navigateTab}
          close={() => setMenuOpen(false)}
          search={openSearch}
          about={about}
          signOut={logout ?? signOut}
          refresh={chatSource && !sceneSwitching && !refreshId ? refreshChat : undefined}
          group={sceneGroup}
          select={(id) => {
            openHistory(id);
            navigate('chat');
          }}
          busy={sceneSwitching}
          create={
            appearance.sceneCreationEnabled && sceneGroup
              ? () => {
                  navigate('chat');
                  setCreatingScene(true);
                }
              : undefined
          }
          name={beingName}
          initial={monogram.initial}
          online={status === 'online'}
        />
      )}
      <main className="web-main" data-split={split || undefined}>
        <header className={`ios-header${route.view === 'chat' ? ' web-chat-header' : ''}`}>
          <div>
            {phone && (
              <button
                type="button"
                className="mobile-menu-trigger"
                aria-label={t('mainNavigation')}
                aria-haspopup="dialog"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen(true)}
              >
                <span />
              </button>
            )}
            {canSplit && (
              <SplitChatToggle expanded={split} onToggle={() => setSplitOpen(!splitOpen)} />
            )}
            {!home && !phone && (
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
            {route.view !== 'chat' ? (
              <div>
                <h1>{title}</h1>
              </div>
            ) : (
              !phone && (
                <div className="web-chat-scene" title={currentTitle}>
                  {picker || <span>{currentTitle}</span>}
                </div>
              )
            )}
          </div>
          {route.view === 'chat' && (
            <div className="web-chat-identity" title={connectionLabel}>
              <SbsControl
                key={JSON.stringify([connection.endpoint, sceneGroup?.active])}
                conversation={beingStatus}
                name={beingName}
                known={wake !== undefined && !wakeDisabled}
                enabled={wake === true}
                unavailable={wakeUnavailable || status === 'offline'}
                origin={wakeActivity?.origin}
                phase={wakeActivity?.phase}
                showContent={visibleScene?.show ?? false}
                allScenes={allScenes}
                visibilityReady={!!visibleScene && !sceneSwitching}
                onVisibility={(show) => {
                  if (!visibleScene || sceneSwitching || allScenes) return;
                  post({ type: 'beings:scene-sbs', sceneId: visibleScene.sceneId, show });
                }}
                onToggle={toggleWake}
              />
            </div>
          )}
          <div className="ios-header-actions">
            {route.view === 'chat' && (
              <button
                className="ios-round-button web-chat-refresh"
                aria-label={refreshId ? t('refreshingChat') : t('refreshChat')}
                title={refreshDisabled ? undefined : t('refreshChat')}
                aria-busy={Boolean(refreshId)}
                disabled={refreshDisabled}
                onClick={refreshChat}
              >
                <Glyph name="refresh" />
              </button>
            )}
            {route.view === 'chat' && !panelOpen && (
              <IconButton
                ref={homeAction}
                aria-haspopup={wide ? undefined : 'dialog'}
                className="web-home-trigger"
                label={wide ? appText('openRightSidebar') : t('openHome')}
                onClick={() => {
                  focusHomeAction.current = true;
                  setHomeOpen(true);
                }}
              >
                <Glyph name="panel-right-open" />
              </IconButton>
            )}
            {town && route.view === 'town' && (
              <button
                className="ios-round-button"
                aria-label={t('connectTown')}
                onClick={() => void town.pairing.show()}
              >
                <Icon name="link" />
              </button>
            )}
          </div>
        </header>
        <section
          id="chat-view"
          className="web-chat"
          aria-busy={sceneSwitching}
          hidden={route.view !== 'chat' && !split}
          aria-label={t('beingChat')}
        >
          {(phone || split) && picker && <div className="web-scene-toolbar">{picker}</div>}
          {creatingScene && appearance.sceneCreationEnabled && (
            <SceneCreationForm
              create={(name) => updateScenes({ create: name })}
              close={() => setCreatingScene(false)}
            />
          )}
          {sceneError && (
            <p className="form-error" role="alert">
              {sceneError}
            </p>
          )}
          {sourceConnection.current === connection && chatSource && (
            <iframe
              inert={sceneSwitching}
              key={connection.endpoint + connection.token + connection.relaySecret}
              ref={frame}
              src={chatSource}
              title={t('beingChat')}
              referrerPolicy="no-referrer"
              sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-downloads"
              onLoad={() => {
                sendPreferences();
                post({ type: 'beings:sbs-request' });
                post({ type: 'beings:scene-sbs-request' });
                post({ type: 'beings:history-scope-request' });
              }}
            />
          )}
        </section>
        {town && (
          <section className="ios-scroll-page" hidden={route.view === 'chat'}>
            {route.view === 'town' && (
              <TownHome
                navigate={navigate}
                paired={town.live?.phase === 'connected'}
                pair={() => void town.pairing.show()}
              />
            )}
            {route.view === 'discover' && <DiscoverHome navigate={navigate} />}
            <div id="place-panel" className="web-town" hidden={home}>
              <div className="ios-detail-description">
                {route.view === 'kits'
                  ? t('marketplaceIntro')
                  : definitions()[route.view === 'directory' ? 'town' : route.view]?.description}
              </div>
              <Town model={town} />
            </div>
          </section>
        )}
      </main>
      {panelOpen && (
        <HomePanel
          signOut={logout ?? signOut}
          connection={connection}
          beingName={beingName}
          overlay={!wide}
          onSectionChange={() => setHomeOpen(true)}
          closeButtonRef={homeAction}
          close={() => {
            focusHomeAction.current = true;
            closeHome();
          }}
          profile={
            <BeingOrb
              key={sceneGroup?.active}
              name={beingName}
              initial={monogram.initial}
              palette={monogram.palette}
              connection={connectionLabel}
              status={beingStatus}
              visible
            />
          }
          details={
            <>
              <h3>{appText('currentStatus')}</h3>
              <div className="web-being-group">
                <div>
                  <Glyph name="lucide-message-circle" />
                  {appText('currentChat')}
                  <span title={currentTitle}>{currentTitle || '—'}</span>
                </div>
                <button
                  role="switch"
                  aria-label={appText('autonomousWake')}
                  aria-checked={wake === true}
                  disabled={wake === undefined || wakeDisabled}
                  onClick={toggleWake}
                >
                  <Glyph name="lucide-sun" />
                  {appText('autonomousWake')}
                  <span>
                    {appText(wakeBusy || wake === undefined ? 'pendingSync' : wake ? 'on' : 'off')}
                  </span>
                  <i aria-hidden="true" />
                </button>
              </div>
            </>
          }
          openApps={() => openSettings('apps')}
          actions={
            <>
              <button onClick={() => openSettings('models')}>
                <Glyph name="lucide-layers" />
                {commonText('modelSettings')}
                <Glyph name="chat-chevron-right" />
              </button>
              <button
                onClick={() => {
                  if (!wide) closeHome();
                  post({ type: 'beings:chat-action', action: 'privacy' });
                }}
              >
                <Glyph name="lucide-shield-check" />
                {appText('privacy')}
                <Glyph name="chat-chevron-right" />
              </button>
            </>
          }
        />
      )}
      {settingsOpen && (
        <WebSettings
          compact={phone}
          close={() => navigate(route.view, route.id)}
          installation={installation}
          connection={connection}
          town={town}
          pairPrompt={pairPrompt}
          selected={settingsTab}
          select={setSettingsTab}
          appearance={appearance}
          wake={wake}
          wakeDisabled={wakeDisabled}
          toggleWake={toggleWake}
        />
      )}
      {town && !(settingsOpen && settingsTab === 'town') && (
        <TownAuth model={town} pairPrompt={pairPrompt} />
      )}
      {town && <TownComposer model={town} />}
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
  close,
  save,
}: {
  open: boolean;
  close(): void;
  save(value: WebConnection): void;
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
          <p className="field-help town-pair-hint">{t('townUsesASeparateIdentityPair')}</p>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="dialog-footer">
          <button className="primary" disabled={busy || !link.trim()}>
            {busy ? t('verifying') : t('connectBeing')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
