import { presentColorScheme } from './color-scheme';
import {
  defaultThemes,
  dialogueThemeKey,
  type DesktopTheme,
  type ThemeFonts,
  type ThemeVariant,
} from '../../shared/theme';

const fallbackUI =
  "system-ui, 'Microsoft YaHei UI', 'PingFang SC', 'Being Noto Sans SC', sans-serif";
const fallbackCode = "ui-monospace, 'Cascadia Code', 'SF Mono', Consolas, monospace";
const genericFonts = new Set(['system-ui', 'sans-serif', 'serif', 'monospace', 'ui-monospace']);

function fontStack(
  fonts: ThemeFonts | undefined,
  key: 'ui' | 'content' | 'code',
  fallback: string,
) {
  const face = fonts?.[`${key}Face`];
  const names = new Set([
    face?.fullName,
    face?.postscriptName,
    face?.family,
    ...(fonts?.[key]?.split(', ') ?? []),
  ]);
  const stack = [...names]
    .filter((name) => name !== undefined)
    .map((name) => (genericFonts.has(name) ? name : JSON.stringify(name)));
  return [...stack, fallback].join(', ');
}

function rgb(hex: string) {
  return [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16));
}

function luminance(color: number[]) {
  return color.reduce((sum, channel, index) => {
    const value = channel / 255;
    return (
      sum +
      [0.2126, 0.7152, 0.0722][index] *
        (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
    );
  }, 0);
}

export function applyDesktopTheme(
  theme: DesktopTheme | null | undefined,
  root = document.documentElement,
) {
  root.toggleAttribute('data-custom-theme', !!theme);
  const key = dialogueThemeKey(theme);
  if (key) root.dataset.dialogueTheme = key;
  else delete root.dataset.dialogueTheme;
  root.toggleAttribute('data-opaque-theme', theme?.opaqueWindows === true);
  const accent = theme ? rgb(theme.accent) : [];
  const contrast = theme?.contrast ?? 50;
  const variables = {
    '--theme-foreground': theme?.foreground ?? theme?.ink,
    '--theme-surface': theme?.surface,
    '--theme-accent': theme?.accent,
    '--theme-accent-rgb': accent.join(', '),
    '--theme-on-accent': luminance(accent) > 0.179 ? '#000000' : '#FFFFFF',
    '--theme-edge-weight': `${8 + contrast * 0.14}%`,
    '--theme-muted-weight': `${46 + contrast * 0.36}%`,
    '--theme-diff-added': theme?.semanticColors?.diffAdded,
    '--theme-diff-removed': theme?.semanticColors?.diffRemoved,
    '--theme-skill': theme?.semanticColors?.skill,
    '--theme-font-ui': fontStack(theme?.fonts, 'ui', fallbackUI),
    '--theme-font-content': fontStack(
      theme?.fonts,
      theme?.fonts.content || theme?.fonts.contentFace ? 'content' : 'ui',
      fallbackUI,
    ),
    '--theme-font-code': fontStack(theme?.fonts, 'code', fallbackCode),
  };
  for (const [key, value] of Object.entries(variables)) {
    if (theme && value) root.style.setProperty(key, value);
    else root.style.removeProperty(key);
  }
}

export function applyPortalTheme(variant: ThemeVariant, palette = defaultThemes[variant]) {
  const root = document.documentElement;
  presentColorScheme(variant);
  root.toggleAttribute('data-portal-light', palette === defaultThemes.light);
  root.toggleAttribute('data-portal-dark', palette === defaultThemes.dark);
  applyDesktopTheme(palette, root);
}
