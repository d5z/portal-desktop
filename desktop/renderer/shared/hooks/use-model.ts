import { useSyncExternalStore } from 'react';
import type { Store } from '../models/store';

const noSubscription = () => () => {};
const noVersion = () => -1;

export function useModel<T extends Store | undefined>(model: T): T {
  useSyncExternalStore(model?.subscribe ?? noSubscription, model?.getVersion ?? noVersion);
  return model;
}
