import { t } from '../../locales/app';
import { selectColorScheme, type ColorScheme } from '../../shared/color-scheme';
import {
  activeDesktopTheme,
  dialogueThemeKey,
  type DesktopTheme,
  type ThemeChange,
  type ThemeVariant,
} from '../../../shared/theme';
import type { AppModel } from './app';

export class DesktopThemes {
  constructor(
    private readonly app: Pick<
      AppModel,
      | 'api'
      | 'colorScheme'
      | 'theme'
      | 'themePreferences'
      | 'themeSaving'
      | 'changed'
      | 'toastError'
      | 'post'
      | 'postAppearance'
      | 'run'
    >,
  ) {}

  private readonly themeDrafts = new Map<ThemeVariant, DesktopTheme>();
  private readonly pendingThemeEdits = new Map<ThemeVariant, DesktopTheme>();
  private themeWrites?: Promise<void>;
  start() {
    const app = this.app;
    const media =
      typeof window !== 'undefined'
        ? window.matchMedia?.('(prefers-color-scheme: dark)')
        : undefined;
    const updateSystemTheme = () => {
      if (!media || app.themePreferences.mode !== 'system') return;
      app.theme = media.matches ? 'dark' : 'light';
      app.postAppearance();
      app.changed();
    };
    media?.addEventListener('change', updateSystemTheme);
    return () => media?.removeEventListener('change', updateSystemTheme);
  }
  get palette() {
    const app = this.app;
    const variant = app.colorScheme;
    return this.themeDrafts.get(variant) ?? activeDesktopTheme(app.themePreferences, variant);
  }
  editDesktopTheme = (variant: ThemeVariant, palette: DesktopTheme) => {
    const app = this.app;
    if (!app.api.desktopTheme || app.themeSaving) return;
    this.themeDrafts.set(variant, palette);
    this.pendingThemeEdits.set(variant, palette);
    this.postThemeAppearance();
    app.changed();
    void this.flushThemeEdits();
  };
  private flushThemeEdits() {
    const app = this.app;
    return (this.themeWrites ??= Promise.resolve()
      .then(async () => {
        // A color picker can emit many changes while a write is in flight.
        for (const [variant, palette] of this.pendingThemeEdits) {
          this.pendingThemeEdits.delete(variant);
          try {
            const state = await app.api.desktopTheme!({ variant, theme: palette });
            const saved = state.themes[variant];
            if (!saved || saved.foreground !== palette.foreground) {
              // An older main process can acknowledge the write while dropping the foreground field.
              if (this.themeDrafts.get(variant) === palette)
                app.toastError(t('themePreviewedButTheForegroundColor'));
              continue;
            }
            app.themePreferences = state;
            app.theme = state.scheme;
            if (this.themeDrafts.get(variant) === palette) this.themeDrafts.delete(variant);
            this.postThemeAppearance();
            app.changed();
          } catch {
            app.toastError(t('themeAppliedButNotSavedAdjust'));
          }
        }
      })
      .finally(() => {
        this.themeWrites = undefined;
      }));
  }
  postThemeAppearance() {
    const app = this.app;
    const palette = this.palette;
    app.post({
      type: 'beings:appearance',
      theme: app.colorScheme,
      palette,
      dialoguePreset: dialogueThemeKey(palette),
      toastHost: true,
    });
  }
  setTheme = async (theme: ColorScheme) => {
    const app = this.app;
    if (app.api.desktopTheme) return this.changeDesktopTheme({ mode: theme });
    await app.run(async () => {
      app.theme = await app.api.appearance(theme);
      app.themePreferences = { ...app.themePreferences, mode: app.theme };
      selectColorScheme(app.theme);
      app.postAppearance();
      app.changed();
    });
  };
  changeDesktopTheme = async (change: ThemeChange): Promise<boolean> => {
    const app = this.app;
    if (!app.api.desktopTheme || app.themeSaving) return false;
    app.themeSaving = true;
    app.changed();
    try {
      await this.flushThemeEdits();
      const state = await app.api.desktopTheme(change);
      app.themePreferences = state;
      app.theme = state.scheme;
      if ('variant' in change) this.themeDrafts.delete(change.variant);
      else if (change.preset !== undefined) {
        if (change.mode === 'system') this.themeDrafts.clear();
        else this.themeDrafts.delete(change.mode);
      }
      selectColorScheme(state.scheme, state.mode);
      app.postAppearance();
      return true;
    } catch (error) {
      app.toastError(error);
      return false;
    } finally {
      app.themeSaving = false;
      app.changed();
    }
  };
}
