import { useSwipe } from './swipe';
import { lazy, Suspense, useState, useRef, useEffect } from 'react';
import {
  baseSettingsTabs,
  pluginSettingsTab,
} from '../desktop/renderer/app/components/settings-tabs';
import { AppearanceSettings } from '../desktop/renderer/app/components/appearance-settings';
import { ShortcutSettings } from '../desktop/renderer/app/components/shortcut-settings';
import { ConfirmationDialog } from '../desktop/renderer/shared/components/confirmation-dialog';
import { Dialog } from '../desktop/renderer/shared/components/dialog';
import {
  SettingsItem,
  type SettingsDetail,
} from '../desktop/renderer/shared/components/settings-surface';
import { EmptyResults } from '../desktop/renderer/shared/components/empty-results';
import { Icon } from '../desktop/renderer/shared/icons/icon';
import { navigateTabs } from '../desktop/renderer/shared/lib/tab-navigation';
import { useLocale } from '../desktop/renderer/shared/hooks/use-locale';
import { t } from '../desktop/renderer/locales/app';
import { t as common } from '../desktop/renderer/shared/locales/common';
import { t as web } from './locales';
import { saveLanguage } from './language';
import { GroveDirectory } from './grove-directory';
import { HomePanel } from './home-panel';
import type { WebConnection } from './connection';
import { InstallApp } from './install-app';
import type { InstallController } from './install';
import type { useWebAppearance } from './appearance';

import { TownAuth } from '../desktop/renderer/town/components/auth';
import type { TownModel } from '../desktop/renderer/town/models/town';

const WebModelSettings = lazy(() => import('./model-settings'));

