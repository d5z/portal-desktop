import {
  isLanguagePreference,
  localeRuntime,
  storedLanguage,
  syncDocumentLanguage,
  type LanguagePreference,
} from '../desktop/shared/i18n';

const key = 'town.language';

function applyLanguage(stored: string | null) {
  const preference = storedLanguage(stored);
  localeRuntime.adopt(
    preference === 'system' ? undefined : preference,
    navigator.languages ?? [navigator.language],
  );
}

function syncLanguage(event?: StorageEvent) {
  if (event && event.key !== key && event.key !== null) return;
  let stored = null;
  try {
    if (event && event.storageArea !== localStorage) return;
    // Another tab's queued event can predate a newer choice in this document.
    stored = localStorage.getItem(key);
  } catch {
    /* Browser storage may be blocked. */
  }
  applyLanguage(stored);
}

syncLanguage();
const stopDocumentLanguage = syncDocumentLanguage(document);

window.addEventListener('storage', syncLanguage);
if (import.meta.hot)
  import.meta.hot.dispose(() => {
    stopDocumentLanguage();
    window.removeEventListener('storage', syncLanguage);
  });

export function saveLanguage(value: LanguagePreference) {
  if (!isLanguagePreference(value)) throw new Error('Unknown language');
  localStorage.setItem(key, value);
  applyLanguage(value);
}
