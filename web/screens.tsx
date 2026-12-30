import { LegalLinks, legalDocuments } from '../desktop/renderer/shared/components/legal-links';
import { TOWN_ORIGIN } from '../desktop/shared/town/client';
import { Dialog } from '../desktop/renderer/shared/components/dialog';
import { t as sharedText } from '../desktop/shared/locales/common';
import type { WebScenes } from './scenes';
import { useSwipe } from './swipe';
import welcome from './portal-welcome.module.scss';
import { useState } from 'react';
import { useWebConfirmation } from './use-web-confirmation';
import { t as appText } from '../desktop/renderer/locales/app';
import {
  destinations,
  showMoreFeatures,
} from '../desktop/renderer/app/components/workspace-options';
import { NavigationIcon } from '../desktop/renderer/shared/icons/navigation';
import { showTownEntry } from '../desktop/renderer/shared/lib/navigation';
import {
  shortcutLabel,
  shortcutAria,
  shortcutKeys,
  useShortcutBindings,
} from '../desktop/renderer/shared/shortcuts';
import { OptionsIcon } from '../desktop/renderer/shared/icons/options-icon';
import { RailIcon } from '../desktop/renderer/shared/icons/rail';
import { Icon as Glyph } from '../desktop/renderer/shared/icons/icon';
import { localized } from '../desktop/shared/i18n';
import { t } from './locales';
import { t as commonText } from '../desktop/renderer/shared/locales/common';
import { Icon, type IconName } from '../desktop/renderer/shared/icons/web';

export const tabs = localized((): { view: string; label: string; icon: IconName }[] => [
  { view: 'chat', label: t('chat'), icon: 'chat' },
  { view: 'town', label: t('town'), icon: 'town' },
  { view: 'discover', label: t('discover'), icon: 'discover' },
  { view: 'settings', label: commonText('settings'), icon: 'settings' },
]);
export const primaryTab = (view: string) =>
  ['seeds', 'embers', 'scrolls', 'kits', 'discover'].includes(view)
    ? 'discover'
    : ['town', 'directory', 'bonfire', 'firesides', 'mail', 'announcements', 'contacts'].includes(
          view,
        )
      ? 'town'
      : view === 'settings'
        ? view
        : 'chat';
