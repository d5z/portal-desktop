import { t } from '../../locales/plugins';
import {
  LocaleRuntime,
  locale as clientLocale,
  localeRuntime,
  subscribeLocale,
  type LocaleSnapshot,
} from '../../../shared/i18n';
import { common, settingsLocale } from './dictionaries';
import type { Context } from '@deepseek-ai/cordis';
import { bindThemeController, presentColorScheme } from '../../shared/color-scheme';

type Theme = { id: string; colorScheme: 'light' | 'dark'; tokens: Record<string, string> };
type FontRole = 'text' | 'code' | 'terminal';
type ThemeSnapshot = {
  preference: string;
  fontSizes: Record<FontRole, number>;
  fontFamilies: Record<FontRole, string>;
  fontSize: number;
  active: Theme;
  themes: Theme[];
  revision: number;
};
declare module '@deepseek-ai/cordis' {
  interface Events {
    'theme/change'(snapshot: ThemeSnapshot): void;
    'locale/change'(snapshot: LocaleSnapshot): void;
  }
}
const read = <T>(key: string, fallback: T): T => {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback;
  } catch {
    return fallback;
  }
};
const save = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    console.error(error);
  }
};
/** Local presentation services. None of these pretends to own a Being session. */
export function installPresentationServices(ctx: Context) {
  const themes: Theme[] = [
    { id: 'light', colorScheme: 'light', tokens: {} },
    { id: 'dark', colorScheme: 'dark', tokens: {} },
  ];
  const layers = new Map<string, Record<string, { light: string; dark: string }>>();
  const media = matchMedia('(prefers-color-scheme: dark)');
  let preference = read('town.dsh.theme', document.documentElement.dataset.theme || 'system');
  let revision = 0,
    snapshot: ThemeSnapshot,
    applied: string[] = [];
  const fontSizes = read('town.dsh.fontSizes', { text: 14, code: 11, terminal: 13 });
  const fontFamilies = read('town.dsh.fontFamilies', { text: '', code: '', terminal: '' });
  const publish = () => {
    const base =
      themes.find((t) => t.id === preference) ??
      themes.find(
        (t) => t.id === (preference === 'system' ? (media.matches ? 'dark' : 'light') : 'light'),
      )!;
    const tokens = { ...base.tokens };
    for (const layer of layers.values())
      for (const [key, modes] of Object.entries(layer)) tokens[key] = modes[base.colorScheme];
    snapshot = {
      preference,
      fontSizes: { ...fontSizes },
      fontFamilies: { ...fontFamilies },
      fontSize: fontSizes.text,
      active: { ...base, tokens },
      themes: [...themes],
      revision: ++revision,
    };
    if (document.body.hasAttribute('data-town-dsh')) {
      presentColorScheme(base.colorScheme);
      document.documentElement.dataset.dsThemeSource =
        preference === 'system' ? 'system' : base.colorScheme;
      document.body.toggleAttribute('data-town-dsh-theme', Object.keys(tokens).length > 0);
      for (const key of applied) document.body.style.removeProperty(key);
      applied = Object.keys(tokens);
      for (const [key, value] of Object.entries(tokens))
        document.body.style.setProperty(key, value);
      for (const role of ['text', 'code', 'terminal'] as const) {
        document.body.style.setProperty(
          `--dsh-${role === 'text' ? 'content' : role}-font-size`,
          fontSizes[role] + 'px',
        );
        if (fontFamilies[role])
          document.body.style.setProperty(`--dsh-font-family-${role}`, fontFamilies[role]);
        else document.body.style.removeProperty(`--dsh-font-family-${role}`);
      }
      window.dispatchEvent(new Event('town:appearance-changed'));
    }
    ctx.emit('theme/change', snapshot);
  };
  const theme = {
    getTheme: () => snapshot,
    setTheme(id: string) {
      if (id !== 'system' && !themes.some((t) => t.id === id))
        throw new Error(t('unknownThemeId', { id }));
      preference = id;
      save('town.dsh.theme', id);
      publish();
    },
    register(def: Theme) {
      if (
        !def.id ||
        def.id === 'system' ||
        !['light', 'dark'].includes(def.colorScheme) ||
        themes.some((t) => t.id === def.id)
      )
        throw new Error(t('invalidTheme', { id: def.id }));
      themes.push({ ...def, tokens: { ...def.tokens } });
      publish();
      return () => {
        const index = themes.findIndex((t) => t.id === def.id);
        if (index < 0) return;
        themes.splice(index, 1);
        if (preference === def.id) preference = 'system';
        publish();
      };
    },
    overrideTokens(source: string, tokens: Record<string, { light: string; dark: string }>) {
      const layer = Object.fromEntries(
        Object.entries(tokens).map(([key, value]) => {
          if (!value || typeof value.light !== 'string' || typeof value.dark !== 'string')
            throw new Error(t('themeVariantsRequired', { key }));
          return [key, { ...value }];
        }),
      );
      layers.delete(source);
      layers.set(source, layer);
      publish();
      return () => {
        if (layers.get(source) === layer) {
          layers.delete(source);
          publish();
        }
      };
    },
    setFontSize(role: FontRole | number, px?: number) {
      if (typeof role === 'number') {
        px = role;
        role = 'text';
      }
      const limits: Record<string, [number, number]> = {
        text: [10, 22],
        code: [10, 16],
        terminal: [10, 20],
      };
      if (
        !limits[role] ||
        px === undefined ||
        !Number.isInteger(px) ||
        px < limits[role][0] ||
        px > limits[role][1]
      )
        throw new Error(t('invalidFontSize'));
      fontSizes[role] = px;
      save('town.dsh.fontSizes', fontSizes);
      publish();
    },
    setFontFamily(role: FontRole, family: string) {
      if (!['text', 'code', 'terminal'].includes(role) || typeof family !== 'string')
        throw new Error(t('invalidFont'));
      fontFamilies[role] = family;
      save('town.dsh.fontFamilies', fontFamilies);
      publish();
    },
    exportInspectTokens: () =>
      Object.keys(snapshot.active.tokens).map((name) => ({
        name,
        cssVariable: name,
        description: t('themeToken'),
        valueType: t('cssValue'),
        requiresLightAndDark: true,
      })),
  };
  ctx.provide('theme', theme);
  media.addEventListener('change', publish);
  publish();
  ctx.effect(() =>
    bindThemeController({
      current: () => snapshot.active.colorScheme,
      select: (id) => theme.setTheme(id),
      active: () => document.body.hasAttribute('data-town-dsh'),
    }),
  );
  ctx.effect(() => () => media.removeEventListener('change', publish));

  // Explicit plugin choices belong to this scope and never write the desktop profile.
  const saved = read<unknown>('town.dsh.locale', undefined);
  const locale = new LocaleRuntime({
    preference: typeof saved === 'string' ? saved : undefined,
    languages: [clientLocale],
    save(id) {
      localStorage.setItem('town.dsh.locale', JSON.stringify(id));
    },
    changed: (snapshot) => ctx.emit('locale/change', snapshot),
  });
  ctx.effect(() => locale.register('common', common));
  ctx.effect(() => locale.register('settings.locale', settingsLocale));
  const syncLocale = () =>
    locale.adopt(
      locale.getSnapshot().preference,
      [clientLocale],
      localeRuntime.getSnapshot().locales,
    );
  syncLocale();
  ctx.provide('locale', locale);
  ctx.effect(() => subscribeLocale(syncLocale));
  return { theme, locale, refreshAppearance: publish };
}
