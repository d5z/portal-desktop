import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { expect, test } from 'vitest';
import { t as chatText } from '../desktop/renderer/locales/chat';
import { t as workText } from '../desktop/renderer/locales/work';
import { beingNameForCopy } from '../desktop/renderer/shared/lib/being-name';
import { t as appText } from '../desktop/renderer/locales/app';
import { isLocaleId, shippedLanguages, type Language } from '../desktop/shared/i18n/languages';
import { common as dshCommon, settingsLocale } from '../desktop/renderer/plugins/dsh/dictionaries';
import { themePresets } from '../desktop/shared/theme';
import { workStages } from '../desktop/shared/work/domain';
import { definitions } from '../desktop/renderer/town/models/views';
import { messageTimeLabel } from '../desktop/renderer/shared/lib/message-time';
import {
  LocaleRuntime,
  storedLanguage,
  syncDocumentLanguage,
  localized,
  localeRuntime,
  localeTag,
  clauseSeparator,
  listSeparator,
  initializeLocale,
  isLanguagePreference,
  locale,
  resolveLocale,
  subscribeLocale,
  translator,
  type Messages,
} from '../desktop/shared/i18n';

test('personalized prompts use the current display name or Being in both languages', () => {
  const previous = locale;
  try {
    for (const language of ['zh', 'en'] as const) {
      initializeLocale(language);
      for (const label of ['  Willow ', 'My Being', '  ', 'internal-id', undefined]) {
        const name = beingNameForCopy(label, 'internal-id');
        const expected = label === '  Willow ' ? 'Willow' : 'Being';
        expect(chatText('nextStepQueue', { name })).toBe(
          language === 'zh' ? `${expected} 稍后查看` : `${expected} will read this later`,
        );
        for (const prompt of [
          chatText('firstMessageHint', { name }),
          appText('selectContentToReadWithBeing', { name }),
          appText('allowBeingToThinkAndAct', { name }),
          workText('goalsIntro', { name }),
        ]) {
          expect(prompt).toContain(expected);
        }
      }
    }
  } finally {
    initializeLocale(previous);
  }
});

