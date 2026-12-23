import { localized } from '../../../shared/i18n';
import { t } from '../../locales/app';
import { useState, type FormEvent } from 'react';
import {
  activeDesktopTheme,
  defaultThemes,
  dialoguePresets,
  isDialoguePreset,
  isThemeMode,
  isThemePreset,
  parseCodexTheme,
  selectedThemePreset,
  themePresets,
  type DesktopTheme,
} from '../../../shared/theme';
import { SettingsItem } from '../../shared/components/settings-surface';
import { Icon } from '../../shared/icons/icon';
import type { AppModel } from '../models/app';

const modes = localized(
  () =>
    [
      ['system', t('followSystem')],
      ['light', t('light')],
      ['dark', t('dark')],
    ] as const,
);
const presets = ['mist', 'sea', 'glow', 'gold', 'ocean', 'forest', 'plum'] as const;
const colors = localized(
  () =>
    [
      ['surface', t('background'), t('mainWindowAndChatBackground')],
      ['foreground', t('foreground'), t('foregroundHelp')],
      ['accent', t('accent'), t('switchesSlidersAndPrimaryControls')],
    ] as const,
);
const fontFields = localized(
  () =>
    [
      ['ui', t('interfaceFont')],
      ['content', t('bodyFont')],
      ['code', t('codeFont')],
    ] as const,
);
const windowsFonts = [
  'Segoe UI',
  'Microsoft YaHei UI',
  'SimSun',
  'SimHei',
  'KaiTi',
  'DengXian',
  'Arial',
  'Georgia',
];
const macFonts = [
  'Helvetica Neue',
  'PingFang SC',
  'Songti SC',
  'Kaiti SC',
  'Heiti SC',
  'Hiragino Sans GB',
  'Arial',
  'Georgia',
];
const windowsCodeFonts = ['Cascadia Mono', 'Consolas', 'Courier New'];
const macCodeFonts = ['SF Mono', 'Menlo', 'Monaco', 'Courier New'];

export type ThemeControls = Pick<
  AppModel,
  | 'colorScheme'
  | 'themePreferences'
  | 'desktopPalette'
  | 'themeSaving'
  | 'changeDesktopTheme'
  | 'editDesktopTheme'
  | 'toast'
  | 'toastError'
> & {
  api: Pick<AppModel['api'], 'platform' | 'exportDesktopTheme'> & {
    desktopTheme?: AppModel['api']['desktopTheme'] | true;
  };
  chatSource?: string;
  chatLoading?: boolean;
  setTheme?: AppModel['setTheme'];
};
// Keep imported themes and drafts intact while the manual controls are hidden.
const showManualThemeControls = false;

