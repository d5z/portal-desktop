import { createHash } from 'node:crypto';
import { link, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { LocalFilePreviews } from '../../desktop/main/app/local-file-preview';
import { previewLinkScript } from '../../desktop/main/app/html-preview';

const prefix = Buffer.from('<!doctype html><meta charset="utf-8">' + previewLinkScript);

it.for(['index.html', '成果 100%.htm'])(
  'serves the exact bytes read for each %s preview',
  async (name, { onTestFinished }) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'html-preview-'));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const previews = new LocalFilePreviews(() => root);
    const file = path.join(root, name);
    const save = async (heading: string) => {
      const bytes = Buffer.concat([Buffer.from('<h1>' + heading + '</h1>'), Buffer.from([0xff])]);
      await writeFile(file, bytes);
      const preview = await previews.preview(name, true);
      expect(preview.text).toBe(bytes.toString('utf8'));
      expect(preview.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
      return { preview, bytes };
    };
    const first = await save('A');
    // Simulate an equal-length editor save before Chromium requests the document.
    const second = await save('B');
    const read = async ({ preview, bytes }: typeof first) => {
      const response = await previews.resource(new Request(preview.url!));
      expect(response.status).toBe(200);
      expect(response.headers.get('content-security-policy')).toContain(
        'beings://preview/' + preview.id + '/',
      );
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(Buffer.from(await response.arrayBuffer())).toEqual(Buffer.concat([prefix, bytes]));
    };
    await read(first);
    await rm(file);
    await read(second);
    await read(first);
    previews.release(first.preview.id);
    expect((await previews.resource(new Request(first.preview.url!))).status).toBe(404);
    await read(second);
  },
);

it('expires old documents and keeps sibling HTML distinct from the main document', async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'html-preview-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const previews = new LocalFilePreviews(() => root);
  await writeFile(path.join(root, 'index.html'), 'main');
  await writeFile(path.join(root, 'other.html'), 'sibling');
  const first = await previews.preview('index.html');
  const sibling = new Request(new URL('other.html', first.url));
  expect(await (await previews.resource(sibling)).text()).toBe(prefix.toString() + 'sibling');
  for (let i = 0; i < 32; i++) await previews.preview('index.html');
  expect((await previews.resource(new Request(first.url!))).status).toBe(404);
  expect((await previews.resource(sibling)).status).toBe(404);
});

it('pins aliases across in-place and atomic saves and checks each link target again', async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'html-alias-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const previews = new LocalFilePreviews(() => root);
  const main = path.join(root, 'index.html');
  const hard = path.join(root, 'hard.html');
  const alias = path.join(root, 'linked');
  const upper = path.join(root, 'INDEX.html');
  await writeFile(main, 'A');
  await link(main, hard);
  await symlink(root, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const preview = await previews.preview(main, true);
  const read = async (name: string, expected: string) => {
    const response = await previews.resource(new Request(new URL(name, preview.url)));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(prefix.toString() + expected);
  };
  // Both volume policies exercise a real lookup. Never collapse two existing names.
  const sameCase = (await realpath(upper).catch(() => undefined)) === preview.path;
  if (!sameCase) await writeFile(upper, 'distinct', { flag: 'wx' });
  await writeFile(main, 'B');
  await read('hard.html', 'A');
  await read('INDEX.html', sameCase ? 'A' : 'distinct');
  await read('linked/index.html?return=1', 'A');
  await writeFile(path.join(root, 'save.tmp'), 'C');
  await rename(path.join(root, 'save.tmp'), main);
  await read('index.html', 'A');
  await read('INDEX.html', sameCase ? 'A' : 'distinct');
  await read('linked/index.html', 'A');
  await read('hard.html', 'A');
  await rm(hard);
  await writeFile(hard, 'new document');
  await read('hard.html', 'new document');
  expect((await previews.preview(main)).text).toBe('C');
});
