import { fixtureKeyring, writeLegacy } from './credential-store';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { TownCredentials, type TownCredentialScope } from '../../desktop/main/town/credentials';
const { keyring, records } = fixtureKeyring();

const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from('v1:' + value).reverse(),
  decryptString: (value: Buffer) => value.reverse().toString().slice(3),
};
const scope: TownCredentialScope = {
  environment: 'pre',
  accountId: 'fixture-account',
  endpoint: 'https://heart.test/heart-name',
};
const token = 'fixture-town-client-token';
let directory: string;

beforeEach(async () => {
  records.clear();
  directory = await mkdtemp(path.join(os.tmpdir(), 'town-credentials-'));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

it('isolates pairings by environment, account and Being, including manual tokens', async () => {
  const credentials = new TownCredentials(directory, storage, scope, keyring);
  await credentials.save(token, 't_Willow', 'Willow');
  const others: TownCredentialScope[] = [
    { ...scope, environment: 'dev' },
    { ...scope, accountId: 'second-account' },
    { ...scope, endpoint: 'https://heart.test/second-being' },
  ];
  for (const [index, other] of others.entries()) {
    const next = new TownCredentials(directory, storage, other, keyring);
    await next.load();
    expect(next.token).toBe('');
    await next.save(token + index);
  }
  expect(await readdir(directory)).toEqual([]);
  expect(records.size).toBe(4);
  for (const [file, sealed] of records) {
    expect(file).not.toContain(scope.accountId);
    const data = sealed.toString();
    expect(data).not.toContain(scope.accountId);
    expect(data).not.toContain(token);
  }
  const reopened = new TownCredentials(directory, storage, scope, keyring);
  await reopened.load();
  expect(reopened).toMatchObject({ token, beingId: 't_Willow', display: 'Willow' });
  await credentials.clear();
  await reopened.load();
  expect(reopened).toMatchObject({ token: '', beingId: '', display: '' });
  for (const [index, other] of others.entries()) {
    const next = new TownCredentials(directory, storage, other, keyring);
    await next.load();
    expect(next).toMatchObject({ token: token + index, beingId: '', display: '' });
  }
});

it.each(['t_Willow', ''])(
  'moves an owned legacy pairing exactly once with Town ID "%s"',
  async (beingId) => {
    await writeLegacy(directory, storage, token, beingId);
    const file = path.join(directory, 'town-credential.json');
    const bytes = await readFile(file);
    const other = new TownCredentials(
      directory,
      storage,
      { ...scope, accountId: 'another' },
      keyring,
    );
    await other.load();
    expect(other.token).toBe('');
    expect(await readFile(file)).toEqual(bytes);

    const owner = new TownCredentials(directory, storage, scope, keyring);
    await TownCredentials.migrateLegacy(directory, scope);
    await owner.load();
    expect(owner).toMatchObject({ token, beingId });
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
    const [migrated] = await readdir(directory);
    expect(await readFile(path.join(directory, migrated))).toEqual(bytes);
    expect(records.size).toBe(1);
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
  const owner = new TownCredentials(directory, storage, scope, keyring);
  await writeLegacy(directory, storage, '');
  await TownCredentials.migrateLegacy(directory, scope);
  expect(await owner.load()).toBeUndefined();
  expect(owner.token).toBe('');
  expect(records.size).toBe(1);
  const [name] = await readdir(directory);
  await rm(path.join(directory, name));
  await writeLegacy(directory, storage, token);
  await TownCredentials.migrateLegacy(directory, scope);
  await owner.load();
  expect(owner.token).toBe('');
  expect(await readdir(directory)).not.toContain('town-credential.json');
});

it('retries an upgrade after unlocking only against the original encrypted connection', async () => {
  await writeLegacy(directory, storage, token, 't_Willow');
  await TownCredentials.migrateLegacy(directory, undefined, 'first-profile');
  const otherScope = { ...scope, accountId: 'replacement' };
  await TownCredentials.migrateLegacy(directory, otherScope, 'changed-profile');
  const other = new TownCredentials(directory, storage, otherScope, keyring);
  await other.load();
  expect(other.token).toBe('');
  await TownCredentials.migrateLegacy(directory, scope, 'first-profile');
  const original = new TownCredentials(directory, storage, scope, keyring);
  await original.load();
  expect(original.token).toBe(token);
});

it('isolates unassigned backups across upgrades and later account changes', async () => {
  const originals: string[] = [];
  for (const value of [token, token + '-second']) {
    await writeLegacy(directory, storage, value);
    originals.push(await readFile(path.join(directory, 'town-credential.json'), 'utf8'));
    await TownCredentials.migrateLegacy(directory);
  }
  await TownCredentials.migrateLegacy(directory, scope);
  const next = new TownCredentials(directory, storage, scope, keyring);
  await next.load();
  expect(next.token).toBe('');
  const backups = await readdir(directory);
  expect(backups).toHaveLength(2);
  const copies = await Promise.all(
    backups.map((file) => readFile(path.join(directory, file), 'utf8')),
  );
  expect(copies.sort()).toEqual(originals.sort());
});

it('preserves the legacy bytes and ignores file changes after the first successful import', async () => {
  await writeLegacy(directory, storage, token, 't_Willow');
  await TownCredentials.migrateLegacy(directory, scope);
  const [name] = await readdir(directory);
  const file = path.join(directory, name);
  const before = await readFile(file);
  const original = new TownCredentials(directory, storage, scope, keyring);
  await original.load();
  expect(await readFile(file)).toEqual(before);
  await writeFile(file, JSON.stringify({ credential: 'unrelated-service-grant' }));
  const reopened = new TownCredentials(directory, storage, scope, keyring);
  await reopened.load();
  expect(reopened).toMatchObject({ token, beingId: 't_Willow' });
  await reopened.clear();
  await writeFile(file, before);
  await original.load();
  expect(original.token).toBe('');
});

it('never falls back to a file when the keyring failed, and does not publish a failed migration', async () => {
  await writeLegacy(directory, storage, token);
  await TownCredentials.migrateLegacy(directory, scope);
  const [name] = await readdir(directory);
  const file = path.join(directory, name);
  const before = await readFile(file);
  const locked = () => {
    throw Object.assign(new Error('locked'), { code: 'ENOENT' });
  };
  for (const fail of [{ getSecret: locked }, { setSecret: locked }]) {
    const credentials = new TownCredentials(directory, storage, scope, (id) => ({
      ...keyring(id),
      ...fail,
    }));
    await expect(credentials.load()).rejects.toThrow();
    expect(credentials.token).toBe('');
    expect(records.size).toBe(0);
    expect(await readFile(file)).toEqual(before);
  }
});

it('offers re-pairing for unreadable legacy data only when encryption works', async () => {
  await writeLegacy(directory, storage, 'invalid');
  await TownCredentials.migrateLegacy(directory, scope);
  const [name] = await readdir(directory);
  const file = path.join(directory, name);
  const before = await readFile(file);
  const locked = { ...storage, isEncryptionAvailable: () => false };
  await expect(new TownCredentials(directory, locked, scope, keyring).load()).rejects.toThrow();
  const credentials = new TownCredentials(directory, storage, scope, keyring);
  expect(await credentials.load()).toBeTruthy();
  expect(credentials.token).toBe('');
  expect(records.size).toBe(0);
  expect(await readFile(file)).toEqual(before);
  await credentials.save(token, 't_Willow');
  const reopened = new TownCredentials(directory, storage, scope, keyring);
  expect(await reopened.load()).toBeUndefined();
  expect(reopened.token).toBe(token);
  expect(await readFile(file)).toEqual(before);
});

it('stops using the token after unpair even when the legacy file cannot be removed', async () => {
  const failures: unknown[] = [];
  await writeLegacy(directory, storage, token);
  await TownCredentials.migrateLegacy(directory, scope);
  const credentials = new TownCredentials(directory, storage, scope, keyring, error => failures.push(error));
  await credentials.load();
  expect(credentials.token).toBe(token);
  const [name] = await readdir(directory);
  const file = path.join(directory, name);
  await rm(file);
  await mkdir(file);
  await credentials.clear();
  expect(failures).toHaveLength(1);
  expect(credentials.token).toBe('');
  const reopened = new TownCredentials(directory, storage, scope, keyring);
  await reopened.load();
  expect(reopened.token).toBe('');
});

it('rejects a pairing record copied from a different owner', async () => {
  await new TownCredentials(directory, storage, scope, keyring).save(token);
  const [account] = records.keys();
  const other = new TownCredentials(directory, storage, { ...scope, accountId: 'other' }, () =>
    keyring(account),
  );
  await expect(other.load()).rejects.toThrow();
  expect(other.token).toBe('');
});
