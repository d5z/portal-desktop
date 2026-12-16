import {
  shippedLanguages,
  isLocaleId,
  type LanguageRegistration,
  type Language,
  type Locale,
} from './languages';
export type { Language, Locale } from './languages';

export type LocaleSnapshot = {
  readonly active: Locale;
  readonly preference?: string;
  readonly locales: readonly Language[];
  readonly revision: number;
};
export type Dictionary = Readonly<Record<string, string>>;
type Translate = (key: string, params?: Record<string, unknown>) => string;

// Only extra language dictionaries cross the bridge. Built-ins are bundled in every world.
export type HostLocale = LocaleSnapshot & {
  readonly dictionaries: readonly [namespace: string, id: string, dictionary: Dictionary][];
};

function languageMap(languages: readonly Language[]) {
  return new Map(languages.map((item) => [item.id.toLowerCase(), Object.freeze(item)]));
}

export function interpolate(text: string, values?: Record<string, unknown>) {
  if (!values) return text;
  return text.replace(/\{(\w+)\}/g, (token, name) =>
    Object.hasOwn(values, name) ? String(values[name]) : token,
  );
}

/** One catalog per host scope. Storage and transport belong to its owner. */
export class LocaleRuntime {
  private inherited: readonly Language[] = shippedLanguages;
  private readonly additions = new Map<string, Language>();
  private catalog = languageMap(this.inherited);
  private host?: HostLocale;
  private readonly hostDictionaries = new Map<string, Map<string, Dictionary>>();
  private readonly dictionaries = new Map<string, Map<string, Dictionary>>();
  private readonly bound = new Map<string, Translate>();
  private readonly listeners = new Set<() => void>();
  private snapshot: LocaleSnapshot;
  private chain: readonly string[];
  private preference?: string;
  private languages: readonly string[];

  constructor(
    private readonly options: {
      preference?: string;
      languages?: readonly string[];
      save?: (id: string) => void;
      changed?: (snapshot: LocaleSnapshot) => void;
    } = {},
  ) {
    this.preference = options.preference;
    this.languages = options.languages ?? [];
    const active = this.resolve(this.preference, this.languages);
    this.snapshot = Object.freeze({
      active,
      preference: this.selected,
      locales: Object.freeze([...this.catalog.values()]),
      revision: 0,
    });
    this.chain = this.fallbackChain(active);
  }

  private get selected() {
    return this.preference && (this.language(this.preference)?.id ?? this.preference);
  }

  getSnapshot = () => this.snapshot;
  getLocale = this.getSnapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  language(id: string) {
    return this.catalog.get(id.toLowerCase());
  }

  resolve(preference: string | undefined, languages: readonly string[]): string {
    const explicit = preference && this.language(preference);
    if (explicit) return explicit.id;
    for (const tag of languages) {
      const primary = tag.toLowerCase().split('-')[0];
      const match =
        this.language(tag) ??
        this.language(primary) ??
        [...this.catalog.values()].find((item) => item.id.toLowerCase().split('-')[0] === primary);
      if (match) return match.id;
    }
    return 'en';
  }

  /** Adopt an owner's selection without writing it back. Plugin scopes retain local packs. */
  adopt(preference: string | undefined, languages = this.languages, inherited = this.inherited) {
    this.preference = preference;
    this.languages = languages;
    if (inherited !== this.inherited) {
      this.inherited = inherited;
      this.publishCatalog();
      return;
    }
    const active = this.resolve(preference, languages);
    if (active !== this.snapshot.active || this.selected !== this.snapshot.preference)
      this.publish(active);
  }

  hostState(): HostLocale {
    const dictionaries: [string, string, Dictionary][] = [];
    for (const [namespace, table] of this.dictionaries)
      for (const [id, dict] of table)
        if (this.catalog.has(id) && !shippedLanguages.some((item) => item.id.toLowerCase() === id))
          dictionaries.push([namespace, id, dict]);
    return { ...this.snapshot, dictionaries };
  }

  /** The desktop host owns selectable languages, preferences and pack lifetimes. */
  adoptHost(state: HostLocale) {
    if (this.host && state.revision <= this.host.revision) return;
    this.host = state;
    this.preference = state.preference;
    this.catalog = languageMap(state.locales);
    this.hostDictionaries.clear();
    for (const [namespace, id, dict] of state.dictionaries) {
      const table = this.hostDictionaries.get(namespace) ?? new Map<string, Dictionary>();
      table.set(id, dict);
      this.hostDictionaries.set(namespace, table);
    }
    this.publish(state.active, Object.freeze([...this.catalog.values()]));
  }

