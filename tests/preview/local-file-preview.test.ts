import type { WebContents } from 'electron';
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile, truncate, rename } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { workResultFileResource } from '../../desktop/shared/work/location';
import { createHash } from 'node:crypto';
import { localFileReference, localFileChunkSize } from '../../desktop/shared/files/local';
import { deliveryManifest } from '../../desktop/main/work/delivery-manifest';
import { LocalFilePreviews } from '../../desktop/main/app/local-file-preview';
import { LocalFileAction } from '../../desktop/renderer/shared/components/local-file-context';
import { LocalFileLink } from '../../desktop/renderer/shared/components/local-file-link';
import { localPreviewReference } from '../../desktop/renderer/shared/services/file-preview-bridge';
import { Markdown } from '../../desktop/renderer/shared/components/markdown';
import { normalizeHistoryRows } from '../../desktop/renderer/chat/history/history-cache';
import { stripClientMessageContext } from '../../desktop/renderer/chat/services/local-file-context';

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'being-preview-')); directories.push(root);
  const workspace = path.join(root, 'workspace'); await mkdir(workspace);
  return { root, workspace, previews: new LocalFilePreviews(() => workspace) };
}

describe('local file references', () => {
  it.each([
    ['/Users/test/页面 demo.html', '/Users/test/页面 demo.html'], ['reports/demo.html', 'reports/demo.html'],
    ['file:///Users/test/%E9%A1%B5%E9%9D%A2%20demo.html', '/Users/test/页面 demo.html'],
    ['C:\\Users\\test\\demo.html', 'C:\\Users\\test\\demo.html'], ['file:///C:/demo.html', 'C:/demo.html'],
    ['/tmp/demo.ts:12:4', '/tmp/demo.ts'], ['/tmp/demo.md#L12', '/tmp/demo.md'],
  ])('recognizes %s', (input, expected) => expect(localFileReference(input)).toBe(expected));
  it.each(['https://example.com/a.html', 'javascript:evil.html', 'data:text/html,a.html', '//host/a.html', '\\\\host\\a.html', 'file://server/a.html', '/tmp/a%00.html', 'hello', '/folder/', 'x\ny.html'])('rejects %s', input => expect(localFileReference(input)).toBeUndefined());
  it('does not decode literal percent filenames repeatedly across the bridge', () => {
    const path = localFileReference('file:///tmp/100%2525.html')!;
    expect(path).toBe('/tmp/100%25.html');
    expect(localFileReference(path)).toBe(path);
    expect(localFileReference('/tmp/demo%20page.html', true)).toBe('/tmp/demo page.html');
  });
  it('keeps Work list cards connected to the viewer when the link component reloads', async () => {
    const modulePath = '../../desktop/renderer/shared/components/local-file-link.tsx?update';
    const updated: { LocalFileLink: typeof LocalFileLink } = await import(modulePath);
    expect(updated.LocalFileLink).not.toBe(LocalFileLink);
    for (const Link of [LocalFileLink, updated.LocalFileLink]) {
      const link = createElement(Link, { path: '/workspace/report.md', listCard: { name: 'report.md' } });
      const html = renderToStaticMarkup(createElement(LocalFileAction.Provider, { value: vi.fn() }, link));
      expect(html).not.toContain('disabled');
      expect(renderToStaticMarkup(link)).toContain('disabled');
    }
  });
  it('only activates exact Work file URLs in desktop messages and waits for a click', () => {
    const base = 'beings://desktop/api/work/';
    const resource = 'results/agent_codex_report%3Aturn/files/0';
    const url = base + resource;
    expect(workResultFileResource(url)).toBe(resource);
    expect(workResultFileResource(url.replace('%3A', ':'))).toBe(resource.replace('%3A', ':'));
    for (const invalid of [
      url.replace('desktop', 'chat'), url.replace('desktop', 'desktop@other'),
      url.replace('%3A', '%2F'), url + '?view=detail', url + '/../1', url + '#fragment',
      base + 'results/read/files/0', base + 'results/report', base + 'items/report/files/0',
    ]) expect(workResultFileResource(invalid)).toBeUndefined();
    const open = vi.fn();
    const message = createElement(Markdown, { chat: true, content: `- [完整报告](${url})` });
    const html = renderToStaticMarkup(createElement(LocalFileAction.Provider, { value: open }, message));
    expect(html).toContain('class="chat-local-file-link">完整报告</button>');
    expect(html).not.toContain('href=');
    expect(open).not.toHaveBeenCalled();
    expect(renderToStaticMarkup(message)).not.toMatch(/<button|<a /);
  });
  it('resolves inline paths inside an archived report only against its own delivery', () => {
    const message = createElement(Markdown, {
      content: '`../data.csv` [unlisted](/workspace/current.txt) `missing.csv`',
      fileLinks: new Map([['../data.csv', 'beings://desktop/api/work/results/report/files/1']]),
    });
    const html = renderToStaticMarkup(createElement(LocalFileAction.Provider, { value: vi.fn() }, message));
    expect(html).toContain('class="chat-local-file-link">../data.csv</button>');
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).toContain('unlisted');
    expect(html).toContain('missing.csv');
  });
  it('renders one local card per path per reply and keeps repeated labels inline', () => {
    const render = (content: string) => renderToStaticMarkup(createElement(LocalFileAction.Provider,
      { value: vi.fn() }, createElement(Markdown, { chat: true, content })));
    const first = '[清单](C:/north/note.txt)';
    const cards = (html: string) => html.match(/chat-local-file-card/g) ?? [];
    expect(cards(render(first))).toHaveLength(1);
    const repeated = render(first + '\n\n[再次查看](C:/north/note.txt)');
    expect(cards(repeated)).toHaveLength(1);
    expect(repeated).toContain('再次查看');
    expect(cards(render(first + '\n\n[另一份](C:/south/note.txt)'))).toHaveLength(2);
    const receipt = { seq: 42, role: 'assistant', content: first };
    const history = normalizeHistoryRows([receipt, receipt]);
    expect(history).toHaveLength(1);
    expect(cards(render(history[0].content))).toHaveLength(1);
    const snapshot = 'beings://desktop/api/work/results/agent_codex_report%3A';
    const mixed = render(first + '\n\n[note.txt](' + snapshot + 'v1/files/0)\n\n[note.txt](' + snapshot + 'v2/files/0)');
    expect(cards(mixed)).toHaveLength(1);
    expect(mixed.match(/class="chat-local-file-link">note.txt/g)).toHaveLength(2);
  });
  it('only activates checksum links belonging to a Work manifest', () => {
    const content = '[校验](SHA256SUMS) `SHA256SUMS` [另一个](MD5SUMS)';
    const render = (fileLinks?: Map<string, string>) => renderToStaticMarkup(
      createElement(LocalFileAction.Provider, { value: vi.fn() },
        createElement(Markdown, { content, fileLinks })),
    );
    expect(render()).not.toMatch(/<button|data-local-file/);
    const url = 'beings://desktop/api/work/results/report/files/1';
    expect(localPreviewReference('SHA256SUMS')).toBeUndefined();
    expect(localPreviewReference('SHA256SUMS', 'https://example.com/')).toBeUndefined();
    expect(localPreviewReference('SHA256SUMS', url)).toBe('SHA256SUMS');
    const html = render(new Map([['SHA256SUMS', url]]));
    expect(html.match(/<button/g)).toHaveLength(2);
    expect(html).not.toContain('另一个</button>');
  });
  it('keeps Markdown escapes independent of an adjacent Windows link', () => {
    const summary = String.raw`本轮交付：[报告](report\(x\).md)、[附件](C:\out\file.txt)`;
    expect(deliveryManifest(summary).references).toEqual(['report(x).md', String.raw`C:\out\file.txt`]);
  });
  it.each([
    [String.raw`[目标](docs/report\(rev\).md)、[附件](C:\out\file.txt)`, 'docs/report(rev).md'],
    [String.raw`[目标](docs/report\(.md)、[附件](C:\out\file.txt)`, 'docs/report(.md'],
    [String.raw`[目标](<C:\交付 空间\out\.hidden\(rev)\报告 100%.txt> "打开")`, 'C:/交付 空间/out/.hidden/(rev)/报告 100%.txt'],
    [String.raw`[目标](C:\资料\out\(rev)\中文%20报告%2520.txt)`, 'C:/资料/out/(rev)/中文 报告%20.txt'],
    [String.raw`[目标](out\.hidden\_报告.txt)`, 'out/.hidden/_报告.txt'],
    [String.raw`[目标](out\.hidden/report.txt)`, 'out/.hidden/report.txt'],
    [String.raw`[目标](<C:/Task/out\_rev/report.txt>)`, 'C:/Task/out/_rev/report.txt'],
    [String.raw`[目标](<file:///C:/Task/out\_rev/report.txt>)`, 'C:/Task/out/_rev/report.txt'],
    [String.raw`[目标](<file:///tmp/out\_rev/report.txt>)`, '/tmp/out/_rev/report.txt'],
    [String.raw`[目标](out\_rev/report.txt)`, 'out/_rev/report.txt'],
    ['[目标][ref]\n\n[ref]: <C:/Task/out\\_rev/report.txt>', 'C:/Task/out/_rev/report.txt'],
    ['[目标][ref]\n\n[ref]: <C:\\资料\\out\\.hidden\\报告 100%.txt>', 'C:/资料/out/.hidden/报告 100%.txt'],
    [String.raw`[目标](docs/report\(rev\).md)`, 'docs/report(rev).md'],
    [String.raw`[目标](C:/Task/report\(rev\).md)`, 'C:/Task/report(rev).md'],
    [String.raw`[目标](file:///C:/Task/report\(rev\).md)`, 'C:/Task/report(rev).md'],
    [String.raw`[目标](file:///tmp/report\(rev\).md)`, '/tmp/report(rev).md'],
  ])('activates the exact snapshot for %s', (content, key) => {
    const url = 'beings://desktop/api/work/results/report/files/0';
    const render = (path: string) => renderToStaticMarkup(createElement(LocalFileAction.Provider, { value: vi.fn() },
      createElement(Markdown, { content, fileLinks: new Map([[path, url]]) })));
    expect(render(key)).toContain('class="chat-local-file-link">目标</button>');
    expect(render(key.replace(/\/(?=[.(_])/g, '').replace(/report\((?:rev\))?/, 'report'))).not.toContain('<button');
  });
  it('keeps paths inert until the host confirms availability, preserving ordinary web links', () => {
    const markdown = createElement(Markdown, { chat: true, content: '[预览](</tmp/页面 demo.html>) 和 `/tmp/report.md` [网络](https://example.com/a.html)' });
    const html = renderToStaticMarkup(createElement(LocalFileAction.Provider, { value: () => {} }, markdown));
    expect(html).not.toContain('data-local-file');
    expect(html).toContain('页面 demo.html');
    expect(html).toContain('/tmp/report.md');
    expect(html.match(/<code>/g)).toHaveLength(1);
    expect(html).toContain('href="https://example.com/a.html"');
    expect(renderToStaticMarkup(markdown)).not.toContain('data-local-file');
  });
  it('strips legacy preview instructions from history without altering ordinary messages', () => {
    const wire = '把页面改成蓝色\n\n[客户端本地文件预览]\n旧版客户端说明\n[/客户端本地文件预览]';
    expect(stripClientMessageContext(wire)).toBe('把页面改成蓝色');
    expect(stripClientMessageContext('普通消息')).toBe('普通消息');
  });
});

