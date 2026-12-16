import { isLocaleId, type ShippedLocale } from './i18n/languages';
import { LocaleRuntime, interpolate, type Dictionary, type Locale } from './i18n/runtime';

export {
  LocaleRuntime,
  type Language,
  type Locale,
  type LocaleSnapshot,
  type HostLocale,
} from './i18n/runtime';
export type LanguagePreference = Locale | 'system';

// Each Electron world and Web document owns a runtime, with the same shipped catalog.
const runtime = new LocaleRuntime();

// Feature catalogs augment this interface locally. Plugin scopes can bind their own dynamic names.
export interface LocaleNamespaceMap {}
type Namespace = keyof LocaleNamespaceMap;
type Key<N extends Namespace> = keyof LocaleNamespaceMap[N] & string;
type TypedLocale = Omit<LocaleRuntime, 'register' | 'bind' | 'translations'> & {
  register<N extends Namespace>(
    ns: N,
    table: Record<ShippedLocale, Record<Key<NoInfer<N>>, string>>,
  ): () => void;
  register<N extends Namespace>(
    ns: N,
    language: string,
    dictionary: Partial<Record<Key<NoInfer<N>>, string>>,
  ): () => void;
  bind<N extends Namespace>(
    ns: N,
  ): <K extends Key<N>>(
    key: K,
    ...args: Arguments<
      LocaleNamespaceMap[N][K] extends { en: infer Text extends string } ? Text : never
    >
  ) => string;
  translations<N extends Namespace>(ns: N, key: Key<NoInfer<N>>): Dictionary;
};
export const localeRuntime: TypedLocale = runtime;

// A saved choice can precede its language pack. New writes require a currently registered id.
export function storedLanguage(value: unknown): LanguagePreference {
  return isLocaleId(value) ? value : 'system';
}

export function isLanguagePreference(value: unknown): value is LanguagePreference {
  return (
    typeof value === 'string' && (value === 'system' || localeRuntime.language(value)?.id === value)
  );
}

export function resolveLocale(
  preference: LanguagePreference,
  languages: readonly string[],
): Locale {
  return localeRuntime.resolve(preference === 'system' ? undefined : preference, languages);
}

function initialLocale(): Locale {
  if (typeof process !== 'undefined') {
    const id =
      process.type === 'renderer'
        ? process.argv
            .find((arg) => arg.startsWith('--town-locale='))
            ?.slice('--town-locale='.length)
        : process.env.TOWN_LOCALE;
    return id || 'zh';
  }
  if (typeof window !== 'undefined') {
    const host = window.beings ?? window.beingsPluginWindow ?? window.homeViewer;
    if (host?.locale) return host.locale;
  }
  const tag = typeof document !== 'undefined' && document.documentElement.lang;
  return tag ? localeRuntime.resolve(undefined, [tag]) : 'zh';
}

export let locale: Locale;
export let localeTag: string;
export let listSeparator: string;
export let clauseSeparator: string;

export const subscribeLocale = localeRuntime.subscribe;
export const getLocale = () => localeRuntime.getSnapshot().active;

function syncLocale() {
  locale = getLocale();
  const language = localeRuntime.language(locale)!;
  localeTag = language.tag ?? language.id;
  const formats = localeRuntime.fallbacks().map((id) => localeRuntime.language(id)!);
  listSeparator = formats.find((item) => item.separator)?.separator ?? ', ';
  clauseSeparator = formats.find((item) => item.clauseSeparator)?.clauseSeparator ?? '; ';
}
localeRuntime.adopt(initialLocale());
syncLocale();
subscribeLocale(syncLocale);

export function syncDocumentLanguage(doc: Document) {
  const update = () => {
    if (doc.documentElement.lang !== localeTag) doc.documentElement.lang = localeTag;
  };
  update();
  return subscribeLocale(update);
}

export function initializeLocale(language: Locale) {
  localeRuntime.adopt(language);
}

// Keep protocol keys enumerable and stable while reading each label in the active language.
export function localizedLabels<Key extends string>(read: Record<Key, () => string>) {
  const labels = {} as Readonly<Record<Key, string>>;
  for (const key in read) Object.defineProperty(labels, key, { enumerable: true, get: read[key] });
  return labels;
}

// Late dictionary registrations also invalidate labels for the current language.
export function localized<T>(build: () => T) {
  let revision = -1;
  let value: T;
  return () => {
    const snapshot = localeRuntime.getSnapshot();
    if (revision !== snapshot.revision) {
      value = build();
      revision = snapshot.revision;
    }
    return value;
  };
}

export type Messages = Record<string, Record<ShippedLocale, string> & Record<string, string>>;

// A model example can contain literal JSON. Only named slots are arguments.
type Slots<Text extends string> = Text extends `${string}{${infer Name}}${infer Tail}`
  ? (Name extends `${string}:${string}` ? never : Name) | Slots<Tail>
  : never;
type Arguments<Text extends string> = [Slots<Text>] extends [never]
  ? []
  : [values: Record<Slots<Text>, unknown>];

export function translator<const Catalog extends Messages>(
  messages: Catalog,
  namespace?: { [N in Namespace]: Catalog extends LocaleNamespaceMap[N] ? N : never }[Namespace],
) {
  if (namespace) {
    const table: Record<string, Record<string, string>> = Object.create(null);
    for (const [key, texts] of Object.entries(messages)) {
      for (const [id, text] of Object.entries(texts))
        (table[id] ??= Object.create(null))[key] = text;
    }
    runtime.register(namespace, table);
  }
  const translate = namespace && runtime.bind(namespace);
  return <Key extends keyof Catalog & string>(
    key: Key,
    ...args: Arguments<Catalog[Key]['en']>
  ): string =>
    translate
      ? translate(key, args[0])
      : interpolate(localeRuntime.resolveText(messages[key]), args[0]);
}
