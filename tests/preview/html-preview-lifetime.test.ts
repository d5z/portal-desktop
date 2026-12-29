import type { WebContents } from 'electron';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { LocalFilePreviews } from '../../desktop/main/app/local-file-preview';

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'html-lifetime-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, 'index.html'), 'main');
  await writeFile(path.join(root, 'style.css'), 'body {}');
  const previews = new LocalFilePreviews(() => root);
  return {
    first: new EventEmitter() as WebContents,
    second: new EventEmitter() as WebContents,
    open: (contents: WebContents) => previews.preview('index.html', true, contents),
    status: async (preview: { url?: string }, name = '') =>
      (await previews.resource(new Request(new URL(name, preview.url!)))).status,
    previews,
  };
}

it('keeps child and in-page navigations alive and isolates explicit release by window', async () => {
  const { first, second, open, status, previews } = await fixture();
  const a = await open(first);
  const b = await open(second);
  first.emit('did-frame-navigate', {}, a.url, 200, 'OK', false);
  first.emit('did-navigate-in-page', {}, 'beings://desktop/#section', true);
  previews.release(a.id, second);
  previews.release(a.id);
  expect(await status(a)).toBe(200);
  expect(await status(a, 'style.css')).toBe(200);
  previews.release(a.id, first);
  previews.release(a.id, first);
  expect(await status(a)).toBe(404);
  expect(await status(a, 'style.css')).toBe(404);
  expect(await status(b)).toBe(200);
});

it.for(['did-navigate', 'render-process-gone', 'destroyed'])(
  'retires only the old page and its unfinished reads on %s',
  async (event) => {
    const { first, second, open, status } = await fixture();
    const a = await open(first);
    const b = await open(second);
    const late = open(first);
    const sibling = status(a, 'style.css');
    first.emit(event);
    await expect(late).rejects.toMatchObject({ name: 'AbortError' });
    expect(await sibling).toBe(404);
    expect(await status(a)).toBe(404);
    expect(await status(a, 'style.css')).toBe(404);
    expect(await status(b)).toBe(200);
    if (event === 'destroyed') return;
    const next = await open(first);
    expect(await status(next)).toBe(200);
    first.emit('did-navigate');
    expect(await status(next)).toBe(404);
    expect(await status(b)).toBe(200);
  },
);

it('bounds the cache without evicting the oldest document of another window', async () => {
  const { first, second, open, status } = await fixture();
  const other = await open(second);
  const oldest = await open(first);
  for (let i = 0; i < 30; i++) await open(first);
  const newest = await open(first);
  expect(first.listenerCount('did-navigate')).toBe(1);
  expect(await status(oldest)).toBe(404);
  expect(await status(newest)).toBe(200);
  expect(await status(other)).toBe(200);
  await expect(open(new EventEmitter() as WebContents)).rejects.toThrow();
  expect(await status(newest)).toBe(200);
  expect(await status(other)).toBe(200);
});
