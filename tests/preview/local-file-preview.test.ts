import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { workResultFileResource } from '../../desktop/shared/work/location';
import { localFileReference } from '../../desktop/shared/files/local';
import { LocalFilePreviews } from '../../desktop/main/app/local-file-preview';
import { LocalFileAction } from '../../desktop/renderer/shared/components/local-file-context';
import { LocalFileLink } from '../../desktop/renderer/shared/components/local-file-link';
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
  it('previews a Rust delivery as plain text', async () => {
    const { workspace, previews } = await fixture();
    const text = 'fn main() { println!("<code>"); }';
    await writeFile(path.join(workspace, 'subagent.rs'), text);
    const result = await previews.preview('subagent.rs');
    expect(result.text).toBe(text);
    expect(result.url).toBeUndefined();
  });
  it('reveals real paths with spaces/Unicode independently of preview size and format', async () => {
    const { workspace, previews } = await fixture();
    const showItem = vi.fn();
    const file = path.join(workspace, '奇门遁甲 demo.html');
    await writeFile(file, 'a'.repeat(2 * 1024 * 1024 + 1));
    expect(await previews.available([file])).toEqual([{ reason: 'too-large', sizeBytes: 2097153, limitBytes: 2097152 }]);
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
  it('only enables existing readable supported regular files within size limits', async () => {
    const {workspace,previews}=await fixture();
    await writeFile(path.join(workspace,'exists.html'),'<h1>Ready</h1>');
    await mkdir(path.join(workspace,'folder.html'));
    await writeFile(path.join(workspace,'.portal-connection.url'),'not-previewable');
    await writeFile(path.join(workspace,'large.txt'),'a'.repeat(2*1024*1024+1));
    await symlink(path.join(workspace,'missing.html'),path.join(workspace,'broken.html'),process.platform === 'win32' ? 'junction' : 'file');
    expect(await previews.available(['exists.html','missing.html','folder.html','.portal-connection.url','large.txt','broken.html','https://example.com/file.html'])).toEqual([true,'missing','invalid-path','unsupported',{ reason: 'too-large', sizeBytes: 2097153, limitBytes: 2097152 },'missing','invalid-path']);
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
  it('reports missing, unsupported and oversized files', async () => {
    const { workspace, previews } = await fixture();
    await expect(previews.preview('missing.html')).rejects.toThrow('不存在');
    await writeFile(path.join(workspace, 'large.txt'), 'a'.repeat(2 * 1024 * 1024 + 1));
    await expect(previews.preview('large.txt')).rejects.toThrow('过大');
    await writeFile(path.join(workspace, 'app.exe'), 'fake');
    await expect(previews.preview('app.exe')).rejects.toThrow('暂不支持');
    expect(await previews.available(['missing.html', 'large.txt', 'app.exe', 'https://example.com/a.html'])).toEqual(['missing', { reason: 'too-large', sizeBytes: 2097153, limitBytes: 2097152 }, 'unsupported', 'invalid-path']);
  });
});