export function AppearanceTheme({
  app,
  onDefineTheme,
}: {
  app: ThemeControls;
  onDefineTheme?: () => void;
}) {
  const variant = app.colorScheme;
  const preferences = app.themePreferences;
  const preset = selectedThemePreset(preferences, variant);
  const palette = activeDesktopTheme(preferences, variant);
  const draft = app.desktopPalette;
  const custom = preset === 'custom' || draft !== palette;
  const pluginTheme = document.body.hasAttribute('data-town-dsh-theme');
  const selection = custom
    ? 'custom'
    : preset === 'portal'
      ? pluginTheme
        ? 'plugin'
        : preferences.mode
      : preset;
  const [importOpen, setImportOpen] = useState(false);
  const [source, setSource] = useState('');
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(false);
  const windows = app.api.platform === 'win32';

  async function applyImport(text: string) {
    try {
      const imported = parseCodexTheme(text);
      if (await app.changeDesktopTheme({ ...imported, activate: true })) {
        setImportOpen(false);
        setSource('');
        setError('');
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : t('couldntImportTheme'));
    }
  }

  function editTheme(next: DesktopTheme) {
    setError('');
    app.editDesktopTheme(variant, next);
  }

  async function exportTheme() {
    setExporting(true);
    try {
      if (await app.api.exportDesktopTheme?.(variant, draft)) app.toast(t('codexThemeExported'));
    } catch (error) {
      app.toastError(error);
    } finally {
      setExporting(false);
    }
  }

  return (
    <div id="desktop-theme-panel" className="settings-section-card">
      <SettingsItem label={t('theme')}>
        <div className="desktop-theme-actions desktop-theme-toolbar">
          {app.api.desktopTheme && (
            <button
              type="button"
              className="desktop-theme-icon"
              aria-label={t('importCodexTheme')}
              title={t('importCodexTheme')}
              aria-expanded={importOpen}
              disabled={app.themeSaving}
              onClick={() => {
                setError('');
                setImportOpen(!importOpen);
              }}
            >
              <Icon name="chat-download" aria-hidden="true" />
            </button>
          )}
          {app.api.exportDesktopTheme && (
            <button
              type="button"
              className="desktop-theme-icon"
              aria-label={t('exportCodexTheme')}
              title={t('exportCodexTheme')}
              disabled={app.themeSaving || exporting}
              onClick={() => void exportTheme()}
            >
              <Icon name="chat-upload" aria-hidden="true" />
            </button>
          )}
          {app.api.desktopTheme && onDefineTheme && (
            <button
              type="button"
              className="button"
              disabled={app.themeSaving || !app.chatSource || app.chatLoading}
              style={{ whiteSpace: 'nowrap' }}
              onClick={onDefineTheme}
            >
              {t('definedByBeing')}
            </button>
          )}
          <select
            id="theme-toggle"
            className="desktop-theme-select"
            aria-label={t('themePreset')}
            value={selection}
            disabled={app.themeSaving}
            onChange={(event) => {
              const next = event.target.value;
              setError('');
              if (isThemeMode(next)) {
                if (app.api.desktopTheme)
                  void app.changeDesktopTheme({ mode: next, preset: 'portal' });
                else if (next !== 'system') void app.setTheme?.(next);
              } else if (next === 'custom') {
                const savedVariant =
                  preferences.customVariant ??
                  (preferences.themes.dark ? 'dark' : preferences.themes.light ? 'light' : 'dark');
                const savedTheme = preferences.themes[savedVariant] ?? defaultThemes.dark;
                void app.changeDesktopTheme({
                  variant: savedVariant,
                  theme: savedTheme,
                  activate: true,
                });
              } else if (isThemePreset(next)) {
                void app.changeDesktopTheme({
                  variant: isDialoguePreset(next) ? dialoguePresets[next].variant : variant,
                  preset: next,
                  activate: true,
                });
              }
            }}
          >
            {pluginTheme && (
              <option value="plugin" disabled>
                {t('pluginThemes')}
              </option>
            )}
            {modes()
              .filter(([mode]) => mode !== 'system' || !!app.api.desktopTheme)
              .map(([mode, label]) => (
                <option key={mode} value={mode}>
                  {label}
                </option>
              ))}
            {app.api.desktopTheme &&
              presets.map((value) => (
                <option key={value} value={value}>
                  {themePresets[value]}
                </option>
              ))}
            {app.api.desktopTheme && <option value="custom">{t('custom')}</option>}
          </select>
        </div>
      </SettingsItem>
      {app.api.desktopTheme && (
        <>
          {importOpen && (
            <div className="desktop-theme-import">
              <label htmlFor="desktop-theme-source">{t('pasteCodexThemeText')}</label>
              <textarea
                id="desktop-theme-source"
                rows={3}
                value={source}
                maxLength={128_000}
                placeholder="codex-theme-v1:{…}"
                onChange={(event) => {
                  setSource(event.target.value);
                  setError('');
                }}
              />
              <div className="desktop-theme-actions">
                <label className="desktop-theme-file">
                  {t('chooseThemeFile')}
                  <input
                    type="file"
                    accept=".json,.txt,.codex-theme,.theme"
                    disabled={app.themeSaving}
                    onChange={async (event) => {
                      const file = event.currentTarget.files?.[0];
                      event.currentTarget.value = '';
                      if (!file) return;
                      if (file.size > 128_000) {
                        setError(t('themeFileTooLarge'));
                        return;
                      }
                      try {
                        await applyImport(await file.text());
                      } catch {
                        setError(t('couldntReadThemeFile'));
                      }
                    }}
                  />
                </label>
                <button
                  type="button"
                  disabled={!source.trim() || app.themeSaving}
                  onClick={() => void applyImport(source)}
                >
                  {t('importTheme')}
                </button>
              </div>
            </div>
          )}
          {showManualThemeControls &&
            colors().map(([key, label, description]) => {
              const value = draft[key] ?? draft.ink;
              const edit = (event: FormEvent<HTMLInputElement>) => {
                const color = event.currentTarget.value.toUpperCase();
                const current = app.desktopPalette;
                if (color !== (current[key] ?? current.ink))
                  editTheme({ ...current, [key]: color });
              };
              return (
                <SettingsItem
                  key={key}
                  label={label}
                  description={description}
                  htmlFor={`desktop-theme-${key}`}
                >
                  <span className="desktop-theme-color">
                    <input
                      type="color"
                      id={`desktop-theme-${key}`}
                      value={value.toLowerCase()}
                      disabled={app.themeSaving}
                      onInput={edit}
                      onChange={edit}
                    />
                    <output>{value}</output>
                  </span>
                </SettingsItem>
              );
            })}
          {showManualThemeControls &&
            fontFields().map(([key, label]) => {
              const suggested =
                key === 'code'
                  ? windows
                    ? windowsCodeFonts
                    : macCodeFonts
                  : windows
                    ? windowsFonts
                    : macFonts;
              const selected = draft.fonts[key] ?? '';
              return (
                <SettingsItem key={key} label={label} htmlFor={`desktop-theme-font-${key}`}>
                  <select
                    className="desktop-theme-select"
                    id={`desktop-theme-font-${key}`}
                    value={selected}
                    disabled={app.themeSaving}
                    onChange={(event) => {
                      const fonts = { ...draft.fonts, [key]: event.target.value || null };
                      delete fonts[`${key}Face`];
                      editTheme({ ...draft, fonts });
                    }}
                  >
                    <option value="">
                      {key === 'content' ? t('useInterfaceFont') : t('systemDefault')}
                    </option>
                    {selected && !suggested.includes(selected) && (
                      <option value={selected}>{selected}</option>
                    )}
                    {suggested.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </SettingsItem>
              );
            })}
          {error && (
            <p className="form-error desktop-theme-error" role="alert">
              {error}
            </p>
          )}
        </>
      )}
    </div>
  );
}
