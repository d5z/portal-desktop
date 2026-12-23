import { t } from '../locales/app';
import { permissionSubject } from '../portal/service-record';
import {
  dedicatedWorkspace,
  savedConnection,
  stagedConnection,
  settleWorkspace,
} from './workspace';
import { readFile, stat } from 'node:fs/promises';
import {
  renameFile as rename,
  removeFile as rm,
  writeFileAtomically,
} from '../platform/file-operations';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { parse } from 'smol-toml';
import { homeConnection, parseConnection, type Connection } from '../chat/connection';
import { portalConfig } from '../portal/config';
import { privateSubagent } from '../subagent/config';
import type { Settings, SaveSettings } from '../../shared/types';

export interface SecretStorage {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
}
const defaultAllowExec = true;

interface Stored {
  version: 1;
  settings: Omit<Settings, 'hasToken'>;
  pendingKitBinary?: string;
  credential: string;
}

async function readHomeConfig(file: string, endpoint: string) {
  const bytes = await readFile(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!bytes) return;
  try {
    const document = parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
    const { inherited_from } = privateSubagent(document);
    if (document.subagent && (inherited_from === undefined || inherited_from === endpoint))
      return { valid: true, bytes };
  } catch {
    // TOML diagnostics can contain model keys. Preserve the original bytes privately.
  }
  return { valid: false, bytes };
}

export class SettingsStore {
  private workspaceChange?: { id: string; subject: string; path: string; previous: Settings };
  stageWorkspace(path: string) {
    if (!this.connection || this.workspaceChange) throw new Error(t('invalidSettings'));
    const id = randomUUID();
    this.workspaceChange = {
      id,
      subject: permissionSubject(this.connection),
      path,
      previous: this.settings,
    };
    return id;
  }
  async finishWorkspace(acknowledged: boolean) {
    const committed = await settleWorkspace(this.directory, acknowledged);
    this.workspaceChange = undefined;
    return committed;
  }
  private storedConnection: Connection | null = null;
  // Invalidate reviewed business actions without changing the connection or
  // interrupting unrelated conversations and drafts.
  approvalRevision = randomUUID();
  switchingAccess = false;

  get removalRevision() {
    return JSON.stringify([this.connectionRevision, this.approvalRevision, this.switchingAccess]);
  }

  connectionRevision = randomUUID();
  private allowed = true;
  get connectionAllowed() {
    return this.allowed;
  }
  set connectionAllowed(value: boolean) {
    if (this.allowed !== value) this.connectionRevision = randomUUID();
    this.allowed = value;
  }
  directLoom = false;
  get savedConnection() {
    return this.storedConnection;
  }
  get connection() {
    return this.connectionAllowed ? this.storedConnection : null;
  }
  set connection(value: Connection | null) {
    if (value !== this.storedConnection) this.connectionRevision = randomUUID();
    this.storedConnection = value;
  }
  private pendingCommandStop?: Connection;
  get commandSavePending() {
    return !!this.connection && this.pendingCommandStop === this.connection;
  }

  // Both runners have already stopped accepting commands. A settings write
  // failure must not publish the old enabled preference or restart commands.
  async saveCommandStop(connection: Connection) {
    if (this.connection !== connection) throw new Error(t('invalidSettings'));
    this.settings = { ...this.settings, allowExec: false };
    this.pendingCommandStop = connection;
    try {
      await this.save(this.settings, true, connection);
    } catch (error) {
      console.error('[permissions] command stop could not be saved', error);
    }
  }

