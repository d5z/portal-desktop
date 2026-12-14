export type Locale = 'en' | 'zh';
export type LanguagePreference = Locale | 'system';

export function isLanguagePreference(value: unknown): value is LanguagePreference {
  return value === 'en' || value === 'zh' || value === 'system';
}

export function resolveLocale(
  preference: LanguagePreference,
  languages: readonly string[],
): Locale {
  if (preference !== 'system') return preference;
  for (const language of languages) {
    const id = language.split('-')[0].toLowerCase();
    if (id === 'zh' || id === 'en') return id;
  }
  return 'en';
}

// One language per document/process, including labels and formatters constructed
// at module scope. The shell passes the resolved language to isolated renderers.
function initialLocale(): Locale {
  if (typeof process !== 'undefined') {
    if (process.type === 'renderer') return process.argv.includes('--town-locale=en') ? 'en' : 'zh';
    return process.env.TOWN_LOCALE === 'en' ? 'en' : 'zh';
  }
  if (typeof window !== 'undefined') {
    const host = window.beings ?? window.beingsPluginWindow ?? window.homeViewer;
    if (host?.locale) return host.locale;
  }
  return typeof document !== 'undefined' && document.documentElement.lang === 'en-US' ? 'en' : 'zh';
}

export let locale: Locale;
export let localeTag: 'zh-CN' | 'en-US';
export let listSeparator: string;

// Entry points call this before application modules evaluate. Preferences changed
// while running apply on the next launch, so active tasks and drafts stay intact.
export function initializeLocale(language: Locale) {
  locale = language;
  localeTag = language === 'zh' ? 'zh-CN' : 'en-US';
  listSeparator = language === 'zh' ? '、' : ', ';
}

initializeLocale(initialLocale());

export type Messages = Record<string, Record<Locale, string>>;

// A model example can contain literal JSON. Only named slots are arguments.
type Slots<Text extends string> = Text extends `${string}{${infer Name}}${infer Tail}`
  ? (Name extends `${string}:${string}` ? never : Name) | Slots<Tail>
  : never;
type Arguments<Text extends string> = [Slots<Text>] extends [never]
  ? []
  : [values: Record<Slots<Text>, unknown>];

export function translator<const Catalog extends Messages>(messages: Catalog) {
  return <Key extends keyof Catalog & string>(
    key: Key,
    ...args: Arguments<Catalog[Key]['en']>
  ): string => {
    const text = messages[key][locale];
    const values: Record<string, unknown> | undefined = args[0];
    if (!values) return text;
    return text.replace(/\{(\w+)\}/g, (token, name) =>
      Object.hasOwn(values, name) ? String(values[name]) : token,
    );
  };
}
