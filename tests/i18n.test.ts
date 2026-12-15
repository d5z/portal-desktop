import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { expect, test } from 'vitest';
import {
  initializeLocale,
  isLanguagePreference,
  locale,
  resolveLocale,
  translator,
  type Messages,
} from '../desktop/shared/i18n';

test('explicit selections win, otherwise use the first supported language and fall back to English', () => {
  expect(resolveLocale('en', ['zh-CN'])).toBe('en');
  expect(resolveLocale('zh', ['en-US'])).toBe('zh');
  expect(resolveLocale('system', ['fr-FR', 'zh-Hans-CN', 'en-GB'])).toBe('zh');
  expect(resolveLocale('system', ['EN-GB', 'zh'])).toBe('en');
  expect(resolveLocale('system', ['zhx', 'es'])).toBe('en');
  expect(resolveLocale('system', [])).toBe('en');
  expect(isLanguagePreference('__proto__')).toBe(false);
  expect(isLanguagePreference(['zh'])).toBe(false);
});

test('translations can reorder named values without interpreting user input', () => {
  const t = translator({ item: { en: '{owner} owns {name}', zh: '{name} 属于 {owner}' } });
  const data = { name: '$& {owner}', owner: '小明' };
  const previous = locale;
  try {
    initializeLocale('zh');
    expect(t('item', data)).toBe('$& {owner} 属于 小明');
    initializeLocale('en');
    expect(t('item', data)).toBe('小明 owns $& {owner}');
  } finally {
    initializeLocale(previous);
  }
});

const catalogs = import.meta.glob<Messages>(
  [
    '../desktop/{main,renderer,shared}/locales/*.ts',
    '../desktop/renderer/shared/locales/*.ts',
    '../desktop/preload/locales.ts',
    '../web/locales.ts',
  ],
  { eager: true, import: 'messages' },
);
const clientRoots = [
  'desktop/main',
  'desktop/preload',
  'desktop/renderer',
  'desktop/shared',
  'web',
];
const placeholders = (text: string) =>
  [...new Set(Array.from(text.matchAll(/\{(\w+)\}/g), (match) => match[1]))].sort();
const han = /\p{Script=Han}/u;

for (const [file, messages] of Object.entries(catalogs)) {
  test(file + ' has matching nonempty translations and named placeholders', () => {
    const errors = [];
    for (const [key, { en, zh }] of Object.entries(messages)) {
      if (!en.trim() || !zh.trim() || /[\u200B\uFEFF]/u.test(en + zh))
        errors.push(key + ' invalid text');
      if (han.test(en) && key !== 'simplifiedChinese') errors.push(key + ' untranslated');
      if (placeholders(en).join() !== placeholders(zh).join()) errors.push(key + ' placeholders');
    }
    expect(errors).toEqual([]);
  });
}

// This check builds a TypeScript program for the whole client, including on hosted Intel Macs.
test('each translation key is referenced by client code', { timeout: 30_000 }, () => {
  const unused = new Map(
    Object.entries(catalogs).map(([file, messages]) => [
      path.resolve(import.meta.dirname, file),
      new Set(Object.keys(messages)),
    ]),
  );
  const files = clientRoots.flatMap((root) =>
    ts.sys.readDirectory(root, ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']),
  );
  const program = ts.createProgram(files, {
    noLib: true,
    noResolve: true,
    types: [],
    allowJs: true,
    jsx: ts.JsxEmit.Preserve,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
  });
  const checker = program.getTypeChecker();

  // Resolve import aliases to their defining catalog, even when two files use the same key.
  function catalog(identifier: ts.Identifier, name: 't' | 'messages') {
    const binding = checker.getSymbolAtLocation(identifier);
    if (!binding || !(binding.flags & ts.SymbolFlags.Alias)) return;
    const symbol = checker.getAliasedSymbol(binding);
    if (symbol.name !== name || !symbol.valueDeclaration) return;
    return unused.get(path.resolve(symbol.valueDeclaration.getSourceFile().fileName));
  }

  function record(keys: Set<string> | undefined, expression: ts.Expression) {
    if (!keys) return;
    if (ts.isStringLiteralLike(expression)) {
      keys.delete(expression.text);
      return;
    }
    // The inferred literal union includes both branches of a conditional key.
    const key = checker.getTypeAtLocation(expression);
    for (const value of key.isUnion() ? key.types : [key]) {
      if (value.isStringLiteral()) keys.delete(value.value);
    }
  }

  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      record(catalog(node.expression, 't'), node.arguments[0]);
    } else if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
      catalog(node.expression, 'messages')?.delete(node.name.text);
    } else if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression)) {
      record(catalog(node.expression, 'messages'), node.argumentExpression);
    }
    ts.forEachChild(node, visit);
  }
  for (const source of program.getSourceFiles()) visit(source);
  expect(
    [...unused].flatMap(([file, keys]) =>
      [...keys].map((key) => path.relative('.', file) + ' ' + key),
    ),
  ).toEqual([]);
});