  get snapshotSettings(): Settings {
    const connection = this.connection;
    return {
      ...(this.workspaceChange?.previous ?? this.settings),
      endpoint: connection?.endpoint ?? '',
      being: connection?.being ?? '',
      hasToken: !!connection,
    };
  }
  settings: Settings;
  previousPortalBinary?: string;
  constructor(
    private directory: string,
    private storage: SecretStorage,
    private binary: string,
  ) {
    this.settings = {
      endpoint: '',
      being: '',
      hasToken: false,
      workspace: '',
      portalBinary: binary,
      portalName: `portal-desktop-${os
        .hostname()
        .replace(/[^a-zA-Z0-9_-]/g, '-')
        .slice(0, 50)}`,
      autoStart: false,
      backgroundEnabled: true,
      allowExec: defaultAllowExec,
      kitsEnabled: true,
    };
  }
  private isHomeConfig(file: string) {
    return /^home-portal-[\da-f]{64}\.toml$/i.test(path.relative(this.directory, file));
  }
  async prepareHomeConfig(connection: Connection, settings: Settings, savedPath?: string) {
    const owner = createHash('sha256')
      .update(JSON.stringify([connection.homeAccountId, connection.endpoint]))
      .digest('hex');
    const config = path.join(this.directory, `home-portal-${owner}.toml`);
    const existing = await readHomeConfig(config, connection.endpoint);
    if (existing) {
      if (existing.valid) return config;
      await writeFileAtomically(`${config}.${randomUUID()}.bak`, existing.bytes);
    } else if (
      savedPath === path.join(this.directory, 'desktop-portal.toml') &&
      (await readHomeConfig(savedPath, connection.endpoint))?.valid
    ) {
      // Only a saved binding establishes ownership of a legacy Home file.
      await rename(savedPath, config);
      return config;
    }
    await writeFileAtomically(config, portalConfig(settings));
    return config;
  }
  async load() {
    await settleWorkspace(this.directory);
    let raw: string;
    try {
      raw = await readFile(path.join(this.directory, savedConnection), 'utf8');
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
    const settings: Settings = {
      ...this.settings,
      ...saved.settings,
      portalConfigPath: saved.settings.portalConfigPath,
      portalBinary: this.binary,
      endpoint: connection.endpoint,
      being: connection.being,
      hasToken: true,
    };
    // Discard the legacy global grant even when loading a signed profile.
    Reflect.deleteProperty(settings, 'permissionMode');
    // A path persisted by an older client is only a hint. If it was removed or
    // is no longer valid TOML, fall back to the configuration generated from
    // the current client settings instead of failing Portal startup.
    if (connection.homeAccountId)
      settings.portalConfigPath = await this.prepareHomeConfig(
        connection,
        settings,
        settings.portalConfigPath,
      );
    else if (settings.portalConfigPath && this.isHomeConfig(settings.portalConfigPath))
      settings.portalConfigPath = undefined;
    else if (settings.portalConfigPath) {
      try {
        const source = await readFile(settings.portalConfigPath, 'utf8');
        parse(source.replace(/^\uFEFF/, ''));
      } catch {
        settings.portalConfigPath = undefined;
      }
    }
    this.connection = connection;
    this.directLoom = secrets.directLoom === true;
    this.settings = settings;
    // Startup saves the current binary even when a Kit could not be migrated.
    const previous = saved.pendingKitBinary ?? saved.settings.portalBinary;
    this.previousPortalBinary =
      typeof previous === 'string' && path.isAbsolute(previous) && previous !== this.binary
        ? previous
        : undefined;
  }
  // connection.json owns the active choice. Archive it before replacing that
  // binding so a later login can restore it without retaining any credentials.
  private commandFile(connection: Connection) {
    return path.join(this.directory, `commands-${permissionSubject(connection)}.json`);
  }
  private async commandChoice(connection: Connection, fallback: boolean) {
    const raw = await readFile(this.commandFile(connection), 'utf8').catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      },
    );
    if (raw === undefined) return fallback;
    const enabled: unknown = JSON.parse(raw);
    if (typeof enabled !== 'boolean') throw new Error(t('invalidToggleSetting'));
    return enabled;
  }
  async forgetConnection() {
    const previous = this.savedConnection;
    const { allowExec } = this.settings;
    this.connection = null;
    this.previousPortalBinary = undefined;
    this.directLoom = false;
    this.settings = {
      ...this.settings,
      endpoint: '',
      being: '',
      hasToken: false,
      workspace: '',
      allowExec: defaultAllowExec,
      portalConfigPath: undefined,
    };
    try {
      if (previous)
        await writeFileAtomically(this.commandFile(previous), JSON.stringify(allowExec));
    } finally {
      await rm(path.join(this.directory, savedConnection), { force: true });
    }
  }
  async reusePortalConfig(candidates: string[]) {
    if (this.settings.portalConfigPath) return;
    for (const file of candidates) {
      if (this.isHomeConfig(file)) continue;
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
        allowExec: connection
          ? await this.commandChoice(
              connection,
              typeof tools?.exec === 'boolean' ? tools.exec : defaultAllowExec,
            )
          : this.savedConnection || typeof tools?.exec !== 'boolean'
            ? this.settings.allowExec
            : tools.exec,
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
    const connection = candidate ?? this.resolveConnection(input);
    if (!this.storage.isEncryptionAvailable())
      throw new Error(t('theSystemKeychainIsUnavailableEnable'));
    const previous = this.savedConnection;
    const newSubject = previous && permissionSubject(previous) !== permissionSubject(connection);
    const initial =
      (!this.settings.workspace && input.workspace === '' && !this.settings.portalConfigPath) ||
      (newSubject && input.workspace === this.settings.workspace && !input.workspaceSelection);
    if (!initial && (typeof input.workspace !== 'string' || !path.isAbsolute(input.workspace)))
      throw new Error(t('absolutePathRequired'));
    if (typeof input.portalName !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(input.portalName))
      throw new Error(t('use180LettersDigitsHyphens'));
    for (const key of ['autoStart', 'allowExec', 'kitsEnabled'] as const)
      if (typeof input[key] !== 'boolean') throw new Error(t('invalidToggleSetting'));
    if (input.backgroundEnabled !== undefined && typeof input.backgroundEnabled !== 'boolean')
      throw new Error(t('invalidBackgroundSettings'));
    if (
      !connection.homeAccountId &&
      input.portalConfigPath &&
      (!path.isAbsolute(input.portalConfigPath) ||
        this.isHomeConfig(input.portalConfigPath) ||
        !(await stat(input.portalConfigPath)).isFile())
    )
      throw new Error(t('missingPortalConfig'));
    if (
      input.portalEnvironmentPath !== undefined &&
      (typeof input.portalEnvironmentPath !== 'string' ||
        input.portalEnvironmentPath.includes('\0'))
    )
      throw new Error(t('invalidPortalPath'));
    let workspace = input.workspace;
    const roots = path.join(this.directory, 'workspaces');
    if (initial || workspace.startsWith(roots + path.sep)) {
      const root = await dedicatedWorkspace(
        this.directory,
        permissionSubject(connection),
        this.storage,
        Boolean(initial),
      );
      if (!initial && workspace !== root && !workspace.startsWith(root + path.sep))
        throw new Error(t('workspaceChanged'));
      if (initial) workspace = root;
    }
    if (!(await stat(workspace)).isDirectory()) throw new Error(t('directoryRequired'));
    if (newSubject)
      await writeFileAtomically(
        this.commandFile(previous),
        JSON.stringify(this.settings.allowExec),
      );
    const next: Settings = {
      endpoint: connection.endpoint,
      being: connection.being,
      hasToken: true,
      workspace,
      portalBinary: this.binary,
      portalName: input.portalName,
      autoStart: input.autoStart,
      allowExec:
        previous && !newSubject
          ? input.allowExec
          : await this.commandChoice(connection, newSubject ? defaultAllowExec : input.allowExec),
      kitsEnabled: input.kitsEnabled,
      backgroundEnabled: input.backgroundEnabled ?? this.settings.backgroundEnabled,
      portalConfigPath: input.portalConfigPath || undefined,
      portalEnvironmentPath: input.portalEnvironmentPath || undefined,
    };
    if (connection.homeAccountId)
      next.portalConfigPath = await this.prepareHomeConfig(connection, next);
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
    const change = this.workspaceChange;
    if (change && change.path === workspace && change.subject !== permissionSubject(connection))
      throw new Error(t('invalidSettings'));
    if (persist || change) {
      const staged = change && change.path === workspace;
      await writeFileAtomically(
        path.join(this.directory, staged ? stagedConnection : savedConnection),
        JSON.stringify({
          version: 1,
          settings: publicSettings,
          pendingKitBinary: this.previousPortalBinary,
          credential,
          ...(staged ? { workspaceChange: { subject: change.subject, id: change.id } } : {}),
        }),
      );
    }
    this.connection = connection;
    this.settings = next;
    if (persist) this.pendingCommandStop = undefined;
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
