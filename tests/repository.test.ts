import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { marked } from 'marked';
import { expect, test } from 'vitest';
import { scripts } from '../package.json';

const guides = [
  ...readdirSync('.').filter(name => name.endsWith('.md')),
  ...readdirSync('docs').filter(name => name.endsWith('.md')).map(name => 'docs/' + name),
  'plugins/sdk/README.md', 'plugins/DSH-COMPATIBILITY.md', 'web/README.md',
];

test('local links in contributor and developer guides resolve from the document', () => {
  const missing: string[] = [];
  for (const file of guides) {
    marked.walkTokens(marked.lexer(readFileSync(file, 'utf8')), token => {
      if (token.type !== 'link' && token.type !== 'image') return;
      const [target] = token.href.split(/[?#]/);
      if (!target || /^(?:[a-z]+:|\/\/)/i.test(target)) return;
      if (!existsSync(path.resolve(path.dirname(file), decodeURIComponent(target)))) {
        missing.push(file + ' -> ' + token.href);
      }
    });
  }
  expect(missing).toEqual([]);
});

test('documented commands, CI and test runners reference current scripts and test files', () => {
  const files = [
    ...guides, 'package.json', 'scripts/test-all.mjs', 'scripts/test-windows-upgrade.ps1',
    ...readdirSync('.github/workflows').filter(name => /\.ya?ml$/.test(name)).map(name => '.github/workflows/' + name),
  ];
  const missing: string[] = [];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    // test-all passes pnpm commands as argument arrays.
    for (const [, name] of text.matchAll(/(?:\bpnpm run |\['run', ')([\w:-]+)/g)) {
      if (!Object.hasOwn(scripts, name)) missing.push(file + ' -> pnpm run ' + name);
    }
    for (const [entry] of text.matchAll(/\btests\/[\w/-]+(?:\.test\.ts|\.mjs)\b/g)) {
      if (!existsSync(entry)) missing.push(file + ' -> ' + entry);
    }
  }
  expect(missing).toEqual([]);
});
