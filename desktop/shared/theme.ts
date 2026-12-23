import { localeRuntime, localized, localizedLabels } from './i18n';
import { t } from './locales/common';
export type ThemeVariant = 'light' | 'dark';
export type ThemeMode = ThemeVariant | 'system';

type ThemeFontFace = { family: string; fullName: string; postscriptName: string };
export type ThemeFonts = {
  ui: string | null;
  code: string | null;
  content?: string | null;
} & Partial<Record<'uiFace' | 'codeFace' | 'contentFace', ThemeFontFace>>;

export interface DesktopTheme {
  ink: string;
  foreground?: string;
  surface: string;
  accent: string;
  fonts: ThemeFonts;
  contrast?: number;
  opaqueWindows?: boolean;
  semanticColors?: { diffAdded: string; diffRemoved: string; skill: string };
  codeThemeId?: string;
}

export interface ThemePreferences {
  mode: ThemeMode;
  themes: Partial<Record<ThemeVariant, DesktopTheme>>;
  presets?: Partial<Record<ThemeVariant, ThemePreset>>;
  customVariant?: ThemeVariant;
}

export interface ThemeState extends ThemePreferences {
  scheme: ThemeVariant;
}

export type ThemeChange =
  | { mode: ThemeMode; preset?: ThemePreset }
  | { variant: ThemeVariant; theme: DesktopTheme | null; activate?: boolean }
  | { variant: ThemeVariant; preset: ThemePreset; activate?: boolean };

export const defaultThemes: Record<ThemeVariant, DesktopTheme> = {
  light: { ink: '#191919', surface: '#FAFAFA', accent: '#656AD9', fonts: { ui: null, code: null } },
  dark: { ink: '#E8E8E8', surface: '#1C1C1C', accent: '#8C8FE2', fonts: { ui: null, code: null } },
};

export const themePresets = localizedLabels({
  portal: () => t('themePortal'),
  mist: () => t('themeMist'),
  sea: () => t('themeSea'),
  glow: () => t('themeGlow'),
  gold: () => t('themeGold'),
  ocean: () => t('themeOcean'),
  forest: () => t('themeForest'),
  plum: () => t('themePlum'),
  custom: () => t('themeCustom'),
});
export type ThemePreset = keyof typeof themePresets;
const palette = (ink: string, surface: string, accent: string): DesktopTheme => ({
  ink,
  surface,
  accent,
  fonts: { ui: null, code: null },
});
export const dialoguePresets = {
  mist: { variant: 'light', palette: palette('#191919', '#FDFDFE', '#4A4DC4') },
  sea: { variant: 'dark', palette: palette('#E7E8E9', '#11171B', '#5FE3CF') },
  glow: { variant: 'light', palette: palette('#3237A6', '#FBF9F4', '#4A4DC4') },
  gold: { variant: 'dark', palette: palette('#E8E7E8', '#15131A', '#9459FF') },
} as const;
export const isDialoguePreset = (value: unknown): value is keyof typeof dialoguePresets =>
  typeof value === 'string' && Object.hasOwn(dialoguePresets, value);

export type DialogueThemeKey = ThemeVariant | keyof typeof dialoguePresets;

export function dialogueThemeKey(theme?: DesktopTheme | null): DialogueThemeKey | undefined {
  if (theme === defaultThemes.light) return 'light';
  if (theme === defaultThemes.dark) return 'dark';
  for (const key of Object.keys(dialoguePresets)) {
    if (isDialoguePreset(key) && dialoguePresets[key].palette === theme) return key;
  }
}

// Structured cloning drops the object identity used to distinguish a preset from a draft.
export function dialoguePaletteForKey(key: unknown, variant: unknown) {
  if (key === 'light' || key === 'dark') return key === variant ? defaultThemes[key] : undefined;
  if (isDialoguePreset(key) && dialoguePresets[key].variant === variant) {
    return dialoguePresets[key].palette;
  }
}