export function WebSettings({
  beingName,
  compact,
  close,
  installation,
  connection,
  town,
  pairPrompt,
  selected: requestedTab,
  select,
  appearance,
  wake,
  wakeDisabled,
  toggleWake,
}: {
  compact: boolean;
  close(): void;
  installation: InstallController;
  connection: WebConnection;
  town?: TownModel;
  pairPrompt?: string;
  selected: string;
  select(id: string): void;
  appearance: ReturnType<typeof useWebAppearance>;
  beingName: string;
  wake?: boolean;
  wakeDisabled: boolean;
  toggleWake(): void;
}) {
  const { locales, preference } = useLocale();
  const [detail, setDetail] = useState<SettingsDetail | null>(null);
  const [languageError, setLanguageError] = useState(false);
  const [saving, setSaving] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const tabs = [...baseSettingsTabs(), pluginSettingsTab()].filter(
    (item) =>
      (town || (item.id !== 'town' && item.id !== 'plugins')) &&
      item.id !== 'permissions' &&
      item.id !== 'portal' &&
      item.id !== 'work-agents',
  );
  const selected = tabs.some((tab) => tab.id === requestedTab) ? requestedTab : 'general';
  const busy = saving || (selected === 'town' && town?.pairing.busy && !town.pairing.autoPairId);
  useEffect(() => {
    if (!town || selected !== 'town') return;
    void town.pairing.show(true);
    return () => {
      void town.pairing.close();
    };
  }, [selected, town]);
  const [query, setQuery] = useState('');
  useEffect(() => {
    const tab = document.getElementById('settings-tab-' + selected);
    if (!tab || query) return;
    const reveal = () =>
      tab.scrollIntoView({ block: 'nearest', inline: compact ? 'center' : 'nearest' });
    reveal();
    const bar = tab.closest('[role="tablist"]');
    if (!compact || !bar) return;
    const observer = new ResizeObserver(reveal);
    observer.observe(bar);
    observer.observe(tab);
    return () => observer.disconnect();
  }, [compact, selected, query]);
  const shortLabels: Record<string, string> = {
    appearance: t('appearance'),
    shortcuts: t('shortcutsShort'),
  };
  const term = query.trim().toLocaleLowerCase();
  const matches = tabs.flatMap((item) => {
    if (item.label.toLocaleLowerCase().includes(term)) return [item];
    if (
      item.id === 'appearance' &&
      [t('showReasoning'), t('showReasoningAndToolCallsReturned')].some((text) =>
        text.toLocaleLowerCase().includes(term),
      )
    )
      return [{ ...item, label: t('showReasoning') }];
    return [];
  });
  const [searching, setSearching] = useState(false);
  const [direction, setDirection] = useState('');
  const choose = (id: string, side = '') => {
    if (busy) return;
    setDirection(side);
    setSearching(false);
    select(id);
    if (query) {
      setQuery('');
      heading.current?.focus();
    }
  };
  useSwipe(
    '#client-settings-dialog .settings-page',
    compact && !busy && !detail && !searching && !query,
    (side) => {
      const index = tabs.findIndex((tab) => tab.id === selected);
      const next = tabs[index + (side === 'left' ? 1 : -1)];
      if (next) choose(next.id, side);
    },
  );
  return (
    <Dialog
      open
      busy={busy}
      onClose={close}
      id="client-settings-dialog"
      aria-label={common('settings')}
    >
      {languageError && (
        <ConfirmationDialog
          prompt={{
            title: t('displayLanguage'),
            message: web('languageSaveFailed'),
            buttons: [common('close')],
          }}
          onAnswer={() => setLanguageError(false)}
        />
      )}
      <div className="client-settings-content">
        <div className="dialog-heading">
          {compact && !searching && !query ? (
            <div className="mobile-settings-title">
              <strong>{common('settings')}</strong>
              <button aria-label={t('searchSettings')} onClick={() => setSearching(true)}>
                <Icon name="search-20" fill="none" stroke="currentColor" strokeWidth={1.6} />
              </button>
            </div>
          ) : (
            <label className="settings-nav-search">
              <Icon name="search-20" fill="none" stroke="currentColor" strokeWidth={1.6} />
              <input
                autoFocus={compact && searching}
                type="search"
                aria-label={t('searchSettings')}
                placeholder={t('searchSettings')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === 'Escape' && query) {
                    e.preventDefault();
                    e.stopPropagation();
                    setQuery('');
                    return;
                  }
                  if (matches.length && ['ArrowDown', 'Enter'].includes(e.key)) {
                    e.preventDefault();
                    if (e.key === 'Enter' && query.trim()) choose(matches[0].id);
                    else document.getElementById('settings-tab-' + matches[0].id)?.focus();
                  }
                }}
              />
            </label>
          )}
          <button
            className="close"
            disabled={busy}
            ref={(button) => {
              if (button) button.autofocus = compact || matchMedia('(pointer: coarse)').matches;
            }}
            id="close-client-settings"
            aria-label={compact && searching ? web('closeSearch') : t('closeSettings')}
            onClick={
              compact && searching
                ? () => {
                    setQuery('');
                    setSearching(false);
                  }
                : close
            }
          />
        </div>
        <div
          className="settings-tabs"
          role={matches.length ? 'tablist' : undefined}
          aria-label={t('settingsCategories')}
          aria-orientation={compact ? 'horizontal' : 'vertical'}
          onKeyDown={navigateTabs}
        >
          {matches.map(({ id, group, label, icon }, index) => (
            <div key={id} className="settings-tab-wrap">
              {index > 0 && group !== matches[index - 1].group && (
                <span className="settings-tab-separator" aria-hidden="true" />
              )}
              <button
                role="tab"
                aria-label={label}
                id={'settings-tab-' + id}
                aria-selected={selected === id}
                aria-controls={'settings-panel-' + id}
                tabIndex={
                  selected === id || (!index && !matches.some((item) => item.id === selected))
                    ? 0
                    : -1
                }
                onClick={() => choose(id)}
              >
                <Icon name={icon} />
                {compact && !query ? (shortLabels[id] ?? label) : label}
              </button>
            </div>
          ))}
          {!matches.length && (
            <EmptyResults
              compact
              title={t('noMatchingSettings')}
              description={t('tryAnotherSettingName')}
            />
          )}
        </div>
        <section className="settings-page">
          <div className="settings-page-heading">
            {detail && (
              <button
                className="settings-page-back"
                disabled={busy}
                aria-label={t('back')}
                onClick={detail.back}
              >
                <Icon name="chevron-left-20" />
              </button>
            )}
            <h2
              ref={heading}
              tabIndex={-1}
              className="settings-page-title"
              id="web-settings-heading"
            >
              {detail?.title ?? tabs.find((item) => item.id === selected)?.label}
            </h2>
          </div>
          <div
            className="dialog-body settings-home-body settings-inline-body"
            key={selected}
            data-swipe={direction}
          >
            <div
              role="tabpanel"
              aria-labelledby="web-settings-heading"
              id={'settings-panel-' + selected}
            >
              {town && selected === 'town' && (
                <TownAuth model={town} pairPrompt={pairPrompt} embedded inline />
              )}
              {selected === 'models' && (
                <Suspense fallback={<p role="status">{t('loadingModels')}</p>}>
                  <WebModelSettings
                    compact={compact}
                    connection={connection}
                    close={close}
                    onBusy={setSaving}
                    onDetailChange={setDetail}
                  />
                </Suspense>
              )}
              {selected === 'appearance' && <AppearanceSettings active app={appearance} />}
              {selected === 'shortcuts' && (
                <ShortcutSettings
                  available={[
                    'chat',
                    'search',
                    'settings',
                    'quote',
                    'send',
                    'queue',
                    'editQueued',
                    'sendTown',
                    'newline',
                    'dismiss',
                    'context',
                    'cursor',
                    'copy',
                    'cut',
                    'paste',
                    'pastePlain',
                    'selectAll',
                    'undo',
                    'focus',
                  ]}
                />
              )}
              {selected === 'apps' && (
                <HomePanel
                  embedded
                  town={town}
                  connection={connection}
                  close={close}
                  onDetailChange={setDetail}
                />
              )}
              {town && selected === 'plugins' && <GroveDirectory town={town} plugins />}
              {selected === 'general' && (
                <>
                  <section className="settings-group general-settings-group">
                    <div className="settings-section-card">
                      <SettingsItem label={t('displayLanguage')} htmlFor="web-language">
                        <select
                          id="web-language"
                          value={preference ?? 'system'}
                          onChange={(e) => {
                            try {
                              saveLanguage(e.target.value);
                            } catch {
                              setLanguageError(true);
                            }
                          }}
                        >
                          <option value="system">{web('followSystem')}</option>
                          {preference && !locales.some(({ id }) => id === preference) && (
                            <option disabled value={preference}>
                              {web('languageUnavailable', { id: preference })}
                            </option>
                          )}
                          {locales.map(({ id, tag, label }) => (
                            <option key={id} value={id} lang={tag ?? id}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </SettingsItem>
                      <SettingsItem
                        label={t('autonomousWake')}
                        description={
                          wake === undefined
                            ? t('connectBeingToSyncThisSetting')
                            : t('allowBeingToThinkAndAct', { name: beingName })
                        }
                        htmlFor="web-wake"
                      >
                        <input
                          type="checkbox"
                          id="web-wake"
                          role="switch"
                          checked={wake === true}
                          disabled={wakeDisabled || wake === undefined}
                          onChange={toggleWake}
                        />
                      </SettingsItem>
                    </div>
                  </section>
                  <InstallApp controller={installation} townAvailable={!!town} />
                </>
              )}
            </div>
          </div>
        </section>
      </div>
    </Dialog>
  );
}
