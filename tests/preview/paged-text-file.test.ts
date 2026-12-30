import { describe, expect, it, vi } from 'vitest';
import type { TextPreviewEncoding } from '../../desktop/shared/files/text-preview';
import { readTextPage, textPageBytes } from '../../desktop/renderer/preview/lib/text-page';

function pages(text: string, encoding: TextPreviewEncoding = 'utf-8') {
  const bytes = Buffer.from(text, encoding === 'utf-8' ? 'utf8' : 'utf16le');
  if (encoding === 'utf-16be') bytes.swap16();
  const read = vi.fn(async (offset: number, length: number) =>
    bytes.slice(offset, offset + length),
  );
  return { read, page: (index: number) => readTextPage(bytes.length, index, read, encoding) };
}

describe('paged text previews', () => {
  it('jumps straight to the last page in one bounded read', async () => {
    const { page, read } = pages('a'.repeat(textPageBytes * 45) + '尾页');
    expect(await page(45)).toBe('尾页');
    expect(read).toHaveBeenCalledTimes(1);
    const [offset, length] = read.mock.calls[0];
    expect(offset).toBeGreaterThan(textPageBytes * 44);
    expect(length).toBeLessThan(textPageBytes);
  });

  it.each([
    ['é', 1],
    ['好', 1],
    ['好', 2],
    ['🌱', 1],
    ['🌱', 2],
    ['🌱', 3],
  ] as const)(
    'preserves a split %s character with %d bytes on the preceding page',
    async (character, split) => {
      const prefix = 'x'.repeat(textPageBytes - split);
      const { page } = pages(prefix + character + 'end');
      expect(await page(1)).toBe(character + 'end');
      expect(await page(0)).toBe(prefix);
    },
  );

  it('keeps nearby lines intact in both directions and decodes a BOM only at byte zero', async () => {
    const prefix = 'x'.repeat(textPageBytes - 20) + '\r\n';
    const suffix = '\ufeff' + '下一行'.repeat(80);
    const { page } = pages('\ufeff' + prefix + suffix);
    expect(await page(1)).toBe(suffix);
    expect(await page(0)).toBe(prefix);
  });

  it('does not split a CRLF pair on a long line or lose the last byte of a full page', async () => {
    const line = 'x'.repeat(textPageBytes - 1);
    const { page } = pages(line + '\r\n' + line);
    expect(await page(0)).toBe(line);
    expect(await page(1)).toBe('\r\n' + line);
  });

  describe.each(['utf-16le', 'utf-16be'] as const)('%s with BOM', (encoding) => {
    it.each(['🌱', '\r\n'])('keeps %j together across a page cut', async (pair) => {
      // U+4E0A contains a 0x0a byte, but it is not a newline.
      const prefix = '上'.repeat(textPageBytes / 2 - 2);
      const { page } = pages('\ufeff' + prefix + pair + '下', encoding);
      expect(await page(1)).toBe(pair + '下');
      expect(await page(0)).toBe(prefix);
    });

    it('jumps directly to a whole line and preserves an interior BOM', async () => {
      const prefix = 'x'.repeat((textPageBytes * 3) / 2 - 8) + '\r\n';
      const suffix = '\ufeff' + '下一行'.repeat(30);
      const { page, read } = pages('\ufeff' + prefix + suffix, encoding);
      expect(await page(3)).toBe(suffix);
      expect(read).toHaveBeenCalledTimes(1);
      expect(read.mock.calls[0][0]).toBeGreaterThan(textPageBytes * 2);
      expect(read.mock.calls[0][1]).toBeLessThan(textPageBytes);
      expect(await page(2)).toBe(prefix.slice(textPageBytes - 1));
    });
  });

  it('passes read failures through without attempting to load the whole file', async () => {
    const read = vi.fn().mockRejectedValue(new Error('File changed'));
    await expect(readTextPage(2 ** 34, 0, read)).rejects.toThrow('File changed');
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0][1]).toBeLessThanOrEqual(384 * 1024);
  });
});
