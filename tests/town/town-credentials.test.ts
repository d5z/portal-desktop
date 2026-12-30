import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { TownCredentials, type TownCredentialScope } from '../../desktop/main/town/credentials';

const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from(value).reverse(),
  decryptString: (value: Buffer) => value.reverse().toString(),
};
const scope: TownCredentialScope = {
  environment: 'pre',
  accountId: 'fixture-account',
  endpoint: 'https://heart.test/heart-name',
};
const token = 'fixture-town-client-token';
let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'town-credentials-'));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

it('isolates pairings by environment, account and Being, including manual tokens', async () => {
  const credentials = new TownCredentials(directory, storage, scope);
  await credentials.save(token, 't_Willow', 'Willow');
  const others: TownCredentialScope[] = [
    { ...scope, environment: 'dev' },
    { ...scope, accountId: 'second-account' },
    { ...scope, endpoint: 'https://heart.test/second-being' },
  ];
  for (const [index, other] of others.entries()) {
    const next = new TownCredentials(directory, storage, other);
    await next.load();
    expect(next.token).toBe('');
    await next.save(token + index);
  }
  const files = await readdir(directory);
  expect(files).toHaveLength(4);
  for (const file of files) {
    expect(file).not.toContain(scope.accountId);
    const data = await readFile(path.join(directory, file), 'utf8');
    expect(data).not.toContain(scope.accountId);
    expect(data).not.toContain(token);
  }
  const reopened = new TownCredentials(directory, storage, scope);
  await reopened.load();
  expect(reopened).toMatchObject({ token, beingId: 't_Willow', display: 'Willow' });
  await credentials.clear();
  await reopened.load();
  expect(reopened).toMatchObject({ token: '', beingId: '', display: '' });
  for (const [index, other] of others.entries()) {
    const next = new TownCredentials(directory, storage, other);
    await next.load();
    expect(next).toMatchObject({ token: token + index, beingId: '', display: '' });
  }
});

it.each(['t_Willow', ''])(
  'moves an owned legacy pairing exactly once with Town ID "%s"',
  async (beingId) => {
    const legacy = new TownCredentials(directory, storage);
    await legacy.save(token, beingId);
    const file = path.join(directory, 'town-credential.json');
    const bytes = await readFile(file);
    const other = new TownCredentials(directory, storage, { ...scope, accountId: 'another' });
    await other.load();
    expect(other.token).toBe('');
    expect(await readFile(file)).toEqual(bytes);

    const owner = new TownCredentials(directory, storage, scope);
    await TownCredentials.migrateLegacy(directory, scope);
    await owner.load();
    expect(owner).toMatchObject({ token, beingId });
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
    const [migrated] = await readdir(directory);
    expect(await readFile(path.join(directory, migrated))).toEqual(bytes);
    await TownCredentials.migrateLegacy(directory, { ...scope, accountId: 'another' });
    await other.load();
    expect(other.token).toBe('');
    await owner.clear();
    await TownCredentials.migrateLegacy(directory, scope);
    await owner.load();
    expect(owner.token).toBe('');
  },
);

it('preserves an unpaired state over a stale legacy pairing', async () => {
  const legacy = new TownCredentials(directory, storage);
  const owner = new TownCredentials(directory, storage, scope);
  await legacy.save('');
  await TownCredentials.migrateLegacy(directory, scope);
  await owner.load();
  expect(owner.token).toBe('');
  await legacy.save(token);
  await TownCredentials.migrateLegacy(directory, scope);
  await owner.load();
  expect(owner.token).toBe('');
  await legacy.load();
  expect(legacy.token).toBe('');
});

it('retries an upgrade after unlocking only against the original encrypted connection', async () => {
  await new TownCredentials(directory, storage).save(token, 't_Willow');
  await TownCredentials.migrateLegacy(directory, undefined, 'first-profile');
  const otherScope = { ...scope, accountId: 'replacement' };
  await TownCredentials.migrateLegacy(directory, otherScope, 'changed-profile');
  const other = new TownCredentials(directory, storage, otherScope);
  await other.load();
  expect(other.token).toBe('');
  await TownCredentials.migrateLegacy(directory, scope, 'first-profile');
  const original = new TownCredentials(directory, storage, scope);
  await original.load();
  expect(original.token).toBe(token);
});

it('isolates unassigned backups across upgrades and later account changes', async () => {
  const legacy = new TownCredentials(directory, storage);
  const originals: string[] = [];
  for (const value of [token, token + '-second']) {
    await legacy.save(value);
    originals.push(await readFile(path.join(directory, 'town-credential.json'), 'utf8'));
    await TownCredentials.migrateLegacy(directory);
  }
  await TownCredentials.migrateLegacy(directory, scope);
  const next = new TownCredentials(directory, storage, scope);
  await next.load();
  expect(next.token).toBe('');
  const backups = await readdir(directory);
  expect(backups).toHaveLength(2);
  const copies = await Promise.all(
    backups.map((file) => readFile(path.join(directory, file), 'utf8')),
  );
  expect(copies.sort()).toEqual(originals.sort());
});
