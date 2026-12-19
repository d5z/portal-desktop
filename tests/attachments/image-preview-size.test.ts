import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  readImageDimensions,
  rememberImageDimensions,
} from '../../desktop/renderer/shared/lib/image-dimensions';
afterEach(() => vi.unstubAllGlobals());
describe('shared image dimensions', () => {
  it('preserves original dimensions separately for each source', () => {
    const store = new Map();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key),
      setItem: (key: string, value: string) => store.set(key, value),
    });
    rememberImageDimensions('remote', 'portrait', 200, 1000);
    expect(readImageDimensions('remote', 'portrait')).toEqual({ width: 200, height: 1000 });
    expect(readImageDimensions('delivery', 'portrait')).toBeUndefined();
  });
  it('ignores corrupt metadata and unavailable storage', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => '{bad',
      setItem: () => {
        throw Error('denied');
      },
    });
    expect(readImageDimensions('delivery', 'x')).toBeUndefined();
    expect(() => rememberImageDimensions('delivery', 'x', 100, 100)).not.toThrow();
  });
});
