import { t } from '../../shared/locales/town';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import type { ENVIRONMENT } from '../../shared/environment';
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
  constructor(
    private directory: string,
    private storage: SecretStorage,
    scope?: TownCredentialScope,
  ) {
    this.file = credentialFile(directory, scope);
    if (scope?.accountId)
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
      // An upgrade may first start in the other environment. Claim the old
      // encrypted file only after its original Home account and endpoint match.
      if (this.pending) await moveLegacy(this.directory, this.pending, this.file);
      const data = JSON.parse(await readFile(this.file, 'utf8'));
      const token = this.storage.decryptString(Buffer.from(data.credential, 'base64'));
      if (token && !tokenPattern.test(token)) throw new Error();
      this.token = token;
      this.beingId = token && validTownIdentity(data.beingId) ? data.beingId : '';
      this.display = this.beingId ? normalizeTownDisplay(data.display) : '';
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(t('decryptFailed'));
      this.token = this.beingId = this.display = '';
    }
  }
  async clear() {
    if (this.pending) await rm(this.pending, { force: true });
    await rm(this.file, { force: true });
    this.token = this.beingId = this.display = '';
  }
  async save(token: string, beingId = '', display = '') {
    if (typeof token !== 'string' || (token && !tokenPattern.test(token)))
      throw new Error(t('enterCredentials'));
    if (!this.storage.isEncryptionAvailable()) throw new Error(t('keyStoreUnavailable'));
    if (beingId && !validTownIdentity(beingId)) throw new Error(t('invalidIdentity'));
    const pairedDisplay = token && beingId ? normalizeTownDisplay(display) : '';
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await writeFile(
      this.file + '.tmp',
      JSON.stringify({
        credential: this.storage.encryptString(token).toString('base64'),
        beingId: token ? beingId : '',
        display: pairedDisplay,
      }),
      { mode: 0o600 },
    );
    await rename(this.file + '.tmp', this.file);
    this.token = token;
    this.beingId = token ? beingId : '';
    this.display = pairedDisplay;
  }
}
