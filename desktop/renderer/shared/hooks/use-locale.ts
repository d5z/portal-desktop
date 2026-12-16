import { useSyncExternalStore } from 'react';
import { localeRuntime } from '../../../shared/i18n';

// Memoized subtrees also need to update when their props remain unchanged.
export function useLocale() {
  return useSyncExternalStore(
    localeRuntime.subscribe,
    localeRuntime.getSnapshot,
    localeRuntime.getSnapshot,
  );
}
