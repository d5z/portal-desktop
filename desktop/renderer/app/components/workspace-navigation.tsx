import type { ToolApprovalView } from '../../../shared/security';
import { BeingOrb } from './being-orb';
import { localized } from '../../../shared/i18n';
import { t } from '../../locales/app';
import { t as commonText } from '../../shared/locales/common';
import { SegmentedTabs } from '../../shared/components/segmented-tabs';
import {
  shortcutAria,
  shortcutKeys,
  shortcutLabel,
  useShortcutBindings,
} from '../../shared/shortcuts';
import { NavigationIcon } from '../../shared/icons/navigation';
import { Icon } from '../../shared/icons/icon';
import { menuGlide } from '../../shared/components/react-bits/GlideSelectMotion';
import { WorkspaceDrawer } from '../../shared/components/workspace-drawer';
import { dshRuntime } from '../../plugins/dsh/runtime';
import { PluginIcon } from '../../plugins/icon';
import { DockTooltipGroup } from './dock-tooltip';
import { DockMorePanel } from './dock-more-panel';
import { AnimatePresence } from 'motion/react';
import { useNavigationSort } from './use-navigation-sort';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { PrivacyContent } from '../../chat/components/panels';
import { createPortal } from 'react-dom';
import { PanelResizeHandle, usePanelWidth } from '../../shared/components/panel-resize';
import type { AppModel } from '../models/app';
import { useModel } from '../../shared/hooks/use-model';
import { BeingComputer } from '../../home/components/being-computer';
import { CloudData } from '../../home/components/cloud-data';
import { t as privacyText } from '../../locales/privacy';
import { BeingLibrary } from '../../home/components/home-library';

const palettes = ['teal', 'indigo', 'clay', 'blue'] as const;
const initials = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function beingMonogram(name: string, id: string) {
  let hash = 2166136261;
  for (const character of id) hash = Math.imul(hash ^ character.codePointAt(0)!, 16777619);
  const palette = palettes[(hash >>> 0) % palettes.length];
  const initial = initials.segment(name)[Symbol.iterator]().next().value?.segment;
  return { initial, palette };
}

const beingTabs = localized(
  () =>
    [
      ['profile', t('details')],
      ['library', t('library')],
      ['computer', t('computer')],
    ] as const,
);

const destinations = localized(
  () =>
    [
      ['bonfire', commonText('bonfire'), 'rail-bonfire'],
      ['firesides', commonText('fireside'), 'rail-firesides'],
      ['mail', commonText('directMessages'), 'rail-mail'],
      ['seeds', t('seedGarden'), 'rail-seeds'],
      ['embers', commonText('bookshelf'), 'rail-embers'],
      ['scrolls', commonText('scrolls'), 'rail-scrolls'],
      ['kits', t('toolLibrary'), 'rail-kits'],
      ['announcements', commonText('announcements'), 'rail-announcements'],
      ['contacts', commonText('contacts'), 'rail-contacts'],
      ['town', t('townSquare'), 'rail-town'],
    ] as const,
);

