import type { AsyncEntry } from '@napi-rs/keyring';
import { nativeResource } from '../app/resources';

export type TownKeyring = (account: string) => Pick<AsyncEntry, 'getSecret' | 'setSecret'>;

export const townKeyring: TownKeyring = (account) => {
  const { AsyncEntry } = require(
    nativeResource('town-keyring', 'keyring.node'),
  ) as typeof import('@napi-rs/keyring');
  return new AsyncEntry('town.beings.desktop.pairing', account, {
    linux: { store: 'secret-service' },
  });
};