const presetThemes = {
  ocean: {
    light: palette('#24282E', '#F8F9FB', '#38649A'),
    dark: palette('#ECEEF1', '#1B1D21', '#8AA9D1'),
  },
  forest: {
    light: palette('#272B28', '#F8F9F7', '#436D56'),
    dark: palette('#ECEFEC', '#1C1E1C', '#91B39D'),
  },
  plum: {
    light: palette('#2B272D', '#FAF8FA', '#775783'),
    dark: palette('#F0EDF0', '#1F1C20', '#B9A0C3'),
  },
};

export const isThemePreset = (value: unknown, variant?: ThemeVariant): value is ThemePreset =>
  typeof value === 'string' &&
  Object.hasOwn(themePresets, value) &&
  (!variant || !isDialoguePreset(value) || dialoguePresets[value].variant === variant);
export function selectedThemePreset(
  preferences: ThemePreferences,
  variant: ThemeVariant,
): ThemePreset {
  const preset = preferences.presets?.[variant];
  return preset ?? (preferences.themes[variant] ? 'custom' : 'portal');
}
export function activeDesktopTheme(
  preferences: ThemePreferences,
  variant: ThemeVariant,
): DesktopTheme {
  const preset = selectedThemePreset(preferences, variant);
  if (preset === 'portal') return defaultThemes[variant];
  if (preset === 'custom') return preferences.themes[variant] ?? defaultThemes[variant];
  if (isDialoguePreset(preset)) return dialoguePresets[preset].palette;
  return presetThemes[preset][variant];
}

const codexPrefix = 'codex-theme-v1:';
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
export const isThemeVariant = (value: unknown): value is ThemeVariant =>
  value === 'light' || value === 'dark';
export const isThemeMode = (value: unknown): value is ThemeMode =>
  value === 'system' || isThemeVariant(value);

function hex(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value)) return;
  return (
    value.length === 4
      ? '#' + value.slice(1).replace(/./g, (character) => character.repeat(2))
      : value
  ).toUpperCase();
}

