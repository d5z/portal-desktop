import { describe, expect, it } from 'vitest';
import { ImagePreviewCache } from '../../desktop/renderer/chat/attachments/services/image-preview-cache';

describe('chat image preview cache', () => {
  const mib = 1024 * 1024;
  it('evicts least recently read previews by both bytes and count', () => {
    const cache = new ImagePreviewCache<string>(3);
    cache.set('a', 'a', 8 * mib);
    cache.set('b', 'b', 16 * mib);
    expect(cache.get('a')).toBe('a');
    cache.set('c', 'c', 1);
    expect(cache.get('b')).toBeUndefined();
    cache.set('d', 'd', 1);
    cache.set('e', 'e', 1);
    expect(cache.get('a')).toBeUndefined();
    expect(cache.get('c')).toBe('c');
  });

  it('releases replaced bytes and skips oversized previews without evicting other files', () => {
    const cache = new ImagePreviewCache<string>(3);
    cache.set('a', 'old', 24 * mib);
    cache.set('a', 'new', mib);
    cache.set('b', 'b', 23 * mib);
    expect(cache.get('a')).toBe('new');
    cache.set('a', 'large', 25 * mib);
    expect(cache.get('a')).toBeUndefined();
    expect(cache.get('b')).toBe('b');
    cache.clear();
    cache.set('c', 'c', 24 * mib);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('c')).toBe('c');
  });
});
