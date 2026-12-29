import { describe, expect, it, vi } from 'vitest';
import { readTextPage, textPageBytes } from '../../desktop/renderer/preview/lib/text-page';

function pages(text: string) {
  const bytes = new TextEncoder().encode(text);
  const read = vi.fn(async (offset: number, length: number) =>
    bytes.slice(offset, offset + length),
  );
  return { read, page: (index: number) => readTextPage(bytes.length, index, read) };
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

  it('passes read failures through without attempting to load the whole file', async () => {
    const read = vi.fn().mockRejectedValue(new Error('File changed'));
    await expect(readTextPage(2 ** 34, 0, read)).rejects.toThrow('File changed');
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0][1]).toBeLessThanOrEqual(384 * 1024);
  });
});
