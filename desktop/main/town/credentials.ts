import { t } from '../../shared/locales/town';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import type { ENVIRONMENT } from '../../shared/environment';
import type { TownKeyring } from './keyring';
import type { SecretStorage } from '../app/settings';
import { normalizeTownDisplay, validTownIdentity } from '../../shared/town/identity';

export interface TownCredentialScope {
  environment: typeof ENVIRONMENT;
  accountId: string;
  endpoint: string;
}

type LegacyOwner = Omit<TownCredentialScope, 'environment'> & { environment?: typeof ENVIRONMENT };
const tokenPattern = /^[a-zA-Z0-9._~-]{16,2048}$/;

function credentialFile(directory: string, scope?: LegacyOwner) {
  if (!scope) return path.join(directory, 'town-credential.json');
  const key = createHash('sha256')
    .update(JSON.stringify([scope.environment ?? 'legacy', scope.accountId, scope.endpoint]))
    .digest('hex');
  return path.join(directory, `town-credential-${key}.json`);
}

async function moveLegacy(directory: string, source: string, target?: string) {
  if (!existsSync(source)) return;
  const destination =
    target && !existsSync(target)
      ? target
      : path.join(directory, `town-credential-unassigned-${randomUUID()}.json`);
  await rename(source, destination);
}

export class TownCredentials {
  token = '';
  beingId = '';
  display = '';
  private readonly file: string;
  private readonly pending?: string;
  private readonly account: string;
  constructor(
    private directory: string,
    private storage: SecretStorage,
    scope: TownCredentialScope,
    private keyring: TownKeyring,
    private reportCleanupError?: (error: unknown) => void,
  ) {
    this.file = credentialFile(directory, scope);
    this.account = createHash('sha256').update(this.file).digest('hex');
    if (scope.accountId)
      this.pending = credentialFile(directory, {
        accountId: scope.accountId,
        endpoint: scope.endpoint,
      });
  }
  // Run before any scoped writes. Only the original desktop binding can establish ownership.
  static async migrateLegacy(directory: string, scope?: LegacyOwner, connectionDigest?: string) {
    // If the key store was locked at upgrade, retry only with the very same
    // connection.json. A replacement connection cannot claim this pairing.
    const pending =
      connectionDigest && path.join(directory, `town-credential-pending-${connectionDigest}.json`);
    const target = scope && credentialFile(directory, scope);
    if (target && pending) await moveLegacy(directory, pending, target);
    await moveLegacy(directory, credentialFile(directory), target ?? pending);
  }
  async load() {
    try {
      const entry = this.keyring(this.account);
      const sealed = await entry.getSecret();
      if (sealed !== null) {
        // Preserve an explicit unpair even if an older client restores its file.
        if (sealed.length === 1 && sealed[0] === 0) {
          this.token = this.beingId = this.display = '';
          return;
        }
        const data = JSON.parse(this.storage.decryptString(Buffer.from(sealed)));
        if (
          data.account !== this.account ||
          typeof data.token !== 'string' ||
          !tokenPattern.test(data.token)
        )
          throw new Error();
        this.token = data.token;
        this.beingId = validTownIdentity(data.beingId) ? data.beingId : '';
        this.display = this.beingId ? normalizeTownDisplay(data.display) : '';
        return;
      }

      // Only import an existing encrypted pairing. A locked keyring must never
      // select an older file, and a failed import leaves the original intact.
      if (this.pending) await moveLegacy(this.directory, this.pending, this.file);
      const raw = await readFile(this.file, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      if (raw === null) {
        this.token = this.beingId = this.display = '';
        return;
      }
      let token: string;
      let data: { credential: string; beingId?: unknown; display?: string };
      try {
        data = JSON.parse(raw);
        if (typeof data?.credential !== 'string' || !data.credential) throw new Error();
        token = this.storage.decryptString(Buffer.from(data.credential, 'base64'));
        if (token && !tokenPattern.test(token)) throw new Error();
      } catch {
        // A locked store can also reject a valid legacy record. Only offer a
        // fresh pairing when the current encryption backend works end to end.
        const probe = 'town-pairing-check';
        if (
          !this.storage.isEncryptionAvailable() ||
          this.storage.decryptString(this.storage.encryptString(probe)) !== probe
        )
          throw new Error();
        this.token = this.beingId = this.display = '';
        return t('legacyPairingUnreadable');
      }
      if (token === '') {
        await entry.setSecret(Buffer.from([0]));
        this.token = this.beingId = this.display = '';
      } else {
        await this.save(token, validTownIdentity(data.beingId) ? data.beingId : '', data.display);
      }
    } catch {
      throw new Error(t('decryptFailed'));
    }
  }
  async clear() {
    await this.keyring(this.account).setSecret(Buffer.from([0]));
    // The keyring has committed the unpair. A leftover legacy file cannot
    // reactivate it, and cleanup failure must not leave the live token in use.
    this.token = this.beingId = this.display = '';
    for (const file of [this.pending, this.file]) {
      if (file) await rm(file, { force: true }).catch(this.reportCleanupError);
    }
  }
  async save(token: string, beingId = '', display = '') {
    if (token === '') return this.clear();
    if (typeof token !== 'string' || !tokenPattern.test(token))
      throw new Error(t('enterCredentials'));
    if (!this.storage.isEncryptionAvailable()) throw new Error(t('keyStoreUnavailable'));
    if (beingId && !validTownIdentity(beingId)) throw new Error(t('invalidIdentity'));
    const pairedDisplay = beingId ? normalizeTownDisplay(display) : '';
    const sealed = this.storage.encryptString(
      JSON.stringify({
        account: this.account,
        token,
        beingId,
        display: pairedDisplay,
      }),
    );
    await this.keyring(this.account).setSecret(sealed);
    this.token = token;
    this.beingId = beingId;
    this.display = pairedDisplay;
  }
}
