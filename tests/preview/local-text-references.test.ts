import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  deliveryFileReference,
  localFileReference,
  previewFileReference,
} from '../../desktop/shared/files/local';
import { localPreviewReference } from '../../desktop/renderer/shared/services/file-preview-bridge';
import { LocalFileAction } from '../../desktop/renderer/shared/components/local-file-context';
import { Markdown, WorkResultFiles } from '../../desktop/renderer/shared/components/markdown';

const snapshot = 'beings://desktop/api/work/results/report/files/1';

function markdown(content: string, fileLinks?: Map<string, string>) {
  return renderToStaticMarkup(
    createElement(
      LocalFileAction.Provider,
      { value: vi.fn() },
      createElement(Markdown, { chat: true, content, fileLinks, onPlace: vi.fn() }),
    ),
  );
}

function deliveryMarkdown(props: ComponentProps<typeof Markdown>) {
  // A matching delivery lets the server renderer show a card without a live host.
  const fileForLink = vi.fn((source: string) => ({
    source,
    path: '/archive' + source,
    name: source.split('/').at(-1)!,
  }));
  const html = renderToStaticMarkup(
    createElement(
      WorkResultFiles.Provider,
      { value: { fileForLink, snapshotForSource: vi.fn() } },
      createElement(
        LocalFileAction.Provider,
        { value: vi.fn() },
        createElement(Markdown, { chat: true, onPlace: vi.fn(), ...props }),
      ),
    ),
  );
  return { html, fileForLink };
}