// Theme files name local fonts. Keep only family names and escape them when rendering.
export function themeFont(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 240) return null;
  const families = value.split(',').map((family) => family.trim().replace(/^(["'])(.*)\1$/, '$2'));
  return families.every((family) => /^[\p{L}\p{N} ._+-]+$/u.test(family))
    ? families.join(', ')
    : null;
}

function fontFace(value: unknown): ThemeFontFace | undefined {
  const data = record(value);
  const family = themeFont(data.family),
    fullName = themeFont(data.fullName),
    postscriptName = themeFont(data.postscriptName);
  if (family && fullName && postscriptName) return { family, fullName, postscriptName };
}

export function normalizeDesktopTheme(value: unknown): DesktopTheme | undefined {
  const data = record(value);
  const ink = hex(data.ink),
    surface = hex(data.surface),
    accent = hex(data.accent);
  if (!ink || !surface || !accent) return;
  const foreground = hex(data.foreground);
  const fonts = record(data.fonts);
  const normalizedFonts: ThemeFonts = {
    ui: themeFont(fonts.ui),
    code: themeFont(fonts.code),
    content: themeFont(fonts.content),
  };
  for (const key of ['uiFace', 'codeFace', 'contentFace'] as const) {
    const face = fontFace(fonts[key]);
    if (face) normalizedFonts[key] = face;
  }
  const semantic = record(data.semanticColors);
  const diffAdded = hex(semantic.diffAdded),
    diffRemoved = hex(semantic.diffRemoved),
    skill = hex(semantic.skill);
  return {
    ink,
    surface,
    accent,
    ...(foreground ? { foreground } : {}),
    fonts: normalizedFonts,
    ...(typeof data.contrast === 'number' &&
    Number.isInteger(data.contrast) &&
    data.contrast >= 0 &&
    data.contrast <= 100
      ? { contrast: data.contrast }
      : {}),
    ...(typeof data.opaqueWindows === 'boolean' ? { opaqueWindows: data.opaqueWindows } : {}),
    ...(diffAdded && diffRemoved && skill
      ? { semanticColors: { diffAdded, diffRemoved, skill } }
      : {}),
    ...(typeof data.codeThemeId === 'string' && /^[a-z0-9_-]{1,80}$/i.test(data.codeThemeId)
      ? { codeThemeId: data.codeThemeId }
      : {}),
  };
}

export function parseCodexTheme(text: string): { variant: ThemeVariant; theme: DesktopTheme } {
  const source = text.trim();
  if (!source || source.length > 128_000) throw new Error(t('selectTheme'));
  let data;
  try {
    data = record(
      JSON.parse(source.startsWith(codexPrefix) ? source.slice(codexPrefix.length) : source),
    );
  } catch {
    throw new Error(t('unreadableTheme'));
  }
  const theme = normalizeDesktopTheme({
    ...record(data.theme),
    foreground: data.portalForeground,
    codeThemeId: data.codeThemeId,
  });
  if (!isThemeVariant(data.variant) || !theme) throw new Error(t('invalidTheme'));
  return { variant: data.variant, theme };
}

export function exportCodexTheme(variant: ThemeVariant, value: unknown): string {
  const theme = normalizeDesktopTheme(value);
  if (!isThemeVariant(variant) || !theme) throw new Error(t('themeExportFailed'));
  const {
    foreground,
    codeThemeId = 'codex',
    contrast = 50,
    opaqueWindows = false,
    semanticColors = variant === 'dark'
      ? { diffAdded: '#7FC797', diffRemoved: '#FF858D', skill: theme.accent }
      : { diffAdded: '#36935C', diffRemoved: '#C83242', skill: theme.accent },
    ...colorsAndFonts
  } = theme;
  return (
    codexPrefix +
    JSON.stringify(
      {
        codeThemeId,
        variant,
        theme: {
          ...colorsAndFonts,
          ink: foreground ?? theme.ink,
          accentSource: 'custom',
          contrast,
          opaqueWindows,
          semanticColors,
        },
        ...(foreground ? { portalForeground: foreground } : {}),
      },
      null,
      2,
    )
  );
}

export const beingThemeDraftPrompt = () => t('themeDraft');

const themePrompts = localized(() =>
  Object.values(localeRuntime.translations('common', 'themeDraft')),
);

// New drafts keep their own prompt even after a language pack is removed.
// Existing drafts and queued messages may only have the original text.
export function isBeingThemeDraft(text: string, source?: string): boolean {
  const startsLine = (prompt: string) =>
    !!prompt && (text.startsWith(prompt) || text.includes('\n' + prompt));
  return source ? startsLine(source) : themePrompts().some(startsLine);
}

export type BeingThemeProposal = {
  variant: ThemeVariant;
  surface: string;
  foreground: string;
  accent: string;
};

export function readBeingThemeProposal(value: unknown): BeingThemeProposal | undefined {
  if (!value || typeof value !== 'object') return;
  const { variant, surface, foreground, accent } = value as Record<string, unknown>;
  const isColor = (color: unknown): color is string =>
    typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color);
  if (!isThemeVariant(variant) || !isColor(surface) || !isColor(foreground) || !isColor(accent))
    return;
  const luminance = (color: string) =>
    [0.2126, 0.7152, 0.0722].reduce((sum, weight, index) => {
      const channel = parseInt(color.slice(1 + index * 2, 3 + index * 2), 16) / 255;
      return (
        sum + weight * (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
      );
    }, 0);
  const background = luminance(surface),
    text = luminance(foreground);
  if ((Math.max(background, text) + 0.05) / (Math.min(background, text) + 0.05) < 4.5) return;
  return { variant, surface, foreground, accent };
}
