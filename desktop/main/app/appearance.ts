import { t } from '../locales/app';
import { localeRuntime, isLanguagePreference, type LanguagePreference } from '../../shared/i18n';
import { app, dialog, nativeTheme, type BrowserWindow } from 'electron';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CLIENT_NAME } from './branding';
import type { RegisterHandler } from './ipc';
import type { Exclusive } from './mutations';
import {
  activeDesktopTheme,
  exportCodexTheme,
  isThemeMode,
  isThemePreset,
  isThemeVariant,
  normalizeDesktopTheme,
  selectedThemePreset,
  type ThemeChange,
  type ThemePreferences,
  type ThemeState,
  type ThemeVariant,
} from '../../shared/theme';
export async function loadAppearance(
  directory: string,
  getWindow: () => BrowserWindow | null,
  language: LanguagePreference = 'system',
) {
  const languageFile = path.join(directory, 'language');
  const file = path.join(directory, 'appearance.json');
  let preferences: ThemePreferences = { mode: 'system', themes: {} };
  try {
    const saved = JSON.parse(await readFile(file, 'utf8'));
    if (isThemeMode(saved?.mode ?? saved?.theme)) preferences.mode = saved.mode ?? saved.theme;
    for (const variant of ['light', 'dark'] as const) {
      const theme = normalizeDesktopTheme(saved?.themes?.[variant]);
      if (theme) preferences.themes[variant] = theme;
      const preset = saved?.presets?.[variant];
      if (isThemePreset(preset, variant) && (preset !== 'custom' || theme)) {
        (preferences.presets ??= {})[variant] = preset;
      } else if (preset !== undefined) {
        (preferences.presets ??= {})[variant] = 'portal';
      }
    }
    const last = saved?.customVariant;
    if (isThemeVariant(last) && preferences.themes[last]) preferences.customVariant = last;
    else if (
      isThemeVariant(preferences.mode) &&
      selectedThemePreset(preferences, preferences.mode) === 'custom'
    ) {
      preferences.customVariant = preferences.mode;
    }
  } catch {
    /* Follow the system until the user chooses a theme. */
  }
  nativeTheme.themeSource = preferences.mode;
  const scheme = (): ThemeVariant => (nativeTheme.shouldUseDarkColors ? 'dark' : 'light');
  const state = (): ThemeState => ({ ...preferences, scheme: scheme() });
  return {
    get current() {
      return scheme();
    },
    get palette() {
      return activeDesktopTheme(preferences, scheme());
    },
    registerIpc(
      handle: RegisterHandler,
      exclusive: Exclusive,
      changed: (theme: ThemeVariant) => void,
      languageChanged: () => void,
    ) {
      let currentScheme = scheme();
      let currentPalette = activeDesktopTheme(preferences, currentScheme);
      const update = () => {
        const nextScheme = scheme();
        const theme = activeDesktopTheme(preferences, nextScheme);
        if (currentScheme !== nextScheme || currentPalette !== theme) {
          currentScheme = nextScheme;
          currentPalette = theme;
          changed(nextScheme);
        }
        if (
          process.platform !== 'darwin' &&
          !(process.platform === 'win32' && Number(os.release().split('.')[2]) >= 22621)
        ) {
          getWindow()?.setBackgroundColor(
            theme?.surface ?? (nextScheme === 'dark' ? '#212121' : '#ffffff'),
          );
        }
      };
      nativeTheme.on('updated', update);
      const save = async (next: ThemePreferences) => {
        await mkdir(directory, { recursive: true });
        await writeFile(file + '.tmp', JSON.stringify(next));
        await rename(file + '.tmp', file);
        preferences = next;
        nativeTheme.themeSource = next.mode;
        update();
      };
      handle('beings:language', (next?: unknown) =>
        exclusive(async () => {
          if (next === undefined) return language;
          if (!isLanguagePreference(next)) throw new Error(t('invalidDisplayLanguage'));
          await mkdir(directory, { recursive: true });
          await writeFile(languageFile + '.tmp', next);
          await rename(languageFile + '.tmp', languageFile);
          language = next;
          localeRuntime.adopt(
            next === 'system' ? undefined : next,
            next === 'system' ? app.getPreferredSystemLanguages() : undefined,
          );
          return language;
        }),
      );
      handle('beings:appearance', (theme?: ThemeVariant) =>
        exclusive(async () => {
          if (theme !== undefined) {
            if (!isThemeVariant(theme)) throw new Error(t('invalidColorScheme'));
            await save({ ...preferences, mode: theme });
          }
          return scheme();
        }),
      );
      handle('beings:desktop-theme', (change?: ThemeChange) =>
        exclusive(async () => {
          if (change === undefined) return state();
          if (!change || typeof change !== 'object')
            throw new Error(t('invalidAppearanceSettings'));
          if ('mode' in change && isThemeMode(change.mode)) {
            const { mode, preset } = change;
            let presets = preferences.presets;
            if (preset !== undefined) {
              if (
                !isThemePreset(preset, mode === 'system' ? undefined : mode) ||
                (mode === 'system'
                  ? preset !== 'portal'
                  : preset === 'custom' && !preferences.themes[mode])
              )
                throw new Error(t('invalidPreset'));
              // Selecting a built-in mode resets the active palette without removing saved custom themes.
              presets =
                mode === 'system'
                  ? { light: 'portal', dark: 'portal' }
                  : { ...presets, [mode]: preset };
            }
            await save({ ...preferences, mode, presets });
          } else if ('variant' in change && isThemeVariant(change.variant)) {
            const { variant } = change;
            if ('preset' in change) {
              if (
                !isThemePreset(change.preset, variant) ||
                (change.preset === 'custom' && !preferences.themes[variant])
              )
                throw new Error(t('invalidPreset'));
              await save({
                ...preferences,
                mode: change.activate === true ? variant : preferences.mode,
                presets: { ...preferences.presets, [variant]: change.preset },
              });
            } else {
              const themes = { ...preferences.themes };
              if (change.theme === null) delete themes[variant];
              else {
                const theme = normalizeDesktopTheme(change.theme);
                if (!theme) throw new Error(t('invalidTheme'));
                themes[variant] = theme;
              }
              await save({
                ...preferences,
                mode: change.activate === true ? variant : preferences.mode,
                themes,
                presets: {
                  ...preferences.presets,
                  [variant]: change.theme === null ? 'portal' : 'custom',
                },
                customVariant:
                  change.theme === null
                    ? preferences.customVariant === variant
                      ? undefined
                      : preferences.customVariant
                    : variant,
              });
            }
          } else {
            throw new Error(t('invalidAppearanceSettings'));
          }
          return state();
        }),
      );
      handle('beings:export-desktop-theme', async (variant: ThemeVariant, palette: unknown) => {
        const text = exportCodexTheme(variant, palette);
        const window = getWindow();
        if (!window || window.isDestroyed()) return false;
        const result = await dialog.showSaveDialog(window, {
          title: t('exportCodexTheme'),
          defaultPath: `${CLIENT_NAME}-${variant}.codex-theme`,
          filters: [{ name: t('codexTheme'), extensions: ['codex-theme'] }],
        });
        if (result.canceled || !result.filePath) return false;
        await writeFile(result.filePath, text + '\n', 'utf8');
        return true;
      });
      return localeRuntime.subscribe(languageChanged);
    },
  };
}
