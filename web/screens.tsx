import { Icon as Glyph } from '../desktop/renderer/shared/icons/icon';
import { saveLanguage } from './language';
import { localized } from '../desktop/shared/i18n';
import { useLocale } from '../desktop/renderer/shared/hooks/use-locale';
import { t } from './locales';
import { t as commonText } from '../desktop/renderer/shared/locales/common';
import { SegmentedTabs } from '../desktop/renderer/shared/components/segmented-tabs';
import { Icon, type IconName } from '../desktop/renderer/shared/icons/web';
import { InstallApp } from './install-app';
import type { InstallController } from './install';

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
        ? 'settings'
        : 'chat';
export function TabNavigation({
  active,
  navigate,
  mobile = false,
}: {
  active: string;
  navigate(view: string): void;
  mobile?: boolean;
}) {
  return (
    <nav
      className={mobile ? 'ios-tabbar' : 'ios-navigation'}
      aria-label={mobile ? t('bottomNavigation') : t('mainNavigation')}
    >
      {tabs().map((tab) => (
        <button
          key={tab.view}
          title={tab.label}
          aria-label={tab.label}
          className={active === tab.view ? 'active' : ''}
          aria-current={active === tab.view ? 'page' : undefined}
          onClick={() => navigate(tab.view)}
        >
          <Icon name={tab.icon} size={24} />
          <span>{tab.label}</span>
        </button>
      ))}
    </nav>
  );
}
export function ChatWelcome({ connect, logo }: { connect(): void; logo: string }) {
  return (
    <div id="welcome" className="welcome-login">
      <div className="welcome-intro">
        <img className="welcome-logo" src={logo} alt="" width={88} height={88} />
        <h1>{t('welcomeTitle')}</h1>
        <p>{t('welcomeHint')}</p>
      </div>
      <button className="welcome-connect welcome-login-button" onClick={connect}>
        <span>{t('myBeing')}</span>
        <span className="welcome-connect-arrow" aria-hidden="true">
          <Glyph
            name="arrow-up-right-16"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
          />
        </span>
      </button>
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
        {social().map((item) => (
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
export function SettingsPage({
  installation,
  name,
  townName,
  connected,
  theme,
  setTheme,
  readingSize,
  setReadingSize,
  connect,
  openHome,
  pair,
  logo,
}: {
  installation: InstallController;
  name?: string;
  townName?: string;
  connected: boolean;
  theme: 'light' | 'dark';
  setTheme(value: 'light' | 'dark'): void;
  readingSize: number;
  setReadingSize(value: number): void;
  connect(): void;
  openHome(): void;
  pair(): void;
  logo: string;
}) {
  const { locales, preference } = useLocale();
  return (
    <div className="ios-content ios-settings-page">
      <div className="ios-profile">
        <div className="ios-profile-avatar">
          <img src={logo} alt="" />
        </div>
        <div>
          <h2>{name || t('yourBeing')}</h2>
          <p>{connected ? t('connectedHint') : t('connectToGetStarted')}</p>
        </div>
      </div>
      <div className="ios-section-heading">
        <h2>{t('connection')}</h2>
      </div>
      <div className="ios-group">
        <button className="ios-list-row" onClick={connect}>
          <span className="ios-icon-tile blue">
            <Icon name="chat" />
          </span>
          <span className="ios-row-copy">
            <strong>{t('beingChat')}</strong>
            <small>{name || t('connectYourLoom')}</small>
          </span>
          <span className="ios-row-value">
            {connected ? commonText('connected') : commonText('disconnected')}
          </span>
          <Icon name="chevron" size={16} />
        </button>
        <button className="ios-list-row" onClick={openHome}>
          <span className="ios-icon-tile blue">
            <Icon name="grid" />
          </span>
          <span className="ios-row-copy">
            <strong>Being Home</strong>
            <small>
              {t('homeApps')} · {t('cloudComputer')}
            </small>
          </span>
          <Icon name="chevron" size={16} />
        </button>
        <button className="ios-list-row" onClick={pair}>
          <span className="ios-icon-tile green">
            <Icon name="town" />
          </span>
          <span className="ios-row-copy">
            <strong>{t('townIdentity')}</strong>
            <small>{townName || t('connectToTown')}</small>
          </span>
          <Icon name="chevron" size={16} />
        </button>
      </div>
      <div className="ios-section-heading">
        <h2>{t('appearanceReading')}</h2>
      </div>
      <div className="ios-group">
        <div className="ios-preference-row">
          <span className="ios-icon-tile green">
            <Icon name="settings" />
          </span>
          <label htmlFor="web-language">{t('displayLanguage')}</label>
          <select
            id="web-language"
            value={preference ?? 'system'}
            onChange={(event) => {
              try {
                saveLanguage(event.target.value);
              } catch {
                window.alert(t('languageSaveFailed'));
              }
            }}
          >
            <option value="system">{t('followSystem')}</option>
            {preference && !locales.some(({ id }) => id === preference) && (
              <option value={preference} disabled>
                {t('languageUnavailable', { id: preference })}
              </option>
            )}
            {locales.map(({ id, tag, label }) => (
              <option key={id} lang={tag ?? id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="ios-preference-row">
          <span className="ios-icon-tile purple">
            <Icon name="sun" />
          </span>
          <strong>{t('appearance')}</strong>
          <SegmentedTabs
            choice
            label={t('theme')}
            value={theme}
            onChange={setTheme}
            options={[
              {
                value: 'light',
                label: (
                  <>
                    <Icon name="sun" size={16} />
                    {t('light')}
                  </>
                ),
              },
              {
                value: 'dark',
                label: (
                  <>
                    <Icon name="moon" size={16} />
                    {t('dark')}
                  </>
                ),
              },
            ]}
          />
        </div>
        <div className="ios-preference-row">
          <span className="ios-icon-tile orange">
            <Icon name="type" />
          </span>
          <label htmlFor="ios-reading-size">{t('readingSize')}</label>
          <select
            id="ios-reading-size"
            value={readingSize}
            onChange={(event) => setReadingSize(Number(event.target.value))}
          >
            {[
              [14, t('small')],
              [16, t('default')],
              [18, t('large')],
              [20, t('extraLarge')],
            ].map(([value, label]) => (
              <option value={value} key={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="ios-reading-preview" style={{ fontSize: readingSize }}>
          {t('slowDownAndGiveEachThought')}
        </div>
      </div>
      <InstallApp controller={installation} />
      <div className="ios-about">
        <img src={logo} alt="" />
        <strong>Beings Town</strong>
        <span>{t('keepYourConversationsAndIdeasWithin')}</span>
        <small>{t('webAppForDesktopAndMobile')}</small>
      </div>
    </div>
  );
}
