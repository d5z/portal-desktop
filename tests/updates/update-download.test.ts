import { afterEach, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { downloadUpdateFile, stageInstaller } from '../../desktop/main/updates/manual-installer';

const roots: string[] = [];
const temporary = async () => { const root = await mkdtemp(path.join(os.tmpdir(), 'portal-download-')); roots.push(root); return root; };
afterEach(async () => {
  for (const root of roots.splice(0)) {
    expect(path.dirname(path.resolve(root))).toBe(path.resolve(os.tmpdir()));
    await rm(root, { recursive: true, force: true });
  }
});

it('reports streamed bytes before completion and verifies the same bytes written to disk', async () => {
  const root = await temporary(), file = path.join(root, 'asset');
  const progress: { received: number; total?: number }[] = [];
  const fetcher = (async () => new Response(new ReadableStream({ start(controller) {
    controller.enqueue(Buffer.from('ab')); controller.enqueue(Buffer.from('cdef')); controller.close();
  } }), { headers: { 'Content-Length': '6' } })) as typeof fetch;
  const digest = await downloadUpdateFile('https://fixture/asset', file, 6, fetcher,
    (received, total) => progress.push({ received, total }));
  expect(progress).toContainEqual({ received: 2, total: 6 });
  expect(progress.at(-1)).toEqual({ received: 6, total: 6 });
  expect(await readFile(file, 'utf8')).toBe('abcdef');
  expect(digest).toBe(createHash('sha256').update('abcdef').digest('hex'));
});

it('uses the advertised asset size when Content-Length is missing', async () => {
  const progress: { received: number; total?: number }[] = [];
  await downloadUpdateFile('https://fixture/asset', path.join(await temporary(), 'asset'), 3,
    (async () => new Response('abc')) as typeof fetch,
    (received, total) => progress.push({ received, total }));
  expect(progress.at(-1)).toEqual({ received: 3, total: 3 });
});

it('cancels a stalled response body instead of waiting for its next chunk', async () => {
  const abort = new AbortController();
  let cancelled = false;
  const result = downloadUpdateFile('https://fixture/asset', path.join(await temporary(), 'asset'), 100,
    (async () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(Buffer.from('abc')); },
      cancel() { cancelled = true; },
    }))) as typeof fetch,
    received => { if (received === 3) abort.abort(); }, abort.signal);
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  expect(cancelled).toBe(true);
});

it.skipIf(process.platform !== 'win32')('cleans cancelled staging and never produces a ready installer', async () => {
  const root = await temporary(), abort = new AbortController();
  const payload = Buffer.from('partial download');
  const artifact = { downloadUrl: 'https://fixture/download', size: payload.length, sha256: createHash('sha256').update(payload).digest('hex') };
  const phases: string[] = [];
  const fetcher = async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(payload); } }));
  await expect(stageInstaller(root, '9.8.7', artifact, process.execPath, fetcher, {
    signal: abort.signal, onProgress: progress => {
      phases.push(progress.phase);
      if (progress.received) abort.abort();
    },
  })).rejects.toMatchObject({ name: 'AbortError' });
  expect(phases).toContain('downloading');
  expect(phases).not.toContain('preparing');
  expect(await readdir(path.join(root, 'client-updates'))).toEqual([]);
});

it.skipIf(process.platform !== 'win32')('does not prepare an installer after a checksum mismatch', async () => {
  const root = await temporary(), phases: string[] = [];
  const artifact = { downloadUrl: 'https://fixture/download', size: 7, sha256: '0'.repeat(64) };
  const fetcher = async () => new Response('corrupt');
  await expect(stageInstaller(root, '9.8.7', artifact, process.execPath, fetcher,
    { onProgress: progress => { phases.push(progress.phase); } })).rejects.toThrow('校验失败');
  expect(phases).toContain('verifying');
  expect(phases).not.toContain('preparing');
  expect(await readdir(path.join(root, 'client-updates'))).toEqual([]);
});

it.each([2, 4])('rejects a size mismatch even without Content-Length (expected %i)', async size => {
  const phases: string[] = [];
  await expect(downloadUpdateFile('https://fixture/download', path.join(await temporary(), 'asset'), size,
    async () => new Response('abc'), () => phases.push('downloading'), undefined,
    () => phases.push('verifying'))).rejects.toThrow('校验失败');
  expect(phases.at(-1)).toBe('verifying');
});

it('follows a 302 without credentials and requests a fresh redirect on retry', async () => {
  const calls: string[] = [];
  let attempt = 0;
  const server = createServer((request, response) => {
    calls.push(request.url!);
    if (request.headers.authorization || request.headers.cookie) return response.writeHead(401).end();
    if (request.url === '/download') return response.writeHead(302, { Location: '/object/' + ++attempt }).end();
    if (request.url === '/object/1') return response.writeHead(403).end();
    response.end('abc');
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture address');
    const file = path.join(await temporary(), 'asset');
    const url = `http://127.0.0.1:${address.port}/download`;
    await expect(downloadUpdateFile(url, file, 3, fetch)).rejects.toThrow('下载失败');
    expect(await downloadUpdateFile(url, file, 3, fetch)).toBe(createHash('sha256').update('abc').digest('hex'));
    expect(calls).toEqual(['/download', '/object/1', '/download', '/object/2']);
  } finally {
    server.close();
  }
});

it('keeps signed redirect parameters out of network errors', async () => {
  for (const phase of ['request', 'body']) {
    const error = new Error('https://fixture/object?signature=private');
    const result = downloadUpdateFile('https://fixture/download', path.join(await temporary(), 'asset'), 3, async () => {
      if (phase === 'request') throw error;
      return new Response(new ReadableStream({ start(controller) { controller.error(error); } }));
    });
    await expect(result).rejects.toThrow('下载失败');
    await expect(result).rejects.not.toThrow('signature');
  }
});
