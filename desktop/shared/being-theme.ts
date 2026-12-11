import { isThemeVariant, type ThemeVariant } from './desktop-theme';

export const beingThemeDraftPrompt = '请帮我定义桌面主题，配色要求：';

export type BeingThemeProposal = {
  variant: ThemeVariant;
  surface: string;
  foreground: string;
  accent: string;
};

export function readBeingThemeProposal(value: unknown): BeingThemeProposal | undefined {
  if (!value || typeof value !== 'object') return;
  const { variant, surface, foreground, accent } = value as Record<string, unknown>;
  const isColor = (color: unknown): color is string => typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color);
  if (!isThemeVariant(variant) || !isColor(surface) || !isColor(foreground) || !isColor(accent)) return;
  const luminance = (color: string) => [0.2126, 0.7152, 0.0722].reduce((sum, weight, index) => {
    const channel = parseInt(color.slice(1 + index * 2, 3 + index * 2), 16) / 255;
    return sum + weight * (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  }, 0);
  const background = luminance(surface), text = luminance(foreground);
  if ((Math.max(background, text) + 0.05) / (Math.min(background, text) + 0.05) < 4.5) return;
  return { variant, surface, foreground, accent };
}
