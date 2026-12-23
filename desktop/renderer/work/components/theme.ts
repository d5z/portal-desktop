import type { CSSProperties } from 'react';
import { dialogueThemeKey, type DesktopTheme } from '../../../shared/theme';

type Rgb = readonly number[];
const black = [0, 0, 0];
const white = [255, 255, 255];

const rgb = (hex: string): Rgb =>
  [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16));
const mix = (base: Rgb, color: Rgb, amount: number): Rgb =>
  base.map((value, index) => value + (color[index] - value) * amount);

function luminance(color: Rgb) {
  return color.reduce((sum, channel, index) => {
    const value = channel / 255;
    const linear = value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    return sum + [0.2126, 0.7152, 0.0722][index] * linear;
  }, 0);
}

function contrast(ink: Rgb, surface: Rgb) {
  const a = luminance(ink) + 0.05;
  const b = luminance(surface) + 0.05;
  return Math.max(a, b) / Math.min(a, b);
}

export function readableWorkTheme(theme: DesktopTheme): CSSProperties {
  if (dialogueThemeKey(theme)) return {};
  const surface = rgb(theme.surface);
  const foreground = rgb(theme.foreground ?? theme.ink);
  const accent = rgb(theme.accent);
  const overrides: Record<string, string> = {};
  const backgroundForText = (ink: Rgb) => {
    const sidebar = mix(surface, ink, 0.04);
    const selected = mix(sidebar, accent, 0.11);
    return [surface, sidebar, mix(surface, ink, 0.08), selected, mix(selected, ink, 0.04)];
  };
  const meets = (ink: Rgb, surfaces: Rgb[], minimum = 4.5) =>
    surfaces.every((paper) => contrast(ink, paper) >= minimum);
  const text = meets(foreground, backgroundForText(foreground))
    ? foreground
    : contrast(black, surface) >= contrast(white, surface)
      ? black
      : white;
  if (text !== foreground) overrides['--text'] = text === black ? 'black' : 'white';
  const surfaces = backgroundForText(text);
  const secondary = mix(surface, foreground, 0.76);
  const muted = mix(surface, foreground, (46 + (theme.contrast ?? 50) * 0.36) / 100);
  if (!meets(secondary, surfaces)) overrides['--secondary'] = 'var(--text)';
  if (!meets(muted, surfaces)) overrides['--muted'] = 'var(--secondary)';
  if (!meets(accent, surfaces, 3)) overrides['--work-focus'] = 'var(--text)';
  if (!meets(accent, surfaces)) overrides['--work-link'] = 'var(--text)';

  // Keep the existing on-accent ink. Change the direction of both states if the pressed face would wash it out.
  const buttonText = luminance(accent) > 0.179 ? black : white;
  if (contrast(buttonText, mix(accent, surface, 0.22)) < 4.5)
    overrides['--work-action-state-mix'] = buttonText === black ? 'white' : 'black';

  if (theme.semanticColors) {
    const { diffAdded, diffRemoved } = theme.semanticColors;
    for (const [role, color] of [
      ['added', diffAdded],
      ['removed', diffRemoved],
    ] as const) {
      const ink = rgb(color);
      if (contrast(ink, mix(surface, ink, 0.08)) < 4.5)
        overrides['--work-diff-' + role + '-ink'] = 'var(--text)';
    }
  }
  return overrides as CSSProperties;
}