describe('local preview capabilities', () => {
  it('previews and reveals a Work checksum as text without guessing extensionless chat files', async () => {
    const { workspace, previews } = await fixture();
    const file = path.join(workspace, 'SHA256SUMS');
    const text = 'a'.repeat(64) + '  report.md\n';
    await writeFile(file, text);
    expect(localFileReference(file)).toBeUndefined();
    expect(await previews.available([file, path.join(workspace, 'README')])).toEqual([true, 'missing']);
    expect(await previews.preview(file)).toMatchObject({ text, name: 'SHA256SUMS' });
    const showItem = vi.fn();
    expect(await previews.reveal(file, showItem)).toEqual({ ok: true });
    expect(showItem).toHaveBeenCalledWith(await realpath(file));
  });
  it('previews a Rust delivery as plain text', async () => {
    const { workspace, previews } = await fixture();
    const text = 'fn main() { println!("<code>"); }';
    await writeFile(path.join(workspace, 'subagent.rs'), text);
    const result = await previews.preview('subagent.rs');
    expect(result.text).toBe(text);
    expect(result.url).toBeUndefined();
  });
  it('reads code, config, dotfiles, extensionless files and unknown text as inert source', async () => {
    const { workspace, previews } = await fixture();
    const text = '<script>shouldNotRun()</script>\n一行文本🙂';
    const names = [
      'main.go', 'App.vue', 'Main.java', 'lib.cpp', 'run.ps1', 'script.mjs', 'theme.scss',
      'Cargo.toml', 'project.ini', 'data.jsonl', 'events.ndjson', 'cells.tsv', 'review.diff',
      'README', 'LICENSE', 'Makefile', 'Dockerfile', '.gitignore', '.editorconfig',
      '.env.example', '自定义', 'demo.custom-文本', 'metadata.UNKNOWN_format',
    ];
    for (const name of names) {
      await writeFile(path.join(workspace, name), text);
      const file = await previews.preview(name);
      expect(file.text, name).toBe(text);
      expect(file.url).toBeUndefined();
      expect(file.mime).toBeUndefined();
    }
    expect(await previews.available(names)).toEqual(names.map(() => true));
    await writeFile(path.join(workspace, 'empty.lock'), '');
    expect((await previews.preview('empty.lock')).text).toBe('');
  });
  it('rejects binary content on open and keeps credential names out of the text fallback', async () => {
    const { workspace, previews } = await fixture();
    const protectedNames = ['.portal-connection.url', 'connection.dpapi', '.portal-launch-nonce', '.env.local', 'portal.toml', 'desktop-portal.toml', 'home-portal-test.toml'];
    for (const name of protectedNames) await writeFile(path.join(workspace, name), 'fixture');
    await symlink(path.join(workspace, protectedNames[0]), path.join(workspace, 'alias.toml'), 'file');
    for (const name of [...protectedNames, 'alias.toml', './alias.toml:1']) {
      expect(await previews.available([name])).toEqual(['unsupported']);
      await expect(previews.preview(name)).rejects.toMatchObject({code: 'UNSUPPORTED'});
    }
    for (const [name, bytes] of [
      ['raw.unknown', Buffer.from([0xff, 0xa0, 0x88])],
      ['fake.txt', Buffer.from('header\0payload')],
      ['blob.dat', Buffer.alloc(localFileChunkSize + 1)],
      ['sample.pem', Buffer.from('-----BEGIN PRIVATE KEY-----')],
    ] as const) {
      await writeFile(path.join(workspace, name), bytes);
      expect(await previews.available([name])).toEqual([true]);
      await expect(previews.preview(name)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    }
  });
  it('decodes BOM text and never misclassifies a character split by the probe', async () => {
    const { workspace, previews } = await fixture();
    const content = '标题\n中文🙂';
    for (const [name, bytes] of [
      ['notes.ps1', Buffer.from('\ufeff' + content, 'utf16le')],
      ['notes.be', Buffer.from('\ufeff' + content, 'utf16le').swap16()],
      ['notes.custom', Buffer.from('\ufeff' + content)],
    ] as const) {
      await writeFile(path.join(workspace, name), bytes);
      expect((await previews.preview(name)).text).toBe(content);
    }
    const split = 'a'.repeat(8191) + '界';
    await writeFile(path.join(workspace, 'probe.data'), split);
    expect((await previews.preview('probe.data')).text).toBe(split);
    const bytes = Buffer.from('\ufeff' + 'a'.repeat(localFileChunkSize) + content, 'utf16le');
    await writeFile(path.join(workspace, 'large.ps1'), bytes);
    const preview = await previews.preview('large.ps1', true);
    expect(preview).toMatchObject({
      chunkedSize: bytes.length, encoding: 'utf-16le',
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
    expect(preview.text).toBeUndefined();
    expect(Buffer.from(await previews.chunk(preview.id, bytes.length - content.length * 2, content.length * 2)).toString('utf16le')).toBe(content);
    previews.release(preview.id);
  });
  it('reveals real paths with spaces/Unicode independently of preview size and format', async () => {
    const { workspace, previews } = await fixture();
    const showItem = vi.fn();
    const file = path.join(workspace, '奇门遁甲 demo.html');
    await writeFile(file, 'a'.repeat(2 * 1024 * 1024 + 1));
    expect(await previews.available([file])).toEqual([true]);
    expect(await previews.reveal(pathToFileURL(file).href, showItem)).toEqual({ ok: true });
    expect(showItem).toHaveBeenLastCalledWith(await realpath(file));
    await writeFile(path.join(workspace, 'config.toml'), '');
    expect(await previews.reveal('config.toml', showItem)).toEqual({ ok: true });
    await rm(file);
    showItem.mockClear();
    expect(await previews.reveal(file, showItem)).toEqual({ ok: false, reason: 'missing' });
    expect(await previews.reveal('https://example.com/page.html', showItem)).toEqual({ ok: false, reason: 'invalid-path' });
    expect(showItem).not.toHaveBeenCalled();
    await expect(previews.reveal('config.toml', () => { throw new Error('OS failure'); })).rejects.toThrow('OS failure');
  });
  it('only enables existing readable supported regular files regardless of size', async () => {
    const {workspace,previews}=await fixture();
    await writeFile(path.join(workspace,'exists.html'),'<h1>Ready</h1>');
    await mkdir(path.join(workspace,'folder.html'));
    await writeFile(path.join(workspace,'.portal-connection.url'),'not-previewable');
    await writeFile(path.join(workspace,'large.txt'),'a'.repeat(2*1024*1024+1));
    await symlink(path.join(workspace,'missing.html'),path.join(workspace,'broken.html'),process.platform === 'win32' ? 'junction' : 'file');
    expect(await previews.available(['exists.html','missing.html','folder.html','.portal-connection.url','large.txt','broken.html','https://example.com/file.html'])).toEqual([true,'missing','invalid-path','unsupported',true,'missing','invalid-path']);
    await rm(path.join(workspace,'exists.html'));
    expect(await previews.available(['exists.html'])).toEqual(['missing']);
    await writeFile(path.join(workspace,'exists.html'),'New file');
    expect(await previews.available(['exists.html'])).toEqual([true]);
    await expect(previews.available(Array(65).fill('exists.html'))).rejects.toThrow();
  });
  it('reads real local files and the latest edits without downloading or executing them', async () => {
    const { workspace, previews } = await fixture();
    const file = path.join(workspace, '页面 demo.html'); await writeFile(file, '<h1>First</h1>');
    const first = await previews.preview(pathToFileURL(file).href);
    expect(first.text).toBe('<h1>First</h1>'); expect(first.path).toBe(await realpath(file));
    const response = await previews.resource(new Request(first.url!));
    expect(response.status).toBe(200); expect(await response.text()).toContain(first.text);
    expect(response.headers.get('Content-Security-Policy')).toContain('sandbox allow-scripts');
    await writeFile(file, '<h1>Second</h1>');
    expect((await previews.preview('页面 demo.html')).text).toBe('<h1>Second</h1>');
    previews.release(first.id);
    expect((await previews.resource(new Request(first.url!))).status).toBe(404);
  });
  it('permits sibling assets but rejects traversal, symlink escapes and unrelated file types', async () => {
    const { root, workspace, previews } = await fixture();
    await writeFile(path.join(workspace, 'index.html'), '<h1>Preview</h1>');
    await writeFile(path.join(workspace, 'style.css'), 'body{color:red}');
    await writeFile(path.join(workspace, 'private.json'), '{"secret":true}');
    const outside = path.join(root, 'outside');
    await mkdir(outside);
    await writeFile(path.join(outside, 'outside.html'), 'outside');
    await symlink(outside, path.join(workspace, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
    const file = await previews.preview('index.html'); const base = file.url!.slice(0, file.url!.lastIndexOf('/') + 1);
    expect((await previews.resource(new Request(base + 'style.css'))).status).toBe(200);
    for (const name of ['..%2Foutside/outside.html', 'escape/outside.html', 'private.json']) expect((await previews.resource(new Request(base + name))).status).toBe(403);
    expect((await previews.resource(new Request(base + 'index.html', { method: 'POST' }))).status).toBe(405);
    expect((await previews.resource(new Request('beings://preview/unknown/index.html'))).status).toBe(404);
  });
  it('reports missing and unsupported files but offers large text by range', async () => {
    const { workspace, previews } = await fixture();
    await expect(previews.preview('missing.html')).rejects.toThrow('不存在');
    await writeFile(path.join(workspace, 'large.txt'), 'a'.repeat(2 * 1024 * 1024 + 1));
    const preview = await previews.preview('large.txt');
    expect(preview.text).toBeUndefined();
    expect(preview.chunkedSize).toBe(2 * 1024 * 1024 + 1);
    previews.release(preview.id);
    await writeFile(path.join(workspace, 'app.exe'), 'fake');
    await expect(previews.preview('app.exe')).rejects.toThrow('暂不支持');
    await writeFile(path.join(workspace, 'app.constructor'), 'fake');
    await expect(previews.preview('app.constructor')).rejects.toThrow('暂不支持');
    expect(await previews.available(['missing.html', 'large.txt', 'app.exe', 'https://example.com/a.html'])).toEqual(['missing', true, 'unsupported', 'invalid-path']);
  });
});

describe('on-demand local file reads', () => {
  it('reads a sparse binary above 128 MiB by capability, enforcing page ownership and range bounds', async () => {
    const { workspace, previews } = await fixture();
    const pathName = path.join(workspace, 'data.pdf');
    await writeFile(pathName, '%PDF-');
    const size = 129 * 1024 * 1024;
    await truncate(pathName, size);
    const owner = new EventEmitter() as WebContents;
    const other = new EventEmitter() as WebContents;
    expect(await previews.available([pathName])).toEqual([true]);
    const { id, bytes, chunkedSize } = await previews.preview(pathName, false, owner);
    expect(bytes).toBeUndefined();
    expect(chunkedSize).toBe(size);
    await expect(previews.chunk(id, 0, 1, other)).rejects.toThrow();
    previews.release(id, other);
    for (const [offset, length] of [
      [0, localFileChunkSize + 1],
      [-1, 1],
      [0, 0],
      [1.5, 1],
      [size + 1, 1],
      [0, Infinity],
    ])
      await expect(previews.chunk(id, offset, length, owner)).rejects.toThrow();
    expect(Buffer.from(await previews.chunk(id, 0, 5, owner)).toString()).toBe('%PDF-');
    expect(await previews.chunk(id, size - 1, 64, owner)).toEqual(new Uint8Array(1));
    expect(
      (await previews.resource(new Request('beings://preview/' + id + '/data.pdf'))).status,
    ).toBe(404);
    previews.release(id, owner);
    await expect(previews.chunk(id, 0, 1, owner)).rejects.toThrow();
  });

  it('defers full verification until a digest is requested and cancels it on release', async () => {
    const { workspace, previews } = await fixture();
    const bytes = Buffer.alloc(localFileChunkSize * 3 + 1, 9);
    await writeFile(path.join(workspace, 'report.txt'), bytes);
    const owner = new EventEmitter() as WebContents;
    const file = await previews.preview('report.txt', 'inline', owner);
    expect(file.sha256).toBeUndefined();
    await expect(previews.digest(file.id, new EventEmitter() as WebContents)).rejects.toThrow();
    expect(await previews.digest(file.id, owner)).toBe(
      createHash('sha256').update(bytes).digest('hex'),
    );
    const pending = previews.digest(file.id, owner);
    previews.release(file.id, owner);
    await expect(pending).rejects.toThrow();
    await expect(previews.digest(file.id, owner)).rejects.toThrow();
  });

  it('streams a complete HTML entry with its digest and oversized sibling without exposing arbitrary paths', async () => {
    const { workspace, previews } = await fixture();
    const html = '<!--' + '汉'.repeat(1024 * 1024) + '--><h1>END</h1>';
    await writeFile(path.join(workspace, 'page.html'), html);
    const css = path.join(workspace, 'style.css');
    await writeFile(css, 'body {}');
    await truncate(css, 21 * 1024 * 1024);
    const file = await previews.preview('page.html', true);
    expect(file.sha256).toBe(createHash('sha256').update(html).digest('hex'));
    expect(file.text).toBeUndefined();
    const response = await previews.resource(new Request(file.url!));
    expect((await response.text()).endsWith(html)).toBe(true);
    const style = await previews.resource(new Request(new URL('style.css', file.url)));
    expect(style.status).toBe(200);
    const reader = style.body!.getReader();
    expect((await reader.read()).value?.length).toBe(localFileChunkSize);
    await reader.cancel();
    const stream = (await previews.resource(new Request(file.url!))).body!.getReader();
    await stream.read();
    previews.release(file.id);
    await expect(async () => {
      while (!(await stream.read()).done) {
        /* drain outstanding bytes */
      }
    }).rejects.toThrow();
  });

  it('pins the file handle across path replacements and rejects edits between chunks', async () => {
    const { workspace, previews } = await fixture();
    const target = path.join(workspace, 'report.log');
    const original = 'a'.repeat(localFileChunkSize) + 'tail';
    await writeFile(target, original);
    const file = await previews.preview(target);
    const moved = path.join(workspace, 'moved.log');
    await rename(target, moved);
    await writeFile(target, 'replacement');
    expect(Buffer.from(await previews.chunk(file.id, localFileChunkSize, 4)).toString()).toBe(
      'tail',
    );
    await writeFile(moved, 'changed');
    await expect(previews.chunk(file.id, 0, 5)).rejects.toThrow();
    await expect(previews.chunk(file.id, 0, 5)).rejects.toThrow();
    expect((await previews.preview(target)).text).toBe('replacement');
  });

  it('restricts a streamed image to its own bytes and revokes it on main-frame navigation', async () => {
    const { workspace, previews } = await fixture();
    const owner = new EventEmitter() as WebContents;
    await writeFile(path.join(workspace, 'photo.png'), Buffer.alloc(localFileChunkSize + 8, 1));
    await writeFile(path.join(workspace, 'sibling.css'), 'body {}');
    const file = await previews.preview('photo.png', false, owner);
    expect((await previews.resource(new Request(new URL('sibling.css', file.url)))).status).toBe(
      403,
    );
    const body = await previews.resource(new Request(file.url!));
    expect(body.headers.get('content-type')).toBe('image/png');
    expect((await body.arrayBuffer()).byteLength).toBe(localFileChunkSize + 8);
    owner.emit('did-navigate');
    expect((await previews.resource(new Request(file.url!))).status).toBe(404);
  });
});