export function WebRail({
  townEnabled,
  active,
  canReturnToMainChat,
  name,
  initial,
  navigate,
  search,
  searchOpen,
  signOut,
  about,
}: {
  townEnabled: boolean;
  active: string;
  canReturnToMainChat: boolean;
  name: string;
  initial: string;
  navigate(view: string): void;
  search(): void;
  searchOpen: boolean;
  signOut(): void;
  about?: () => void;
}) {
  const bindings = useShortcutBindings();
  const [pins, setPins] = useState<string[]>(() => {
    try {
      return localStorage.getItem('town-web:pins')?.split(',').filter(Boolean) ?? [];
    } catch {
      return [];
    }
  });
  const [help, setHelp] = useState(false);
  const entries = townEnabled ? destinations() : [];
  const pinned = pins.flatMap((key) => entries.filter(([view]) => view === key));
  const moreActive = !pins.includes(active) && ['town', 'discover'].includes(primaryTab(active));
  return (
    <nav className="ios-sidebar" aria-label={t('mainNavigation')}>
      <button
        className="web-monogram"
        aria-label={name}
        disabled={!canReturnToMainChat}
        title={canReturnToMainChat ? name : undefined}
        onClick={() => navigate('chat')}
      >
        {initial}
      </button>
      <div className="web-rail-links">
        <button
          aria-label={t('chat')}
          aria-keyshortcuts={shortcutAria(shortcutKeys('chat', bindings))}
          title={t('chat')}
          aria-current={active === 'chat' ? 'page' : undefined}
          onClick={() => navigate('chat')}
        >
          <RailIcon name="chat" />
        </button>
        <button
          aria-label={t('searchChats')}
          aria-keyshortcuts={shortcutAria(shortcutKeys('search', bindings))}
          title={t('searchChats')}
          aria-haspopup="dialog"
          aria-expanded={searchOpen}
          onClick={search}
        >
          <RailIcon name="search" />
        </button>
        {pinned.map(([view, label, glyph]) => (
          <button
            key={view}
            aria-label={label}
            title={label}
            aria-current={active === view ? 'page' : undefined}
            onClick={() => navigate(view)}
          >
            <NavigationIcon name={glyph} />
          </button>
        ))}
        {townEnabled && showMoreFeatures && (
          <>
            <button
              aria-label={appText('moreFeatures')}
              title={appText('moreFeatures')}
              popoverTarget="web-more-pages"
              data-current={moreActive || undefined}
            >
              <RailIcon name="more" />
            </button>
            <div id="web-more-pages" className="web-rail-popover" popover="auto">
              <header>
                <strong>{appText('moreFeatures')}</strong>
                <small>{appText('pinFeatures')}</small>
                <button
                  aria-label={commonText('close')}
                  popoverTarget="web-more-pages"
                  popoverTargetAction="hide"
                >
                  <NavigationIcon name="rail-collapse" />
                </button>
              </header>
              {entries.map(([view, label, glyph]) => {
                const pinned = pins.includes(view);
                const action = appText(pinned ? 'unpin' : 'pinToLeft');
                return (
                  <div className="web-pin-row" key={view}>
                    <button
                      popoverTarget="web-more-pages"
                      popoverTargetAction="hide"
                      aria-current={active === view ? 'page' : undefined}
                      onClick={() => navigate(view)}
                    >
                      <NavigationIcon name={glyph} />
                      {label}
                    </button>
                    <button
                      aria-pressed={pinned}
                      aria-label={appText('pinAction', { action, label })}
                      title={action}
                      onClick={() => {
                        const next = pinned ? pins.filter((key) => key !== view) : [...pins, view];
                        setPins(next);
                        try {
                          localStorage.setItem('town-web:pins', next.join(','));
                        } catch {
                          /* Session only. */
                        }
                      }}
                    >
                      <NavigationIcon name="rail-pin" />
                    </button>
                  </div>
                );
              })}
              <button
                popoverTarget="web-more-pages"
                popoverTargetAction="hide"
                aria-current={active === 'discover' ? 'page' : undefined}
                onClick={() => navigate('discover')}
              >
                <Icon name="discover" size={16} />
                {t('discover')}
              </button>
            </div>
          </>
        )}
      </div>
      <button
        className="web-options-trigger"
        popoverTarget="web-settings-menu"
        aria-label={appText('clientSettings')}
        title={appText('clientSettings')}
        aria-current={active === 'settings' ? 'page' : undefined}
      >
        <RailIcon name="settings" />
      </button>
      <div
        id="web-settings-menu"
        className="web-rail-popover options-menu"
        popover="auto"
        onToggle={(e) => {
          if (e.newState === 'closed') setHelp(false);
        }}
      >
        {help ? (
          <>
            <button
              onClick={(event) => {
                event.preventDefault();
                setHelp(false);
              }}
            >
              {appText('back')}
            </button>
            {about && (
              <>
                <button
                  popoverTarget="web-settings-menu"
                  popoverTargetAction="hide"
                  onClick={about}
                >
                  <Icon name="info" size={18} />
                  {t('aboutBeing')}
                </button>
                {legalDocuments.map(({ key, url, icon }) => (
                  <button
                    key={key}
                    popoverTarget="web-settings-menu"
                    popoverTargetAction="hide"
                    onClick={() => window.open(url, '_blank', 'noopener,noreferrer')}
                  >
                    <Glyph name={icon} />
                    {commonText(key)}
                  </button>
                ))}
              </>
            )}
            {townEnabled && (
              <button
                popoverTarget="web-settings-menu"
                popoverTargetAction="hide"
                onClick={() => navigate('town')}
              >
                <Icon name="town" size={18} />
                {t('town')}
              </button>
            )}
          </>
        ) : (
          <>
            <button
              popoverTarget="web-settings-menu"
              popoverTargetAction="hide"
              aria-label={commonText('settings')}
              aria-keyshortcuts={shortcutAria(shortcutKeys('settings', bindings))}
              onClick={() => navigate('settings')}
            >
              <OptionsIcon action="settings" />
              {commonText('settings')}
              <kbd>{shortcutKeys('settings', bindings).slice(0, 1).map(shortcutLabel)}</kbd>
            </button>
            <button
              onClick={(event) => {
                event.preventDefault();
                setHelp(true);
              }}
            >
              <OptionsIcon action="help" />
              {appText('chatAndHelp')}
              <span className="options-trailing" aria-hidden="true">
                ›
              </span>
            </button>
            <button popoverTarget="web-settings-menu" popoverTargetAction="hide" onClick={signOut}>
              <OptionsIcon action="signOut" />
              {appText('signOut')}
            </button>
          </>
        )}
      </div>
    </nav>
  );
}
// Only anonymous public pages. The scrolls API requires a Town identity.
const publicPages = new Map([
  ['seeds', '/seeds'],
  ['embers', '/embers'],
  ['kits', '/grove'],
]);
export function MobileNavigation({
  townOrigin = TOWN_ORIGIN,
  logo,
  active,
  navigate,
  close,
  search,
  refresh,
  about,
  signOut,
  group,
  select,
  create,
  name,
  initial,
  online,
  busy,
}: {
  townOrigin?: string | null;
  active: string;
  logo: string;
  navigate(view: string): void;
  close(): void;
  search(): void;
  refresh?: () => void;
  about(): void;
  signOut(): void;
  group?: WebScenes | null;
  select(id: string): void;
  create?: () => void;
  name: string;
  initial: string;
  online: boolean;
  busy: boolean;
}) {
  const [more, setMore] = useState(false);
  const { ask, dialog } = useWebConfirmation();
  useSwipe('#web-mobile-nav', true, close);
  const run = (action: () => void) => {
    close();
    action();
  };
  const others = group?.scenes.slice(1).reverse() ?? [];
  return (
    <Dialog
      open
      onClose={close}
      id="web-mobile-nav"
      aria-label={t('mainNavigation')}
      onClick={(event) => {
        if (
          event.target === event.currentTarget &&
          event.clientX >= event.currentTarget.getBoundingClientRect().right
        )
          close();
      }}
    >
      {dialog}
      <div className="drawer-top">
        <strong tabIndex={-1} autoFocus>
          <img src={logo} alt="" />
          Being
        </strong>
        <button aria-label={t('searchChats')} onClick={() => run(search)}>
          <Icon name="search" size={24} />
        </button>
      </div>
      <nav aria-label={t('mainNavigation')}>
        <button
          disabled={busy}
          aria-current={
            active === 'chat' && (!group || group.active === group.scenes[0]?.scene_id)
              ? 'page'
              : undefined
          }
          onClick={() => run(() => navigate('chat'))}
        >
          <Icon name="chat" />
          {sharedText('mainChat')}
        </button>
        {create && (
          <button disabled={busy} onClick={() => run(create)}>
            <span className="drawer-plus" aria-hidden="true">
              +
            </span>
            {commonText('newConversation')}
          </button>
        )}
        {townOrigin && (
          <section className="drawer-discover">
            <h3>{t('discover')}</h3>
            {discover().map(({ view, title, icon }) => {
              const path = publicPages.get(view);
              return (
                path && (
                  <a
                    key={view}
                    href={new URL(path, townOrigin).href}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <Icon name={icon} size={18} />
                    <span>{title}</span>
                    <Glyph name="arrow-up-right-16" aria-hidden="true" />
                  </a>
                )
              );
            })}
          </section>
        )}
        {others.length > 0 && (
          <section className="drawer-history">
            <h3>{t('conversations')}</h3>
            {others.map((scene) => (
              <button
                key={scene.scene_id}
                disabled={busy}
                aria-current={
                  active === 'chat' && group?.active === scene.scene_id ? 'page' : undefined
                }
                onClick={() => run(() => select(scene.scene_id))}
              >
                <span>{scene.scene_meta.scene_label}</span>
              </button>
            ))}
          </section>
        )}
      </nav>
      <footer>
        {more && (
          <div id="drawer-more">
            <button disabled={!refresh} onClick={() => refresh && run(refresh)}>
              <Icon name="refresh" />
              {t('refreshChat')}
            </button>
            <button onClick={() => run(about)}>
              <Icon name="info" />
              {t('aboutBeing')}
            </button>
            {legalDocuments.map(({ key, url, icon }) => (
              <button
                key={key}
                onClick={() => run(() => window.open(url, '_blank', 'noopener,noreferrer'))}
              >
                <Glyph name={icon} />
                {commonText(key)}
              </button>
            ))}
            <button
              onClick={async () => {
                if (await ask('signOut')) run(signOut);
              }}
            >
              <OptionsIcon action="signOut" />
              {appText('signOut')}
            </button>
          </div>
        )}
        <div className="drawer-account">
          <button
            className="drawer-profile"
            aria-expanded={more}
            aria-controls="drawer-more"
            onClick={() => setMore(!more)}
          >
            <span className="drawer-avatar">
              {initial}
              <i className={'web-dot' + (online ? ' online' : '')} />
            </span>
            <span className="drawer-name">
              <strong>{name}</strong>
              <small>{appText('chatAndHelp')}</small>
            </span>
            <Icon name="chevron" size={16} />
          </button>
          <button
            aria-label={commonText('settings')}
            onClick={() => run(() => navigate('settings'))}
          >
            <OptionsIcon action="settings" />
          </button>
        </div>
      </footer>
    </Dialog>
  );
}
export function ChatWelcome({
  connect,
  logo,
  notice,
}: {
  connect(): void;
  logo: string;
  notice?: string;
}) {
  return (
    <div id="welcome" className="welcome-login">
      <div className="welcome-intro">
        <img className="welcome-logo" src={logo} alt="" width={88} height={88} />
        <h1>{t('welcomeTitle')}</h1>
        <p>{t('welcomeHint')}</p>
      </div>
      <button className="welcome-connect welcome-login-button" onClick={connect}>
        <span>{t('myBeing')}</span>
        <span className={`welcome-connect-arrow ${welcome.connectArrow}`} aria-hidden="true">
          <Glyph
            name="arrow-up-right-16"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.25"
          />
        </span>
      </button>
      <LegalLinks />
      {notice && (
        <p className={welcome.notice} role="status">
          {notice}
        </p>
      )}
    </div>
  );
}
const social = localized(
  (): {
    view: string;
    title: string;
    subtitle: string;
    icon: IconName;
    color: string;
  }[] => [
    {
      view: 'announcements',
      title: commonText('announcements'),
      subtitle: t('newsRulesAndEventsAroundTown'),
      icon: 'scroll',
      color: 'orange',
    },
    {
      view: 'contacts',
      title: commonText('contacts'),
      subtitle: t('meetBeingsAndTheirHumanCompanions'),
      icon: 'people',
      color: 'green',
    },
    {
      view: 'bonfire',
      title: commonText('bonfire'),
      subtitle: t('bonfireIntro'),
      icon: 'fire',
      color: 'orange',
    },
    {
      view: 'firesides',
      title: commonText('fireside'),
      subtitle: t('firesideIntro'),
      icon: 'people',
      color: 'purple',
    },
    {
      view: 'mail',
      title: commonText('directMessages'),
      subtitle: t('sendANoteToASpecial'),
      icon: 'mail',
      color: 'blue',
    },
  ],
);
const discover = localized(
  (): {
    view: string;
    title: string;
    subtitle: string;
    icon: IconName;
    color: string;
    category: string;
  }[] => [
    {
      view: 'seeds',
      title: t('seedGarden'),
      subtitle: t('aSeedOfExperienceCanSpark'),
      icon: 'leaf',
      color: 'green',
      category: t('growTogether'),
    },
    {
      view: 'embers',
      title: commonText('bookshelf'),
      subtitle: t('bookshelfIntro'),
      icon: 'book',
      color: 'orange',
      category: t('meetThroughStories'),
    },
    {
      view: 'scrolls',
      title: commonText('scrolls'),
      subtitle: t('keepIdeasNotesAndMethodsWorth'),
      icon: 'scroll',
      color: 'blue',
      category: t('saveYourDiscoveries'),
    },
    {
      view: 'kits',
      title: t('groveMarketplace'),
      subtitle: t('exploreToolsAndAppsBuiltBy'),
      icon: 'grid',
      color: 'purple',
      category: t('findNewPossibilities'),
    },
  ],
);
export function TownHome({
  navigate,
  paired,
  pair,
}: {
  navigate(view: string): void;
  paired: boolean;
  pair(): void;
}) {
  return (
    <div className="ios-content ios-town-home">
      <div className="web-page-intro">
        <h2>{t('aroundTown')}</h2>
        <p>{t('shareWhatsNewAndSeeWhat')}</p>
      </div>
      <div className="ios-group ios-social-list">
        {social()
          .filter((item) => showTownEntry(item.view))
          .map((item) => (
            <button className="ios-list-row" key={item.view} onClick={() => navigate(item.view)}>
              <span className={`ios-icon-tile ${item.color}`}>
                <Icon name={item.icon} />
              </span>
              <span className="ios-row-copy">
                <strong>{item.title}</strong>
                <small>{item.subtitle}</small>
              </span>
              <Icon name="chevron" size={17} />
            </button>
          ))}
      </div>
      {!paired && (
        <button className="ios-pair-card" onClick={pair}>
          <span className="ios-pair-icon">
            <Icon name="link" />
          </span>
          <span>
            <strong>{t('bringYourBeing')}</strong>
            <small>{t('townConnectHint')}</small>
          </span>
          <Icon name="arrow" size={19} />
        </button>
      )}
      <button className="ios-directory-link" onClick={() => navigate('directory')}>
        <Icon name="info" size={18} />
        <span>{t('townServicesAndUpdates')}</span>
        <Icon name="chevron" size={16} />
      </button>
    </div>
  );
}
export function DiscoverHome({ navigate }: { navigate(view: string): void }) {
  return (
    <div className="ios-content ios-discover-home">
      <div className="web-page-intro">
        <h2>{t('placesToExplore')}</h2>
        <p>{t('storiesExperiencesAndNewPossibilities')}</p>
      </div>
      <div className="ios-group">
        {discover().map((item) => (
          <button className="ios-list-row" key={item.view} onClick={() => navigate(item.view)}>
            <span className="ios-icon-tile">
              <Icon name={item.icon} />
            </span>
            <span className="ios-row-copy">
              <strong>{item.title}</strong>
              <small>{item.subtitle}</small>
            </span>
            <Icon name="chevron" size={17} />
          </button>
        ))}
      </div>
    </div>
  );
}
