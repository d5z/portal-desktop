import { createHash } from 'node:crypto';
import type { TownPending } from '../../shared/town/types';
import { writeFileAtomically } from '../platform/file-operations';
import { t } from '../../shared/locales/town';
import { mkdir, readFile, rename, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import type { SecretStorage } from '../app/settings';
import { normalizeTownDisplay, validTownIdentity } from '../../shared/town/identity';

export class TownCredentials {
  token = '';
  beingId = '';
  display = '';
  constructor(
    private directory: string,
    private storage: SecretStorage,
  ) {}
  private pendingFile(scope: string) {
    return path.join(
      this.directory,
      'town-pending-' + createHash('sha256').update(scope).digest('hex'),
    );
  }
  async pending(scope: string): Promise<TownPending[]> {
    try {
      const data = JSON.parse(this.storage.decryptString(await readFile(this.pendingFile(scope))));
      if (data.scope !== scope || !Array.isArray(data.drafts)) throw new Error(t('decryptFailed'));
      return data.drafts;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new Error(t('decryptFailed'));
    }
  }
  async savePending(scope: string, drafts: TownPending[]) {
    const file = this.pendingFile(scope);
    if (!drafts.length) return rm(file, { force: true });
    if (!this.storage.isEncryptionAvailable()) throw new Error(t('keyStoreUnavailable'));
    await writeFileAtomically(file, this.storage.encryptString(JSON.stringify({ scope, drafts })));
  }
  async load() {
    try {
      const data = JSON.parse(
        await readFile(path.join(this.directory, 'town-credential.json'), 'utf8'),
      );
      this.token = this.storage.decryptString(Buffer.from(data.credential, 'base64'));
      this.beingId = validTownIdentity(data.beingId) ? data.beingId : '';
      this.display = this.token && this.beingId ? normalizeTownDisplay(data.display) : '';
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(t('decryptFailed'));
    }
  }
  async clear() {
    this.token = '';
    this.beingId = '';
    this.display = '';
    await rm(path.join(this.directory, 'town-credential.json'), { force: true });
  }
  async save(token: string, beingId = '', display = '') {
    if (typeof token !== 'string' || (token && !/^[a-zA-Z0-9._~-]{16,2048}$/.test(token)))
      throw new Error(t('enterCredentials'));
    if (!this.storage.isEncryptionAvailable()) throw new Error(t('keyStoreUnavailable'));
    if (beingId && !validTownIdentity(beingId)) throw new Error(t('invalidIdentity'));
    const pairedDisplay = token && beingId ? normalizeTownDisplay(display) : '';
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const file = path.join(this.directory, 'town-credential.json');
    await writeFile(
      file + '.tmp',
      JSON.stringify({
        credential: this.storage.encryptString(token).toString('base64'),
        beingId: token ? beingId : '',
        display: pairedDisplay,
      }),
      { mode: 0o600 },
    );
    await rename(file + '.tmp', file);
    this.token = token;
    this.beingId = token ? beingId : '';
    this.display = pairedDisplay;
  }
}