  setLocale(id: string) {
    const language = this.language(id);
    if (!language) throw new Error('Unknown language: ' + id);
    this.options.save?.(language.id);
    this.adopt(language.id);
  }

  private fallbackChain(id: string, registering?: string) {
    const chain: string[] = [];
    let next: string | undefined = id.toLowerCase();
    while (next) {
      const item = this.language(next);
      if (chain.includes(next) || (registering && (!item || registering === next)))
        throw new Error('Invalid locale fallback: ' + id);
      if (!item) break;
      chain.push(next);
      next = item.fallback?.toLowerCase();
    }
    if (!chain.includes('en')) chain.push('en');
    return Object.freeze(chain);
  }

  fallbacks() {
    return this.chain;
  }

  private publish(active: string, locales = this.snapshot.locales) {
    const previous = this.snapshot;
    this.snapshot = Object.freeze({
      active,
      preference: this.selected,
      locales,
      revision: previous.revision + 1,
    });
    if (active !== previous.active || locales !== previous.locales)
      this.chain = this.fallbackChain(active);
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch (error) {
        console.error(error);
      }
    }
    if (active !== previous.active) this.options.changed?.(this.snapshot);
  }

  private publishCatalog() {
    this.catalog = languageMap(this.inherited);
    for (const [key, language] of this.additions) this.catalog.set(key, language);
    this.publish(
      this.resolve(this.preference, this.languages),
      Object.freeze([...this.catalog.values()]),
    );
  }

  addLanguage(input: LanguageRegistration) {
    if (this.host) throw new Error('Register desktop languages in the main process');
    const key = input.id.toLowerCase();
    const fallback = input.fallback && this.language(input.fallback);
    if (!isLocaleId(key) || !input.label.trim() || this.catalog.has(key) || !fallback)
      throw new Error('Invalid language or fallback: ' + input.id);
    this.fallbackChain(fallback.id, key);
    Intl.getCanonicalLocales(input.tag ?? input.id);
    const item = Object.freeze({ ...input, fallback: fallback.id });
    this.additions.set(key, item);
    this.publishCatalog();
    return () => {
      if (this.additions.get(key) !== item) return;
      this.additions.delete(key);
      this.publishCatalog();
    };
  }

  resolveText(text: string | Dictionary): string {
    if (typeof text === 'string') return text;
    for (const id of this.chain) if (Object.hasOwn(text, id)) return text[id];
    return text.en;
  }

  register(ns: string, table: Record<string, Dictionary>): () => void;
  register(ns: string, language: string, dictionary: Dictionary): () => void;
  register(ns: string, input: string | Record<string, Dictionary>, dictionary?: Dictionary) {
    const current = this.dictionaries.get(ns) ?? new Map<string, Dictionary>();
    const entries = new Map<string, Dictionary>();
    for (const [language, data] of Object.entries(
      typeof input === 'string' ? { [input]: dictionary! } : input,
    )) {
      const key = language.toLowerCase();
      if (
        !isLocaleId(key) ||
        current.has(key) ||
        entries.has(key) ||
        !data ||
        typeof data !== 'object' ||
        Array.isArray(data) ||
        Object.values(data).some((text) => typeof text !== 'string')
      )
        throw new Error('Invalid or duplicate dictionary: ' + ns + '/' + language);
      entries.set(key, Object.freeze({ ...data }));
    }
    this.dictionaries.set(ns, current);
    for (const [key, data] of entries) current.set(key, data);
    this.publish(this.snapshot.active);
    return () => {
      if (!entries.size) return;
      for (const key of entries.keys()) current.delete(key);
      entries.clear();
      if (!current.size) this.dictionaries.delete(ns);
      this.publish(this.snapshot.active);
    };
  }

  translations(ns: string, key: string): Dictionary {
    const texts: Record<string, string> = Object.create(null);
    for (const table of [this.hostDictionaries.get(ns), this.dictionaries.get(ns)]) {
      if (!table) continue;
      for (const [id, dict] of table) if (Object.hasOwn(dict, key)) texts[id] = dict[key];
    }
    return texts;
  }

  private lookup(ns: string, key: string) {
    const local = this.dictionaries.get(ns);
    const host = this.hostDictionaries.get(ns);
    for (const id of this.chain) {
      const dict = local?.get(id);
      if (dict && Object.hasOwn(dict, key)) return dict[key];
      const inherited = host?.get(id);
      if (inherited && Object.hasOwn(inherited, key)) return inherited[key];
    }
  }

  bind(ns: string): Translate {
    let translate = this.bound.get(ns);
    if (!translate) {
      translate = (key, values) =>
        interpolate(this.lookup(ns, key) ?? this.lookup('common', key) ?? key, values);
      this.bound.set(ns, translate);
    }
    return translate;
  }
}
