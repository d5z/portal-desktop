import {
  isLanguagePreference,
  resolveLocale,
  type LanguagePreference,
  initializeLocale,
  localeTag,
} from '../desktop/shared/i18n';

const key = 'town.language';
export let preference: LanguagePreference = 'system';
try {
  const stored = localStorage.getItem(key);
  if (isLanguagePreference(stored)) preference = stored;
} catch {
  /* Browser storage may be blocked. */
}

initializeLocale(resolveLocale(preference, navigator.languages));
document.documentElement.lang = localeTag;

export function saveLanguage(value: LanguagePreference) {
  localStorage.setItem(key, value);
  location.reload();
}
