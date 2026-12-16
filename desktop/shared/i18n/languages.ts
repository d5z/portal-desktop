export type Locale = string;
export type Language = {
  readonly id: Locale;
  readonly label: string;
  readonly fallback?: Locale;
  readonly tag?: string;
  readonly separator?: string;
  readonly clauseSeparator?: string;
};
export type LanguageRegistration = Language & { readonly fallback: Locale };

// i18n-data: Language names are displayed in their own language.
export const shippedLanguages = [
  {
    id: 'zh',
    label: '简体中文',
    tag: 'zh-CN',
    separator: '、',
    clauseSeparator: '；',
    fallback: 'en',
  },
  { id: 'en', label: 'English', tag: 'en-US' },
] as const satisfies readonly Language[];

export type ShippedLocale = (typeof shippedLanguages)[number]['id'];

export function isLocaleId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i.test(value) &&
    value.toLowerCase() !== 'system'
  );
}
