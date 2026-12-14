import { t } from '../locales/app';
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { renameFile as rename, removeFile as rm } from '../platform/file-operations';
import path from 'node:path';
import os from 'node:os';
import { createHmac } from 'node:crypto';
import { parse } from 'smol-toml';
import { homeConnection, parseConnection, type Connection } from '../chat/connection';
import type { Settings, SaveSettings } from '../../shared/types';
import { permissionMode } from '../../shared/security';

export interface SecretStorage {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
}
interface Stored {
  version: 1;
  settings: Omit<Settings, 'hasToken'>;
  credential: string;
}
export class SettingsStore {
  private storedConnection: Connection | null = null;
  connectionAllowed = true;
  directLoom = false;
  get savedConnection() {
    return this.storedConnection;
  }
  get connection() {
    return this.connectionAllowed ? this.storedConnection : null;
  }
  set connection(value: Connection | null) {
    this.storedConnection = value;
  }
  get snapshotSettings(): Settings {
    const connection = this.connection;
    return {
      ...this.settings,
      endpoint: connection?.endpoint ?? '',
      being: connection?.being ?? '',
      hasToken: !!connection,
    };
  }
  settings: Settings;
  constructor(
    private directory: string,
    private storage: SecretStorage,
    private binary: string,
  ) {
    this.settings = {
      endpoint: '',
      being: '',
      hasToken: false,
      workspace: path.join(os.homedir(), 'portal-desktop Workspace'),
      portalBinary: binary,
      portalName: `portal-desktop-${os
        .hostname()
        .replace(/[^a-zA-Z0-9_-]/g, '-')
        .slice(0, 50)}`,
      autoStart: false,
      backgroundEnabled: true,
      allowExec: true,
      kitsEnabled: true,
      permissionMode: 'supervised',
    };
  }
  async load() {
    let raw: string;
    try {
      raw = await readFile(path.join(this.directory, 'connection.json'), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    const saved = JSON.parse(raw) as Stored;
    if (saved.version !== 1) throw new Error(t('unsupportedClientConfigurationVersion'));
    const secrets = JSON.parse(this.storage.decryptString(Buffer.from(saved.credential, 'base64')));
    const connection = secrets.homeAccountId
      ? homeConnection(secrets, secrets.homeAccountId)
      : parseConnection(secrets.link);
    if (!connection) throw new Error(t('couldntReadTheSavedBeingConnection'));
    if (!connection.homeAccountId) connection.relaySecret = secrets.relaySecret || connection.token;
    this.connection = connection;
    this.directLoom = secrets.directLoom === true;
    this.settings = {
      ...this.settings,
      ...saved.settings,
      portalBinary: this.binary,
      endpoint: connection.endpoint,
      being: connection.being,
      hasToken: true,
    };
    this.settings.permissionMode = permissionMode(saved.settings.permissionMode);
    // A path persisted by an older client is only a hint. If it was removed or
    // is no longer valid TOML, fall back to the configuration generated from
    // the current client settings instead of failing Portal startup.
    if (this.settings.portalConfigPath) {
      try {
        const source = await readFile(this.settings.portalConfigPath, 'utf8');
        parse(source.replace(/^\uFEFF/, ''));
      } catch {
        this.settings.portalConfigPath = undefined;
      }
    }
  }
  async forgetConnection() {
    this.connection = null;
    this.directLoom = false;
    this.settings = {
      ...this.settings,
      endpoint: '',
      being: '',
      hasToken: false,
      portalConfigPath: undefined,
    };
    await rm(path.join(this.directory, 'connection.json'), { force: true });
  }
  async reusePortalConfig(candidates: string[]) {
    if (this.settings.portalConfigPath) return;
    for (const file of candidates) {
      let raw: string;
      try {
        raw = await readFile(file, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }
      const config = parse(raw.replace(/^\uFEFF/, ''));
      const security = config.security as Record<string, unknown> | undefined;
      const tools = config.tools as Record<string, unknown> | undefined;
      const workspace = config.workspace ?? security?.workspace_root;
      const expand = (value: string) =>
        value === '~'
          ? os.homedir()
          : /^[~][\\/]/.test(value)
            ? path.join(os.homedir(), value.slice(2))
            : value;
      const connection =
        !this.connection && typeof config.connect === 'string' && config.connect.trim()
          ? parseConnection(config.connect)
          : null;
      this.settings = {
        ...this.settings,
        portalConfigPath: file,
        ...(!this.settings.hasToken &&
        typeof config.name === 'string' &&
        /^[a-zA-Z0-9_-]{1,80}$/.test(config.name)
          ? { portalName: config.name }
          : {}),
        ...(typeof workspace === 'string' && workspace
          ? { workspace: path.resolve(path.dirname(file), expand(workspace)) }
          : {}),
        ...(typeof tools?.exec === 'boolean' ? { allowExec: tools.exec } : {}),
        ...(typeof config.kits_enabled === 'boolean' ? { kitsEnabled: config.kits_enabled } : {}),
        ...(connection
          ? { endpoint: connection.endpoint, being: connection.being, hasToken: true }
          : {}),
      };
      if (connection) this.connection = connection;
      return;
    }
  }
  async save(input: SaveSettings, persist = true, candidate?: Connection) {
    if (!input || typeof input !== 'object') throw new Error(t('invalidSettings'));
    const mode = permissionMode(input.permissionMode ?? this.settings.permissionMode);
    const connection = candidate ?? this.resolveConnection(input);
    if (!this.storage.isEncryptionAvailable())
      throw new Error(t('theSystemKeychainIsUnavailableEnable'));
    if (typeof input.workspace !== 'string' || !path.isAbsolute(input.workspace))
      throw new Error(t('absolutePathRequired'));
    if (typeof input.portalName !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(input.portalName))
      throw new Error(t('use180LettersDigitsHyphens'));
    for (const key of ['autoStart', 'allowExec', 'kitsEnabled'] as const)
      if (typeof input[key] !== 'boolean') throw new Error(t('invalidToggleSetting'));
    if (input.backgroundEnabled !== undefined && typeof input.backgroundEnabled !== 'boolean')
      throw new Error(t('invalidBackgroundSettings'));
    if (
      input.portalConfigPath &&
      (!path.isAbsolute(input.portalConfigPath) || !(await stat(input.portalConfigPath)).isFile())
    )
      throw new Error(t('missingPortalConfig'));
    if (
      input.portalEnvironmentPath !== undefined &&
      (typeof input.portalEnvironmentPath !== 'string' ||
        input.portalEnvironmentPath.includes('\0'))
    )
      throw new Error(t('invalidPortalPath'));
    await mkdir(input.workspace, { recursive: true });
    if (!(await stat(input.workspace)).isDirectory()) throw new Error(t('directoryRequired'));
    const next: Settings = {
      endpoint: connection.endpoint,
      being: connection.being,
      hasToken: true,
      permissionMode: mode,
      workspace: input.workspace,
      portalBinary: this.binary,
      portalName: input.portalName,
      autoStart: input.autoStart,
      allowExec: input.allowExec,
      kitsEnabled: input.kitsEnabled,
      backgroundEnabled: input.backgroundEnabled ?? this.settings.backgroundEnabled,
      portalConfigPath: input.portalConfigPath || undefined,
      portalEnvironmentPath: input.portalEnvironmentPath || undefined,
    };
    const { hasToken: _, ...publicSettings } = next;
    const credential = this.storage
      .encryptString(
        JSON.stringify(
          connection.homeAccountId
            ? {
                homeAccountId: connection.homeAccountId,
                endpoint: connection.endpoint,
                heart_being_id: connection.being,
                auth_mode: connection.authMode,
                credential: connection.token || connection.relaySecret,
              }
            : {
                link: connection.link,
                relaySecret: connection.relaySecret,
                directLoom: this.directLoom,
              },
        ),
      )
      .toString('base64');
    if (persist) {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      const temporary = path.join(this.directory, 'connection.json.tmp');
      const fullAccessProof =
        mode === 'full-access'
          ? createHmac('sha256', connection.token || connection.relaySecret)
              .update('portal-desktop/full-access/' + connection.endpoint)
              .digest('base64')
          : undefined;
      await writeFile(
        temporary,
        JSON.stringify({ version: 1, settings: publicSettings, credential, fullAccessProof }),
        { mode: 0o600 },
      );
      await rename(temporary, path.join(this.directory, 'connection.json'));
    }
    this.connection = connection;
    this.settings = next;
  }
  resolveConnection(input: Pick<SaveSettings, 'connectionLink'>): Connection {
    if (!this.connectionAllowed) throw new Error(t('signInToTheHomeAccount'));
    const connection = input.connectionLink?.trim()
      ? parseConnection(input.connectionLink)
      : this.connection;
    if (!connection) throw new Error(t('enterABeingLinkFirst'));
    return { ...connection };
  }
}
