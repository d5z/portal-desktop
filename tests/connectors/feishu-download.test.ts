import { it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { scanAttachment } from '../../desktop/main/home/feishu-download';
import { configuredDownloadLimit } from '../../desktop/shared/home/feishu-cli';
import { collectDownload } from '../../desktop/renderer/connectors/services/feishu-download';
import { turnResult } from '../../desktop/renderer/connectors/services/feishu-chat';

it('defaults to 32 MiB and rejects invalid configuration', () => {
  expect(configuredDownloadLimit()).toBe(32 << 20);
  expect(configuredDownloadLimit('128')).toBe(128 << 20);
  for (const v of ['0', '129', '20.5', '', '001', 'abc', '+3'])
    expect(() => configuredDownloadLimit(v)).toThrow();
});
it('analyzes a large log across block boundaries and keeps bytes and paths local', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'being-log-'));
  const name = join(dir, 'sample.log');
  try {
    const data = Buffer.alloc(9 << 20, 65);
    data.write('ERROR E456\n', (1 << 16) - 2);
    data.write('END', data.length - 3);
    await writeFile(name, data);
    const attachment = await scanAttachment(name, data.length, new AbortController().signal);
    expect(attachment).toMatchObject({ error_occurrences: 1, lines: 2, truncated: true });
    if (!('error_samples' in attachment)) throw new Error('Expected a text attachment');
    expect(attachment.error_samples).toContain('E456');
    expect(attachment.tail).toMatch(/END$/);
    const result = turnResult(
      { tool: 'cli', command: 'im.+messages-resources-download' },
      { attachment, path: name, content: 'private' },
    );
    expect(result).toEqual({ attachment });
    expect(JSON.stringify(result).length).toBeLessThan(16384);
    await expect(
      scanAttachment(name, data.length - 1, new AbortController().signal),
    ).rejects.toThrow();
    const secretLine =
      'x'.repeat((1 << 16) - 3) + 'Authorization: ' + 'a'.repeat(5000) + 'ERROR secret-value\nsafe';
    await writeFile(name, secretLine);
    const masked = await scanAttachment(name, secretLine.length, new AbortController().signal);
    expect(masked).toMatchObject({ error_occurrences: 1, lines: 2 });
    expect(JSON.stringify(masked)).not.toContain('secret-value');
    expect(JSON.stringify(masked)).toContain('safe');
    await writeFile(name, Buffer.from([0, 255, 3]));
    expect(await scanAttachment(name, 3, new AbortController().signal)).toEqual({
      format: 'binary',
      bytes: 3,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it('assembles a complete file only, supports old downloads and rejects replay and truncation', async () => {
  const first = randomUUID(),
    second = randomUUID(),
    signal = new AbortController().signal;
  const block = Buffer.alloc(3 << 20, 42);
  const head = {
    chunk: block.toString('base64'),
    next: second,
    total: block.length + 1,
    extension: 'log',
  };
  const tail = { ...head, chunk: 'YQ==', next: null };
  const out = await collectDownload(first, signal, async (id) => (id === first ? head : tail));
  expect(out.blob.size).toBe(head.total);
  expect(await out.blob.slice(-1).text()).toBe('a');
  expect(
    (await collectDownload(first, signal, async () => ({ content: 'YQ==', extension: 'txt' }))).blob
      .size,
  ).toBe(1);
  for (const invalid of [
    { ...head, content: 'YQ==' },
    { ...head, next: first },
    { ...head, next: null },
    { ...head, total: 134217729 },
    { ...head, chunk: 'YQ==' },
  ]) {
    await expect(collectDownload(first, signal, async () => invalid)).rejects.toThrow();
  }
  await expect(collectDownload(first, AbortSignal.abort(), async () => head)).rejects.toThrow();
});

it('joins multiple cloud chunks above the old 4 MiB limit and stops on cancellation', async () => {
  const ids: string[] = [randomUUID(), randomUUID(), randomUUID()];
  const total = (6 << 20) + 1;
  const parts = ids.map((_, i) => ({
    extension: 'log',
    total,
    next: ids[i + 1] ?? null,
    chunk: Buffer.alloc(i === 2 ? 1 : 3 << 20, 65 + i).toString('base64'),
  }));
  const controller = new AbortController();
  const { blob } = await collectDownload(
    ids[0],
    controller.signal,
    async (id) => parts[ids.indexOf(id)],
  );
  expect(blob.size).toBe(total);
  expect(await blob.slice((3 << 20) - 1, (3 << 20) + 1).text()).toBe('AB');
  expect(await blob.slice(-2).text()).toBe('BC');
  const requested: string[] = [];
  await expect(
    collectDownload(ids[0], controller.signal, async (id) => {
      requested.push(id);
      if (id === ids[1]) controller.abort();
      return parts[ids.indexOf(id)];
    }),
  ).rejects.toThrow();
  expect(requested).toEqual(ids.slice(0, 2));
});
