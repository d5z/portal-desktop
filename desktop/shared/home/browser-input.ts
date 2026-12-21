import type { BrowserInput, BrowserState } from './viewer';
export function validateBrowserInput(
  value: unknown,
  state: BrowserState,
  t: (
    key: 'invalidAction' | 'resized' | 'invalidMouseAction' | 'unsupportedBrowserAction',
  ) => string,
): BrowserInput {
  if (!value || typeof value !== 'object') throw new Error(t('invalidAction'));
  const p = value as Record<string, unknown>;
  const prefix = state.view_mode === 'native' ? 'native_' : '';
  const point = () => {
    const width = state.view_mode === 'native' ? state.frame_width : 1280;
    const height = state.view_mode === 'native' ? state.frame_height : 720;
    if (
      !Number.isSafeInteger(p.x) ||
      !Number.isSafeInteger(p.y) ||
      (p.x as number) < 0 ||
      (p.y as number) < 0 ||
      (p.x as number) >= width ||
      (p.y as number) >= height
    )
      throw new Error(t('resized'));
    return { x: p.x as number, y: p.y as number };
  };
  if (p.action === prefix + 'click') {
    if (p.button !== undefined && ![1, 2, 3].includes(p.button as number))
      throw new Error(t('invalidMouseAction'));
    return {
      action: p.action as 'click',
      ...point(),
      ...(p.button ? { button: p.button as number } : {}),
    };
  }
  if (
    p.action === prefix + 'scroll' &&
    typeof p.delta_y === 'number' &&
    Number.isFinite(p.delta_y) &&
    Math.abs(p.delta_y) <= 1800
  )
    return { action: p.action as 'scroll', ...(prefix ? point() : {}), delta_y: p.delta_y };
  if (
    p.action === prefix + 'type' &&
    typeof p.text === 'string' &&
    p.text.length > 0 &&
    p.text.length <= 4000
  )
    return { action: p.action as 'type', text: p.text };
  if (
    p.action === prefix + 'key' &&
    typeof p.key === 'string' &&
    p.key.length > 0 &&
    p.key.length <= 40 &&
    Number.isInteger(p.modifiers) &&
    (p.modifiers as number) >= 0 &&
    (p.modifiers as number) <= 15
  )
    return { action: p.action as 'key', key: p.key, modifiers: p.modifiers as number };
  throw new Error(t('unsupportedBrowserAction'));
}
