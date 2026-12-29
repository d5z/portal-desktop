import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  deliveryFileReference,
  localFileReference,
  previewFileReference,
} from '../../desktop/shared/files/local';
import { localPreviewReference } from '../../desktop/renderer/shared/services/file-preview-bridge';
import { LocalFileAction } from '../../desktop/renderer/shared/components/local-file-context';
import { Markdown } from '../../desktop/renderer/shared/components/markdown';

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

describe('local text preview references', () => {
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