describe('local text preview references', () => {
  it('checks a single fenced file path without linking its Work directory as a task', () => {
    const work = 'work_123e4567-e89b-42d3-a456-426614174000';
    const cn = `/Users/test/portal-desktop-api.meetbeing.cn Workspace/Work/${work}/报告 100%25.txt`;
    const pre = `/Users/test/PRE Being Workspace/Work/${work}/report.md`;
    const windows = String.raw`C:\Users\test\Being Workspace\报告.txt`;
    const checksum = `/archive/${work}/SHA256SUMS`;
    const content = [
      `~~~text\n${cn}\n~~~`,
      `~~~\n${pre}\n~~~`,
      `~~~plaintext\n${windows}\n~~~`,
      `~~~txt\n${checksum}\n~~~`,
      `~~~text\n${cn}\n~~~`,
    ].join('\n\n');
    const { html, fileForLink } = deliveryMarkdown({ content });
    expect(fileForLink.mock.calls).toEqual([
      [cn],
      [pre],
      [windows.replaceAll('\\', '/')],
      [checksum],
    ]);
    expect(html).not.toContain('data-work-task');
    expect(html.match(/chat-local-file-card/g)).toHaveLength(4);
    expect(html.match(/rich-code-block/g)).toHaveLength(1);
    expect(markdown(`~~~txt\n${checksum}\n~~~`)).not.toMatch(/data-work-task|chat-local-file/);
  });

  it('does not flash a task action while a path or its closing fence is arriving', () => {
    const work = 'work_123e4567-e89b-42d3-a456-426614174000';
    for (const tail of ['', '/', '/note.txt\n~~', '/note.txt\n~~~']) {
      const content = `~~~text\n/tmp/${work}${tail}`;
      const { html, fileForLink } = deliveryMarkdown({ content, streaming: true });
      expect(html).toContain('rich-code-block');
      expect(html).not.toContain('data-work-task');
      expect(fileForLink).not.toHaveBeenCalled();
    }
    expect(markdown(`~~~text\n${work}\n~~~`)).toContain(`data-work-task="${work}"`);
  });

  it('prefers explicit links to the same file without resolving parent directories', () => {
    const content = [
      '~~~text\nC:\\out\\report.md\n~~~',
      '[Windows](C:/out/report.md)',
      '~~~text\n/tmp/./note.txt\n~~~',
      '[Note](/tmp/note.txt)',
      '~~~text\n/tmp/link/../note.txt\n~~~',
    ].join('\n\n');
    const { html } = deliveryMarkdown({ content });
    expect(html.match(/chat-local-file-card/g)).toHaveLength(3);
    expect(html.match(/rich-code-block/g)).toHaveLength(2);
  });

  it('keeps ordinary code and restricted views out of live file lookup', () => {
    const path = '/tmp/report.txt';
    const fence = `~~~text\n${path}\n~~~`;
    for (const props of [
      { content: `~~~bash\n${path}\n~~~` },
      { content: `~~~text\ncat ${path}\n~~~` },
      { content: `~~~text\n${path}:42:5\n~~~` },
      { content: `~~~text\n${path}#L42\n~~~` },
      { content: `~~~\n${path}\n/tmp/other.txt\n~~~` },
      { content: `~~~text\n${path}` },
      { content: '~~~text\nhttps://example.org/report.txt\n~~~' },
      { content: '~~~text\nreport.txt\n~~~' },
      { content: fence, streaming: true },
      { content: fence, fileLinks: new Map() },
      { content: fence, inlineFileLinks: true },
      { content: fence, previewMarkdownCode: false },
    ]) {
      const { html, fileForLink } = deliveryMarkdown(props);
      expect(html).toContain('rich-code-block');
      expect(fileForLink).not.toHaveBeenCalled();
    }
  });

  it('keeps Town navigation separate from extensionless file links', () => {
    const html = markdown(
      '[卷轴](/api/scrolls/note) [公告](/api/announcements/news) [种子](/seeds/abc) [说明](./README)',
    );
    expect(html.match(/chat-place-link/g)).toHaveLength(3);
    expect(html.match(/chat-local-file-card/g)).toHaveLength(1);
  });

  it('recognizes conventional names, dotfiles, extended suffixes and explicit paths', () => {
    for (const path of [
      'README',
      'docs/LICENSE-MIT',
      'Makefile',
      'Dockerfile',
      'BUILD',
      'Justfile',
      '.gitignore',
      '.editorconfig',
      '.dockerignore',
      '.bash_profile',
      'src/main.c++',
      'query.graphql-schema',
      'report.custom_format_version_1',
      '清单.数据',
      './run',
      '../scripts/start',
      '~/notes/记录',
      '/tmp/a note',
      'C:\\src\\build',
    ]) {
      expect(localFileReference(path)).toBe(path);
      expect(localPreviewReference(path)).toBe(path);
    }
    expect(localFileReference('./Makefile:14:3')).toBe('./Makefile');
    expect(localFileReference('file:///tmp/%E6%B5%8B%E8%AF%95#L12')).toBe('/tmp/测试');
  });

  it('reserves arbitrary extensionless names for explicit preview targets', () => {
    for (const value of ['notes', 'scripts/start', 'feature/new-ui', 'git diff', 'a / b'])
      expect(localFileReference(value)).toBeUndefined();
    expect(previewFileReference('notes')).toBe('notes');
    expect(localPreviewReference('scripts/start')).toBe('scripts/start');
    expect(localPreviewReference('notes', snapshot)).toBe('notes');
    expect(localPreviewReference('notes', 'https://example.org')).toBeUndefined();
    expect(
      markdown('[配置](scripts/start) [说明](README) [忽略](.gitignore)').match(
        /chat-local-file-card/g,
      ),
    ).toHaveLength(3);
    expect(markdown('`notes` `git diff` `feature/new-ui`')).not.toContain('chat-local-file');
  });

  it('rejects directories, fragments, remote shares and encoded non-file schemes', () => {
    for (const path of [
      '.',
      '..',
      'src/',
      'dir/.',
      '/tmp/..',
      '#docs',
      '//host/path',
      'file://host/name',
      'https%3A%2F%2Fhost%2Fnotes.txt',
      'data%3Atext/plain,notes',
      '%2F%2Fhost%2Fshare',
      '%20%5C%2Fhost%2Fshare',
      '%20https%3A%2F%2Fhost',
      '%5C%5Chost%5Cshare',
      'a%00b',
      'a%0Ab',
      'beings://desktop/not-a-work-file',
    ]) {
      expect(previewFileReference(path, true)).toBeUndefined();
      expect(localFileReference(path, true)).toBeUndefined();
    }
    expect(markdown('[network](https://example.org/README)')).toContain(
      'href="https://example.org/README"',
    );
  });

  it('does not expand archive inputs or allow archived reports to read live files', () => {
    for (const name of ['README', '.env', 'scripts/start', 'foo.c++'])
      expect(deliveryFileReference(name)).toBeUndefined();
    expect(localFileReference('/tmp/SHA256SUMS')).toBeUndefined();
    expect(localPreviewReference('SHA256SUMS')).toBeUndefined();
    expect(localPreviewReference('SHA256SUMS', snapshot)).toBe('SHA256SUMS');
    const links = new Map([['notes', snapshot]]);
    const html = markdown('[一](notes) `notes` [二](README) `.gitignore`', links);
    expect(html.match(/<button/g)).toHaveLength(2);
    expect(html).not.toContain('chat-local-file-card');
  });
});