test('client copy lives in feature catalogs', () => {
  const errors: string[] = [];
  // Product names, format names and literal input examples stay the same in both languages.
  const fixedLabels = new Set([
    'Beings Town',
    'Being Home',
    'Portal Desktop',
    'Town',
    'Plugin',
    'plugin',
    'Plugin ·',
    'HTTP',
    'JSON',
    'Markdown',
    'px',
    'codex-theme-v1:{…}',
    'https://…',
    'https://example.com/your-being/?token=…',
  ]);
  expect(han.test(readFileSync('desktop/renderer/chat/ui-examples.html', 'utf8'))).toBe(false);
  for (const base of clientRoots) {
    for (const name of readdirSync(base, { recursive: true, encoding: 'utf8' })) {
      if (!/\.(?:[jt]sx?|[cm]js|html|s?css)$/.test(name) || name.startsWith('.')) continue;
      const file = path.join(base, name);
      if ('../' + file.split(path.sep).join('/') in catalogs) continue;
      const text = readFileSync(file, 'utf8');
      if (/^\/\/ i18n-data: \S/.test(text)) continue;
      if (/\.(html|s?css)$/.test(file)) {
        if (han.test(text)) errors.push(file + ' contains inline copy');
        continue;
      }
      if (!han.test(text) && !file.endsWith('sx')) continue;
      const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
      // Bind the exception to one syntax node, independent of the formatter's line breaks.
      function protocolLiteral(node: ts.Node) {
        for (let part = node; !ts.isSourceFile(part) && !ts.isBlock(part); part = part.parent) {
          const leading = text.slice(part.getFullStart(), part.getStart(source));
          if (/\/\/ i18n-ignore: \S[^\n]*\s*$/.test(leading)) return true;
          if (ts.isStatement(part)) break;
        }
        return false;
      }
      function visit(node: ts.Node) {
        // Restrict non-display language data to the annotated declaration.
        if (
          ts.isVariableStatement(node) &&
          node.getFullText(source).trimStart().startsWith('// i18n-data: ')
        )
          return;
        if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node) || ts.isJsxText(node)) {
          const label =
            ts.isJsxText(node) ||
            (ts.isJsxAttribute(node.parent) &&
              /^(title|placeholder|aria-label|alt|label)$/.test(node.parent.name.getText(source)));
          if (label && /[a-z]{2}/i.test(node.text) && !fixedLabels.has(node.text.trim())) {
            errors.push(file + ' inline JSX label: ' + node.text.trim());
          }
          if (!han.test(node.text) || protocolLiteral(node)) return;
          const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line;
          errors.push(file + ':' + (line + 1) + ' inline copy');
        }
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
  }
  expect(errors).toEqual([]);
});

test('the standalone Work example has bilingual messages for its document and controls', () => {
  const html = readFileSync('plugins/work-example/index.html', 'utf8');
  const keys = new Set<string>();
  const outside = html.replace(/^\s*(\w+): (\{"en": .+\}),$/gm, (_, key, pair) => {
    const { en, zh } = JSON.parse(pair);
    expect(en?.trim()).toBeTruthy();
    expect(zh?.trim()).toBeTruthy();
    expect(placeholders(en)).toEqual(placeholders(zh));
    expect(han.test(en)).toBe(false);
    keys.add(key);
    return '';
  });
  expect(han.test(outside)).toBe(false);
  for (const match of outside.matchAll(
    /(?:data-i18n(?:-aria-label|-placeholder)?=|\bt\()["'](\w+)["']/g,
  )) {
    expect(keys.has(match[1]), match[1]).toBe(true);
  }
});