function RailButton({
  label,
  children,
  active,
  disabled,
  unread,
  onClick,
  className = '',
  plugin = false,
  id,
  expanded,
  navigationKey,
  shortcut,
  keyBindings,
  tooltip = true,
}: {
  navigationKey?: string;
  id?: string;
  expanded?: boolean;
  label: string;
  children: ReactNode;
  active?: boolean;
  disabled?: boolean;
  unread?: boolean;
  onClick: () => void;
  className?: string;
  plugin?: boolean;
  shortcut?: string;
  keyBindings?: readonly string[];
  tooltip?: boolean;
}) {
  const animateIcon = (button: HTMLButtonElement) => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const icon = button.querySelector<SVGSVGElement>('svg[data-navigation-icon]');
    const shape = icon?.querySelector<SVGPathElement>('.rail-icon-line');
    if (!icon || !shape) return;
    const from = getComputedStyle(shape).transform;
    shape.getAnimations().forEach((animation) => animation.cancel());
    const poses =
      icon.dataset.navigationIcon === 'rail-search'
        ? ['translate(1.5px, -1px) rotate(-10deg)', 'translate(-1px, 0) rotate(4deg)']
        : ['rail-scrolls', 'rail-embers', 'rail-contacts', 'rail-announcements'].includes(
              icon.dataset.navigationIcon!,
            )
          ? ['translateY(-2px) rotate(-5deg)', 'translateY(-0.5px) rotate(2deg)']
          : icon.dataset.navigationIcon === 'rail-mail'
            ? ['translateY(-1px) rotate(8deg)', 'rotate(-3deg)']
            : ['rotate(-9deg) scale(1.06)', 'rotate(4deg) scale(1.02)'];
    shape.animate(
      [
        { transform: from, offset: 0 },
        { transform: poses[0], offset: 0.4 },
        { transform: poses[1], offset: 0.72 },
        { transform: 'none', offset: 1 },
      ],
      { duration: 680, easing: 'cubic-bezier(0.2, 0.65, 0.3, 1)' },
    );
  };
  const description = label + (unread ? t('newActivity') : '');
  return (
    <button
      data-navigation-key={navigationKey}
      id={id}
      aria-expanded={expanded}
      className={`rail-button ${className}`}
      aria-label={description}
      aria-current={active ? 'page' : undefined}
      aria-keyshortcuts={keyBindings && shortcutAria(keyBindings)}
      data-rail-tooltip={tooltip ? description : undefined}
      data-rail-shortcut={tooltip ? shortcut : undefined}
      disabled={disabled}
      data-plugin-navigation={plugin || undefined}
      onPointerDown={(event) =>
        event.currentTarget
          .querySelector('.rail-icon-line')
          ?.getAnimations()
          .forEach((animation) => animation.cancel())
      }
      onMouseEnter={(event) => animateIcon(event.currentTarget)}
      onFocus={(event) => {
        if (event.currentTarget.matches(':focus-visible')) animateIcon(event.currentTarget);
      }}
      onClick={onClick}
    >
      {children}
      {unread && <span className="rail-unread" aria-hidden="true" />}
    </button>
  );
}

const PINNED_NAVIGATION_KEY = 'beings:pinned-navigation';
function readPinnedNavigation(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(PINNED_NAVIGATION_KEY) || 'null');
    if (Array.isArray(saved) && saved.every((key) => typeof key === 'string')) return saved;
  } catch {
    /* Use defaults when local preferences are unavailable. */
  }
  return [];
}

