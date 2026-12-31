import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { TownKeyring } from '../../desktop/main/town/keyring';
import type { SecretStorage } from '../../desktop/main/app/settings';

export const fixtureOwner = {
  environment: 'pre',
  accountId: 'owner',
  endpoint: 'https://heart.test/fixture',
} as const;
export function fixtureKeyring() {
  const records = new Map<string, Buffer>();
  const keyring: TownKeyring = (account) => ({
    async getSecret() {
      const saved = records.get(account);
      return saved ? Array.from(saved) : null;
    },
    async setSecret(data) {
      records.set(account, Buffer.from(data));
    },
  });
  return { records, keyring };
}

export function writeLegacy(
  directory: string,
  storage: SecretStorage,
  token: string,
  beingId = '',
  display?: string,
) {
  return writeFile(
    path.join(directory, 'town-credential.json'),
    JSON.stringify({
      credential: storage.encryptString(token).toString('base64'),
      beingId,
      display,
    }),
  );
}