test('explicit selections win, otherwise use the first supported language and fall back to English', () => {
  expect(resolveLocale('en', ['zh-CN'])).toBe('en');
  expect(resolveLocale('zh', ['en-US'])).toBe('zh');
  expect(resolveLocale('system', ['qac-CA', 'zh-Hans-CN', 'en-GB'])).toBe('zh');
  expect(resolveLocale('system', ['EN-GB', 'zh'])).toBe('en');
  expect(resolveLocale('system', ['zhx', 'qac'])).toBe('en');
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

test('mounted views see switched labels and dates together without changing business keys', () => {
  const previous = locale;
  initializeLocale('zh');
  const seen: string[][] = [];
  const time = new Date(2026, 0, 2, 10, 30).getTime();
  const keys = Object.keys(workStages);
  const stop = subscribeLocale(() => {
    seen.push([themePresets.mist, definitions().bonfire.title, workStages.todo, messageTimeLabel(time)]);
  });
  try {
    initializeLocale('en');
    initializeLocale('en');
    initializeLocale('zh');
    stop();
    initializeLocale('en');
    expect(seen).toEqual([
      ['Morning Mist', 'Bonfire', 'To do', expect.stringContaining('January')],
      ['晨雾', '篝火', '待办', expect.stringContaining('1月')],
    ]);
    expect(Object.keys(workStages)).toEqual(keys);
  } finally {
    stop();
    initializeLocale(previous);
  }
});

// Private-use language codes leave these fixtures independent of future shipped languages.
test('late language packs refresh typed labels and the active locale tag without a reload', () => {
  const previous = locale;
  const display = localized(() => appText('displayLanguage'));
  const remove = localeRuntime.addLanguage({ id: 'qab', label: '日本語', tag: 'ja-JP', fallback: 'en' });
  try {
    expect(isLanguagePreference('qab')).toBe(true);
    expect(resolveLocale('system', ['qab-JP', 'zh-CN'])).toBe('qab');
    initializeLocale('qab');
    expect(localeTag).toBe('ja-JP');
    expect(display()).toBe('Display language');
    const release = localeRuntime.register('renderer.app', 'qab', { displayLanguage: '表示言語' });
    try {
      expect(display()).toBe('表示言語');
      expect(appText('followSystem')).toBe('Follow system');
    } finally {
      release();
    }
    expect(display()).toBe('Display language');
  } finally {
    remove();
    initializeLocale(previous);
  }
  expect(isLanguagePreference('qab')).toBe(false);
});

test('namespace bindings survive pack loading, removal and reinstallation with the stored selection', () => {
  const events: string[] = [];
  const writes: string[] = [];
  const service = new LocaleRuntime({
    languages: ['zh-Hans'], preference: 'qaa-CA',
    save: (id) => writes.push(id),
    changed: ({ active }) => events.push(active),
  });
  const translate = service.bind('fixture');
  const initial = service.getSnapshot();
  expect(initial.active).toBe('zh');
  expect(initial).toBe(service.getLocale());
  expect(translate).toBe(service.bind('fixture'));
  const snapshots: number[] = [];
  const stop = service.subscribe(() => snapshots.push(service.getSnapshot().revision));
  service.register('common', 'en', { close: 'Close' });
  service.register('fixture', {
    en: { greet: 'Hello {name}' }, qaa: { greet: 'Bonjour {name}' },
    'qaa-CA': { ok: '' },
  });
  expect(events).toEqual([]);
  expect(snapshots).toEqual([1, 2]);
  const removeFrench = service.addLanguage({ id: 'qaa', label: 'Français', fallback: 'en' });
  const canadian = { id: 'qaa-CA', label: 'Français (Canada)', fallback: 'qaa' };
  const removeCanada = service.addLanguage(canadian);
  expect(translate('greet', { name: '$& {name}' })).toBe('Bonjour $& {name}');
  expect(translate('ok')).toBe('');
  expect(translate('close')).toBe('Close');
  expect(translate('missing')).toBe('missing');
  expect(service.resolveText({ 'qaa-ca': '', en: 'Default' })).toBe('');
  expect(service.resolveText('original')).toBe('original');
  removeFrench();
  expect(translate('greet', { name: 'Sam' })).toBe('Hello Sam');
  expect(() => service.addLanguage({ id: 'qaa', label: 'Français', fallback: 'qaa-CA' })).toThrow();
  service.addLanguage({ id: 'qaa', label: 'Français', fallback: 'en' });
  removeCanada();
  service.addLanguage(canadian);
  removeCanada();
  expect(events).toEqual(['qaa-CA', 'zh', 'qaa-CA']);
  expect(writes).toEqual([]);
  stop();
  const last = service.getSnapshot();
  service.setLocale('QAA-ca');
  expect(service.getSnapshot()).toBe(last);
  service.setLocale('en');
  expect(writes).toEqual(['qaa-CA', 'en']);
  expect(snapshots.at(-1)).toBe(last.revision);
});

test('a failed selection or duplicate dictionary never commits a partial update', () => {
  const service = new LocaleRuntime({ save() { throw new Error('not saved'); } });
  const before = service.getSnapshot();
  expect(() => service.setLocale('zh')).toThrow('not saved');
  expect(() => service.setLocale('unknown')).toThrow();
  expect(() => service.addLanguage({ id: 'system', label: 'system', fallback: 'en' })).toThrow();
  expect(() => service.addLanguage({ id: 'en-x', label: 'Invalid tag', fallback: 'en' })).toThrow();
  expect(() => service.register('example', { en: { key: 'first' }, EN: { key: 'other' } })).toThrow();
  expect(service.getSnapshot()).toBe(before);
  const dispose = service.register('example', 'en', { key: 'first' });
  dispose();
  service.register('example', 'en', { key: 'second' });
  dispose();
  expect(service.bind('example')('key')).toBe('second');
});

// These calls are type-checked only. Plugin-defined namespaces stay open on a separate runtime.
function typedNamespaces() {
  const app = localeRuntime.bind('renderer.app');
  app('languageUnavailable', { id: 'test' });
  // @ts-expect-error the namespace must identify the same catalog
  translator({ wrong: { en: 'wrong', zh: 'wrong' } }, 'renderer.app');
  // @ts-expect-error unknown key
  app('languageUnavaliable');
  // @ts-expect-error parameter name must match the dictionary
  app('languageUnavailable', { code: 'test' });
  // @ts-expect-error unknown language-pack key
  localeRuntime.register('renderer.app', 'qab', { languageUnavaliable: 'missing' });
  // @ts-expect-error incomplete shipped dictionary
  localeRuntime.register('renderer.app', { en: { displayLanguage: 'x' } });
  // @ts-expect-error unregistered application namespace
  localeRuntime.bind('renderer.unknown');
  // @ts-expect-error every language contribution needs a fallback
  localeRuntime.addLanguage({ id: 'qab', label: 'Pack' });
}
void typedNamespaces;

test('a deferred choice survives bootstrap, removal, host reordering and replacement', () => {
  const selected = storedLanguage('qaa-CA');
  expect(selected).toBe('qaa-CA');
  expect(storedLanguage('../test')).toBe('system');
  expect(isLanguagePreference(selected)).toBe(false);
  const host = new LocaleRuntime({ preference: selected, languages: ['zh-CN'] });
  const window = new LocaleRuntime();
  const plugin = new LocaleRuntime();
  const local = plugin.addLanguage({ id: 'qab', label: 'Local', fallback: 'en' });
  const t = window.bind('demo');
  window.register('demo', { en: { title: 'Title' }, zh: { title: '标题' } });
  const sync = () => {
    window.adoptHost(structuredClone(host.hostState()));
    const { active, locales } = window.getSnapshot();
    plugin.adopt(plugin.getSnapshot().preference, [active], locales);
  };
  sync();
  const off = host.subscribe(sync);
  expect(window.getSnapshot()).toMatchObject({ active: 'zh', preference: selected });
  const extra = { id: selected, label: 'Pack', fallback: 'en' };
  const release = host.addLanguage(extra);
  expect(window.getSnapshot().active).toBe(selected);
  expect(plugin.getSnapshot().active).toBe(selected);
  expect(t('title')).toBe('Title');
  const dispose = host.register('demo', selected, { title: 'Translated' });
  expect(t('title')).toBe('Translated');
  expect(window.translations('demo', 'title')['qaa-ca']).toBe('Translated');
  const old = host.hostState();
  plugin.setLocale('qab');
  release();
  expect(t('title')).toBe('标题');
  expect(window.getSnapshot().preference).toBe(selected);
  expect(window.language(selected)).toBeUndefined();
  expect(plugin.getSnapshot().active).toBe('qab');
  window.adoptHost(old);
  expect(window.getSnapshot().active).toBe('zh');
  host.addLanguage(extra);
  expect(t('title')).toBe('Translated');
  expect(() => window.addLanguage({ id: 'qac', label: 'Only in window', fallback: 'en' })).toThrow();
  dispose();
  expect(t('title')).toBe('Title');
  local();
  expect(plugin.getSnapshot().active).toBe(selected);
  off();
});

test('the document language follows the effective locale even when a pack arrives late', () => {
  const previous = locale;
  const doc = { documentElement: { lang: '' } } as Document;
  const stop = syncDocumentLanguage(doc);
  const original = localeRuntime.getSnapshot();
  let remove: (() => void) | undefined;
  try {
    localeRuntime.adopt('qab', ['en-US']);
    expect(doc.documentElement.lang).toBe('en-US');
    remove = localeRuntime.addLanguage({ id: 'qab', tag: 'qab-FR', label: 'Fixture', fallback: 'zh' });
    expect(doc.documentElement.lang).toBe('qab-FR');
    expect([listSeparator, clauseSeparator]).toEqual(['、', '；']);
    remove();
    expect(doc.documentElement.lang).toBe('en-US');
    expect([listSeparator, clauseSeparator]).toEqual([', ', '; ']);
    expect(localeRuntime.getSnapshot().preference).toBe('qab');
    stop();
    initializeLocale('zh');
    expect(doc.documentElement.lang).toBe('en-US');
  } finally {
    stop();
    remove?.();
    localeRuntime.adopt(original.preference, [previous]);
  }
});

test('shipped language metadata is canonical, unique and resolves to English', () => {
  const languages = new Set(shippedLanguages.map(({ id }) => id.toLowerCase()));
  expect(languages.size).toBe(shippedLanguages.length);
  for (const item of shippedLanguages as readonly Language[]) {
    expect(isLocaleId(item.id)).toBe(true);
    expect(item.label.trim()).toBeTruthy();
    expect(Intl.getCanonicalLocales(item.tag ?? item.id)).toHaveLength(1);
    const service = new LocaleRuntime({ preference: item.id });
    expect(service.fallbacks().at(-1)).toBe('en');
    expect(service.fallbacks()[0]).toBe(item.id.toLowerCase());
    for (const id of service.fallbacks()) {
      const base = service.language(id);
      if (id !== 'en') expect(languages.has(base!.fallback!.toLowerCase())).toBe(true);
    }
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

for (const [ns, table] of Object.entries({ common: dshCommon, 'settings.locale': settingsLocale })) {
  test('DSH ' + ns + ' covers all shipped languages and placeholders', () => {
    for (const { id } of shippedLanguages) {
      expect(Object.keys(table[id]).sort()).toEqual(Object.keys(table.en).sort());
      for (const [key, text] of Object.entries<string>(table[id])) {
        expect(text.trim()).not.toBe('');
        expect(placeholders(text)).toEqual(placeholders((table.en as Record<string, string>)[key]));
      }
    }
  });
}

for (const [file, messages] of Object.entries(catalogs)) {
  test(file + ' has matching nonempty translations and named placeholders', () => {
    const errors = [];
    for (const [key, translations] of Object.entries(messages)) {
      const { en } = translations;
      for (const { id } of shippedLanguages) if (!translations[id]) errors.push(key + ' missing ' + id);
      if (han.test(en) && key !== 'simplifiedChinese') errors.push(key + ' untranslated');
      for (const [id, text] of Object.entries(translations)) {
        if (!text.trim() || /[\u200B\uFEFF]/u.test(text)) errors.push(key + ' ' + id + ' invalid text');
        if (placeholders(en).join() !== placeholders(text).join()) errors.push(key + ' ' + id + ' placeholders');
      }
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
    // Tuple-derived status keys need Array's numeric index signature.
    lib: ['lib.es5.d.ts'],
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
    'Being',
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