export function WorkspaceNavigation({ app }: { app: AppModel }) {
  const bindings = useShortcutBindings();
  const chatKeys = shortcutKeys('chat', bindings),
    searchKeys = shortcutKeys('search', bindings);
  const town = useModel(app.town),
    plugins = useModel(app.plugins);
  const beingId = (app.snapshot?.settings.being || '').trim();
  const name = app.beingDisplayName;
  const [pins, setPins] = useState(readPinnedNavigation);
  const [order, setOrder] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('beings:navigation-order') || 'null');
      return Array.isArray(saved)
        ? saved.filter((key): key is string => typeof key === 'string')
        : [];
    } catch {
      return [];
    }
  });
  const [moreOpen, setMoreOpen] = useState(false);
  const morePanel = useRef<HTMLDivElement>(null);
  const railNavigation = useRef<HTMLDivElement>(null);
  const closeMore = (restoreFocus = false) => {
    setMoreOpen(false);
    if (restoreFocus) document.getElementById('rail-more-trigger')?.focus();
  };
  const entries = [
    ...destinations().map(([key, label, glyph]) => ({
      key,
      label,
      glyph,
      icon: undefined,
      active: app.view === key,
      plugin: false,
      unread: key === 'bonfire' || key === 'firesides' || key === 'mail' ? town.unread(key) : false,
      open: () => app.navigate(key),
    })),
    ...plugins.navigationViews().map(({ plugin, view }) => ({
      key: `plugin:${plugin.id}:${view.id}`,
      label: view.title,
      icon: plugins.icon(plugin.id, view.id),
      glyph: 'plugin-navigation' as const,
      plugin: true,
      unread: false,
      active:
        app.view === 'plugins' &&
        plugins.selected?.id === plugin.id &&
        plugins.selected.view === view.id,
      open: () => plugins.open(plugin.id, view.id, undefined, 'navigation'),
    })),
  ];
  const togglePin = (key: string) => {
    const next = pins.includes(key) ? pins.filter((pin) => pin !== key) : [...pins, key];
    setPins(next);
    try {
      localStorage.setItem(PINNED_NAVIGATION_KEY, JSON.stringify(next));
    } catch {
      /* Keep the session preference. */
    }
  };
  const visibleKeys = [
    'chat',
    'work',
    'search',
    ...pins.filter((key) => entries.some((entry) => entry.key === key)),
  ];
  const orderedKeys = [
    ...new Set([...order.filter((key) => visibleKeys.includes(key)), ...visibleKeys]),
  ];
  const sort = useNavigationSort(orderedKeys, (next) => {
    setOrder(next);
    try {
      localStorage.setItem('beings:navigation-order', JSON.stringify(next));
    } catch {
      /* Keep session order. */
    }
  });
  const { initial } = beingMonogram(name, beingId);
  const showNavigation =
    !app.homeOnly || (app.homeState?.desktopAccess === 'home' && !!app.chatSource);
  return (
    <nav className="workspace-rail" aria-label={t('mainNavigation')}>
      {app.startup === 'ready' && (
        <button
          type="button"
          className="rail-button rail-being"
          aria-label={t('backToMainChat', { name })}
          title={t('backToChatTitle')}
          onClick={() => void app.returnToMainChat()}
        >
          <span className="rail-scene-avatar" aria-hidden="true">
            {initial}
          </span>
        </button>
      )}
      {showNavigation && (
        <DockTooltipGroup rail={railNavigation}>
          <div className="rail-navigation" ref={railNavigation} data-warm-tooltip-scope>
            <div className="rail-links" {...sort}>
              {orderedKeys.map((key) => {
                if (key === 'chat')
                  return (
                    <RailButton
                      key={key}
                      navigationKey={key}
                      id="rail-chat-trigger"
                      tooltip={false}
                      label={t('chat')}
                      keyBindings={chatKeys}
                      active={app.view === 'chat'}
                      onClick={() => void app.returnToMainChat()}
                    >
                      <span
                        className="rail-glyph"
                        aria-hidden="true"
                        data-navigation-icon="rail-chat"
                      />
                    </RailButton>
                  );
                if (key === 'work')
                  return (
                    <RailButton
                      key={key}
                      navigationKey={key}
                      id="rail-work-trigger"
                      label={t('tasks')}
                      active={app.view === 'work'}
                      onClick={() => app.openWork()}
                    >
                      <span
                        className="rail-glyph"
                        aria-hidden="true"
                        data-navigation-icon="rail-work"
                      />
                    </RailButton>
                  );
                if (key === 'search')
                  return (
                    <RailButton
                      key={key}
                      navigationKey={key}
                      id="toggle-chat-search"
                      expanded={app.searchOpen}
                      label={t('findChats')}
                      keyBindings={searchKeys}
                      shortcut={searchKeys[0] && shortcutLabel(searchKeys[0])}
                      disabled={!app.chatSource}
                      onClick={() => app.openSearch()}
                    >
                      <span
                        className="rail-glyph"
                        aria-hidden="true"
                        data-navigation-icon="rail-search"
                      />
                    </RailButton>
                  );
                const entry = entries.find((entry) => entry.key === key)!;
                return (
                  <RailButton
                    key={key}
                    navigationKey={key}
                    label={entry.label}
                    active={entry.active}
                    plugin={entry.plugin}
                    unread={entry.unread}
                    onClick={entry.open}
                  >
                    {entry.plugin ? (
                      <PluginIcon icon={entry.icon} />
                    ) : (
                      <NavigationIcon name={entry.glyph} />
                    )}
                  </RailButton>
                );
              })}
              <div
                id="dsh-navigation"
                className="dsh-navigation"
                ref={dshRuntime.setNavigationHost}
              />
            </div>
            <RailButton
              id="rail-more-trigger"
              label={moreOpen ? t('collapseMoreFeatures') : t('moreFeatures')}
              expanded={moreOpen}
              active={entries.some((entry) => !pins.includes(entry.key) && entry.active)}
              unread={entries.some((entry) => !pins.includes(entry.key) && entry.unread)}
              onClick={() => setMoreOpen((open) => !open)}
            >
              {moreOpen ? (
                <NavigationIcon name="rail-collapse" />
              ) : (
                <span className="rail-glyph" aria-hidden="true" data-navigation-icon="rail-more" />
              )}
            </RailButton>
          </div>
        </DockTooltipGroup>
      )}
      <div className="rail-settings-placeholder" aria-hidden="true" />
      {createPortal(
        <AnimatePresence>
          {moreOpen && (
            <DockMorePanel key="dock-more" panel={morePanel} onClose={closeMore}>
              <header>
                <div>
                  <strong>{t('moreFeatures')}</strong>
                  <p>{t('pinFeatures')}</p>
                </div>
                <button
                  type="button"
                  aria-label={t('collapseMoreFeatures')}
                  onClick={() => closeMore(true)}
                >
                  <Icon name="chat-close" />
                </button>
              </header>
              <div className="rail-more-list">
                {entries.map((entry) => (
                  <div className="rail-more-row" key={entry.key}>
                    <button
                      className="rail-more-destination"
                      aria-current={entry.active ? 'page' : undefined}
                      data-plugin-navigation={entry.plugin || undefined}
                      onClick={() => {
                        closeMore();
                        entry.open();
                      }}
                    >
                      {entry.plugin ? (
                        <PluginIcon icon={entry.icon} />
                      ) : (
                        <NavigationIcon name={entry.glyph} />
                      )}
                      <span>{entry.label}</span>
                      {entry.unread && <i aria-label={t('unreadActivity')} />}
                    </button>
                    <button
                      className="rail-pin-button"
                      aria-label={t('pinAction', {
                        action: pins.includes(entry.key) ? t('unpin') : t('pinToLeft'),
                        label: entry.label,
                      })}
                      aria-pressed={pins.includes(entry.key)}
                      title={pins.includes(entry.key) ? t('unpin') : t('pinToLeft')}
                      onClick={() => togglePin(entry.key)}
                    >
                      <NavigationIcon name="rail-pin" />
                    </button>
                  </div>
                ))}
              </div>
            </DockMorePanel>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </nav>
  );
}
// Load on first visit, then keep state when the tab or the whole panel is hidden.
function RetainedBeingTab({ active, children }: { active: boolean; children: ReactNode }) {
  const [visited, setVisited] = useState(false);
  useEffect(() => {
    if (active) setVisited(true);
  }, [active]);
  return active || visited ? children : null;
}

export function BeingInfo({
  app,
  approval,
}: {
  app: AppModel;
  approval?: ToolApprovalView['conversation'];
}) {
  const currentScene = app.snapshot?.chatScene?.scene_id;
  const activity = currentScene ? app.chatSceneStatuses.live[currentScene] : undefined;
  useModel(app.town);
  const panel = useRef<HTMLElement>(null);
  const [width, setWidth] = usePanelWidth('being', 320);
  const [browserHost, setBrowserHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    setBrowserHost(panel.current?.parentElement || null);
  }, []);
  const [tab, setTab] = useState<ReturnType<typeof beingTabs>[number][0]>('profile');
  const [detail, setDetail] = useState<'privacy' | 'cloud'>();
  const privacyOpen = !!detail;
  const heading = detail === 'cloud' ? privacyText('manage') : t('privacy');
  const cloudEntry = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (app.beingInfoOpen) {
      setTab('profile');
      setDetail(undefined);
    }
  }, [app.beingInfoOpen]);
  const privacyEntry = useRef<HTMLButtonElement>(null);
  const privacyBack = useRef<HTMLButtonElement>(null);
  const closePrivacy = () => {
    setDetail(undefined);
    requestAnimationFrame(() => (detail === 'cloud' ? cloudEntry : privacyEntry).current?.focus());
  };
  useEffect(() => {
    if (privacyOpen) privacyBack.current?.focus();
  }, [privacyOpen]);
  const beingId = (app.snapshot?.settings.being || '').trim();
  const name = app.beingDisplayName;
  const { initial, palette } = beingMonogram(name, beingId);
  const status = !app.beingConnected
    ? commonText('disconnected')
    : {
        online: commonText('connected'),
        connecting: t('connecting'),
        reconnecting: t('reconnecting'),
        offline: t('offline'),
        degraded: t('unstableConnection'),
      }[app.connection] || t('checkingConnection');
  const hidden =
    !app.beingInfoOpen || app.view !== 'chat' || (app.subagentSettingsOpen && !app.settingsRoute);
  const browserAvailable = app.view === 'chat' && !(app.subagentSettingsOpen && !app.settingsRoute);
  const endpoint = app.snapshot?.settings.endpoint;
  const modelKey = JSON.stringify([
    endpoint,
    app.snapshot?.settings.being,
    app.snapshot?.settings.hasToken,
  ]);
  const content = useRef<HTMLDivElement>(null);
  const scrollPositions = useRef<Record<string, number>>({});
  useLayoutEffect(() => {
    scrollPositions.current = {};
  }, [modelKey]);
  const previousTab = useRef(tab);
  useLayoutEffect(() => {
    const from = previousTab.current;
    previousTab.current = tab;
    if (hidden || privacyOpen || !content.current) return;
    content.current.scrollTop = scrollPositions.current[tab] || 0;
    if (from === tab || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const order = beingTabs().map(([value]) => value);
    const offset = order.indexOf(tab) > order.indexOf(from) ? 32 : -32;
    const slide = content.current.querySelector(':scope > section:not([hidden])')?.animate(
      [
        { transform: `translateX(${offset}px)`, opacity: 0.3 },
        { transform: 'none', opacity: 1 },
      ],
      { duration: 240, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    );
    return () => slide?.cancel();
  }, [tab, hidden, privacyOpen, modelKey]);
  const libraryActive = !hidden && !privacyOpen && tab === 'library';
  const model = useModel(app.beingModel);
  const connected = app.hasToken;
  useEffect(() => {
    if (hidden || !connected) return;
    app.refreshBeingModel();
    window.addEventListener('focus', app.refreshBeingModel);
    return () => window.removeEventListener('focus', app.refreshBeingModel);
  }, [app, hidden, connected, model]);

  const closeInfo = () => {
    app.toggleBeingInfo();
    document.getElementById('toggle-being-info')?.focus();
  };
  return (
    <WorkspaceDrawer
      ref={panel}
      open={!hidden}
      style={{ width, flexBasis: width }}
      id="being-info"
      className="being-info"
      aria-label={privacyOpen ? heading : t('beingInfo')}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented && !privacyOpen) {
          event.stopPropagation();
          closeInfo();
        }
      }}
    >
      <PanelResizeHandle
        panel={panel}
        label={t('resizeBeingInfo')}
        width={width}
        onResize={setWidth}
        initial={320}
        max={900}
        reserve={396}
        disabled={hidden}
      />
      <div className="being-info-body">
        <button
          className="icon-button being-info-close"
          aria-label={detail === 'privacy' ? t('closePrivacyNotice') : t('closeBeingInfo')}
          onClick={() => {
            if (privacyOpen) {
              closePrivacy();
              return;
            }
            closeInfo();
          }}
        >
          <Icon name="chat-close" width={17} height={17} />
        </button>
        <div className="being-overview" hidden={privacyOpen}>
          <div className="being-home-title">Being Home</div>
          <BeingOrb
            key={JSON.stringify([endpoint, beingId, currentScene])}
            name={name}
            initial={initial}
            palette={palette}
            connection={status}
            online={app.beingConnected && app.connection === 'online'}
            visible={!hidden && !privacyOpen}
            activity={hidden || privacyOpen ? undefined : activity}
            pending={
              !!approval && approval.endpoint === endpoint && approval.sceneId === currentScene
            }
          />
          <SegmentedTabs
            className="being-tabs"
            label={t('beingInfoSections')}
            value={tab}
            onChange={setTab}
            options={beingTabs().map(([value, label]) => ({
              value,
              label,
              id: `being-${value}-tab`,
              controls: `being-${value}-panel`,
            }))}
          />
          <div
            ref={content}
            className="being-info-content"
            onScroll={(event) => {
              if (!hidden && !privacyOpen)
                scrollPositions.current[tab] = event.currentTarget.scrollTop;
            }}
          >
            <section
              id="being-profile-panel"
              role="tabpanel"
              tabIndex={0}
              aria-labelledby="being-profile-tab"
              hidden={tab !== 'profile'}
            >
              <h3>{t('currentStatus')}</h3>
              <dl className="being-details">
                <div>
                  <dt>
                    <Icon name="lucide-message-circle" />
                    {t('currentChat')}
                  </dt>
                  <dd>{app.chatSceneTitle(app.snapshot?.chatScene?.scene_id) ?? '—'}</dd>
                </div>
                <div>
                  <dt>
                    <Icon name="lucide-sun" />
                    {t('autonomousWake')}
                  </dt>
                  <dd>
                    <button
                      className="being-wake-switch"
                      type="button"
                      role="switch"
                      aria-label={t('autonomousWake')}
                      aria-checked={app.sbsKnown && app.sbsEnabled}
                      disabled={!app.hasToken || !app.sbsKnown || app.chatLoading}
                      onClick={() => app.toggleSbs()}
                    >
                      <span>
                        {app.sbsKnown ? (app.sbsEnabled ? t('on') : t('off')) : t('pendingSync')}
                      </span>
                      <span className="being-wake-track" aria-hidden="true" />
                    </button>
                  </dd>
                </div>
              </dl>
              <h3>{t('configure')}</h3>
              <div className="being-config-actions" {...menuGlide}>
                <span className="glide-select__pill" aria-hidden="true" />
                <button className="being-action-row" onClick={() => app.openAppSettings()}>
                  <Icon name="lucide-layout-grid" />
                  <span className="being-action-copy">{t('appSettings')}</span>
                  <Icon className="being-action-chevron" name="chat-chevron-right" />
                </button>
                <button
                  className="being-action-row being-model-entry"
                  disabled={!app.beingConnected}
                  onClick={() => app.openModelSettings()}
                >
                  <Icon name="lucide-layers" />
                  <span className="being-action-copy">{commonText('modelSettings')}</span>
                  <small title={model.current?.model}>
                    {connected
                      ? model.label ||
                        (model.current === undefined ? t('loadingModels') : t('viewAndConfigure'))
                      : app.beingConnected
                        ? t('modelSettingsUnavailable')
                        : t('connectToConfigureModels')}
                  </small>
                  <Icon className="being-action-chevron" name="chat-chevron-right" />
                </button>
                {app.api.home?.connectorResources && (
                  <button
                    ref={cloudEntry}
                    className="being-action-row"
                    onClick={() => setDetail('cloud')}
                  >
                    <Icon name="lucide-folder" />
                    <span className="being-action-copy">{privacyText('manage')}</span>
                    <Icon className="being-action-chevron" name="chat-chevron-right" />
                  </button>
                )}
                <button
                  ref={privacyEntry}
                  className="being-action-row"
                  onClick={() => setDetail('privacy')}
                >
                  <Icon name="lucide-shield-check" />
                  <span className="being-action-copy">{t('privacy')}</span>
                  <Icon className="being-action-chevron" name="chat-chevron-right" />
                </button>
              </div>
            </section>
            <section
              id="being-library-panel"
              role="tabpanel"
              tabIndex={0}
              aria-labelledby="being-library-tab"
              hidden={tab !== 'library'}
            >
              <RetainedBeingTab key={modelKey} active={libraryActive}>
                <BeingLibrary
                  api={app.api.home}
                  active={libraryActive}
                  onConnect={() => setTab('computer')}
                />
              </RetainedBeingTab>
            </section>
            <section
              id="being-computer-panel"
              role="tabpanel"
              tabIndex={0}
              aria-labelledby="being-computer-tab"
              hidden={tab !== 'computer'}
            >
              <BeingComputer
                name={name}
                api={app.api.home}
                active={!hidden && !privacyOpen && tab === 'computer'}
                context={app.snapshot?.settings.endpoint || ''}
                browserHost={browserHost}
                available={browserAvailable}
              />
            </section>
          </div>
        </div>
        {privacyOpen && (
          <section
            className="being-privacy-panel"
            aria-labelledby="being-privacy-title"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.stopPropagation();
                closePrivacy();
              }
            }}
          >
            <header>
              <button
                ref={privacyBack}
                className="topbar-icon-button"
                aria-label={t('backToProfile')}
                onClick={closePrivacy}
              >
                ‹
              </button>
              <h2 id="being-privacy-title">{heading}</h2>
            </header>
            <div className="being-privacy-content">
              {detail === 'cloud' ? (
                !hidden && app.api.home && <CloudData key={modelKey} api={app.api.home} />
              ) : (
                <PrivacyContent />
              )}
            </div>
          </section>
        )}
      </div>
    </WorkspaceDrawer>
  );
}
