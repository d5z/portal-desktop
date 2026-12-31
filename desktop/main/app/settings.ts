import { t } from '../locales/app';
import { ENVIRONMENT } from '../../shared/environment';
import { homeOwner } from './profile';
import { mkdir, readFile, realpath, writeFile, stat } from 'node:fs/promises';
import {
  renameFile as rename,
  removeFile as rm,
  writeFileAtomically,
} from '../platform/file-operations';
import path from 'node:path';
import os from 'node:os';
import {
  configuredWorkspace,
  clearWorkspaceChange,
  verifyWorkspaceTarget,
  readWorkspaceChange,
  setManagedWorkspace,
  type WorkspaceChange,
} from '../portal/workspace';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { parse, stringify, type TomlTable } from 'smol-toml';
import {
  cnHeartDirectory,
  homeConnection,
  parseConnection,
  type Connection,
} from '../chat/connection';
import { portalConfig } from '../portal/config';
import { privateSubagent } from '../subagent/config';
import type { Settings, SaveSettings } from '../../shared/types';
import { defaultPermissionMode, permissionMode } from '../../shared/security';

export interface SecretStorage {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
}
interface Stored {
  version: 1;
  settings: Omit<Settings, 'hasToken'>;
  pendingKitBinary?: string;
  credential: string;
}
type ToolPermissions = Required<Pick<Settings, 'permissionMode' | 'allowExec'>>;

async function readHomeConfig(file: string, endpoint: string, owner?: string) {
  const bytes = await readFile(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!bytes) return;
  try {
    const document = parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
    const { inherited_from, desktop_home_owner } = privateSubagent(document);
    if (document.subagent && (!desktop_home_owner || owner === desktop_home_owner)) {
      const workspace = configuredWorkspace(document, file);
      if (inherited_from === undefined || inherited_from === endpoint)
        return { valid: true, bytes, workspace };
      // A CN instance directory may change. Only rebind an account-specific
      // catalog whose saved owner also matches the current account and Heart ID.
      if (owner && desktop_home_owner === owner && cnHeartDirectory(inherited_from)) {
        (document.subagent as TomlTable).inherited_from = endpoint;
        return { valid: true, bytes, workspace, updated: stringify(document) };
      }
    }
  } catch {
    // TOML diagnostics can contain model keys. Preserve the original bytes privately.
  }
  return { valid: false, bytes };
}

const defaultWorkspace = () =>
  path.join(
    os.homedir(),
    ENVIRONMENT === 'cn' ? 'Being Workspace' : `${ENVIRONMENT.toUpperCase()} Being Workspace`,
  );

export class SettingsStore {
  private storedConnection: Connection | null = null;
  // Identifies the exact profile read at startup, even if decryption must be retried.
  loadedConnectionDigest?: string;
  private committedPermissions?: ToolPermissions;
  // Portal can request approval while the controller is validating candidate settings.
  get effectivePermissions(): Readonly<ToolPermissions> {
    return this.connection && this.committedPermissions
      ? this.committedPermissions
      : { permissionMode: 'supervised', allowExec: false };
  }
  private allowed = true;
  private binding = new AbortController();
  onConnectionInvalidated?: () => void;
  // Home can revoke access while a queued settings or startup operation is awaiting I/O.
  get homeSignal() {
    return this.connection?.homeAccountId ? this.binding.signal : undefined;
  }
  private invalidateConnection() {
    this.binding.abort(new DOMException(t('signInToTheHomeAccount'), 'AbortError'));
    this.binding = new AbortController();
    this.onConnectionInvalidated?.();
  }
  get connectionAllowed() {
    return this.allowed;
  }
  set connectionAllowed(value: boolean) {
    if (this.allowed === value) return;
    this.allowed = value;
    if (!value) this.invalidateConnection();
  }
  private published?: { settings: Settings; root: string };
  stageSettings() {
    this.published = { settings: this.snapshotSettings, root: this.workspaceRoot };
  }
  endSettingsChange() {
    this.published = undefined;
  }
  private pendingWorkspace?: WorkspaceChange;
  async resumeWorkspaceChange(
    migrate: (endpoint: string, from: string, to: string) => Promise<void>,
  ) {
    const change = this.pendingWorkspace;
    const connection = this.savedConnection;
    if (!change || !connection) return;
    await verifyWorkspaceTarget(change, this.settings.workspace);
    await migrate(connection.endpoint, change.from, change.to);
    await clearWorkspaceChange(this.directory);
    this.pendingWorkspace = undefined;
  }
  directLoom = false;
  get savedConnection() {
    return this.storedConnection;
  }
  get connection() {
    return this.connectionAllowed ? this.storedConnection : null;
  }
  set connection(value: Connection | null) {
    const previous = this.storedConnection;
    this.storedConnection = value;
    if (
      previous &&
      (!value ||
        previous.endpoint !== value.endpoint ||
        previous.being !== value.being ||
        previous.homeAccountId !== value.homeAccountId ||
        previous.authMode !== value.authMode ||
        previous.token !== value.token ||
        previous.relaySecret !== value.relaySecret)
    ) {
      this.committedPermissions = undefined;
      this.invalidateConnection();
    }
  }
  get snapshotSettings(): Settings {
    if (this.published) return { ...this.published.settings };
    const connection = this.connection;
    return {
      ...this.settings,
      managedPortalConfig: this.managedPortalConfig,
      endpoint: connection?.endpoint ?? '',
      being: connection?.being ?? '',
      hasToken: !!connection,
    };
  }
  get managedPortalConfig() {
    const file = this.settings.portalConfigPath;
    return (
      !file || file === path.join(this.directory, 'desktop-portal.toml') || this.isHomeConfig(file)
    );
  }
  settings: Settings;
  // Preserve the user's chosen path in settings, but compare executor paths on disk.
  private resolvedWorkspace?: string;
  get workspaceRoot() {
    return this.published?.root ?? this.resolvedWorkspace ?? this.settings.workspace;
  }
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
      workspace: defaultWorkspace(),
      portalBinary: binary,
      portalName: `portal-desktop-${os
        .hostname()
        .replace(/[^a-zA-Z0-9_-]/g, '-')
        .slice(0, 50)}`,
      autoStart: false,
      backgroundEnabled: true,
      allowExec: true,
      kitsEnabled: true,
      permissionMode: defaultPermissionMode,
    };
  }
  get workspaceOwner() {
    return this.savedConnection?.homeAccountId ? homeOwner(this.savedConnection) : undefined;
  }
  private isHomeConfig(file: string) {
    return /^home-portal-[\da-f]{64}\.toml$/i.test(path.relative(this.directory, file));
  }
  async prepareHomeConfig(connection: Connection, settings: Settings, savedPath?: string) {
    const owner = homeOwner(connection);
    const config = path.join(this.directory, `home-portal-${owner}.toml`);
    const existing = await readHomeConfig(
      config,
      connection.endpoint,
      ENVIRONMENT === 'cn' ? owner : undefined,
    );
    if (existing) {
      if (existing.valid) {
        if (existing.updated) await writeFileAtomically(config, existing.updated);
        // Restore the account's own directory on startup or when switching Beings.
        if (existing.workspace && (savedPath || settings.portalConfigPath !== config))
          settings.workspace = existing.workspace;
        return config;
      }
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
    this.loadedConnectionDigest = undefined;
    let raw: string;
    try {
      raw = await readFile(path.join(this.directory, 'connection.json'), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    this.loadedConnectionDigest = createHash('sha256').update(raw).digest('hex');
    const saved = JSON.parse(raw) as Stored;
    if (saved.version !== 1) throw new Error(t('unsupportedClientConfigurationVersion'));
    const secrets = JSON.parse(this.storage.decryptString(Buffer.from(saved.credential, 'base64')));
    const connection = secrets.homeAccountId
      ? homeConnection(secrets, secrets.homeAccountId)
      : parseConnection(secrets.link);
    if (!connection) throw new Error(t('couldntReadTheSavedBeingConnection'));
    if (!connection.homeAccountId) connection.relaySecret = secrets.relaySecret || connection.token;
    const mode = permissionMode(saved.settings.permissionMode);
    const settings: Settings = {
      ...this.settings,
      ...saved.settings,
      permissionMode: mode,
      portalConfigPath: saved.settings.portalConfigPath,
      portalBinary: this.binary,
      endpoint: connection.endpoint,
      being: connection.being,
      hasToken: true,
    };
    // connection.json is the commit point. A crash can leave the staged TOML ahead of it.
    this.pendingWorkspace = undefined;
    const change = await readWorkspaceChange(this.directory);
    const owner = connection.homeAccountId ? homeOwner(connection) : undefined;
    if (
      change &&
      change.owner === owner &&
      change.profile === createHash('sha256').update(connection.endpoint).digest('hex')
    ) {
      if (change.workspace === settings.workspace && change.copy) this.pendingWorkspace = change;
      if (change.previous === settings.workspace) {
        const file = settings.portalConfigPath || path.join(this.directory, 'desktop-portal.toml');
        if (this.isHomeConfig(file) || file === path.join(this.directory, 'desktop-portal.toml')) {
          const contents = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
            if (error.code !== 'ENOENT') throw error;
          });
          if (contents)
            await setManagedWorkspace(file, contents, settings.workspace, change.workspace);
        }
      }
    }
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
        const config = parse(source.replace(/^\uFEFF/, ''));
        settings.workspace =
          configuredWorkspace(config, settings.portalConfigPath) ?? settings.workspace;
      } catch {
        settings.portalConfigPath = undefined;
      }
    }
    this.resolvedWorkspace = await realpath(settings.workspace).catch(() => undefined);
    this.connection = connection;
    this.directLoom = secrets.directLoom === true;
    this.settings = settings;
    this.committedPermissions = { permissionMode: mode, allowExec: settings.allowExec };
    // Startup saves the current binary even when a Kit could not be migrated.
    const previous = saved.pendingKitBinary ?? saved.settings.portalBinary;
    this.previousPortalBinary =
      typeof previous === 'string' && path.isAbsolute(previous) && previous !== this.binary
        ? previous
        : undefined;
  }
  async forgetConnection() {
    this.connection = null;
    this.resolvedWorkspace = undefined;
    this.pendingWorkspace = undefined;
    this.previousPortalBinary = undefined;
    this.directLoom = false;
    this.settings = {
      ...this.settings,
      endpoint: '',
      being: '',
      hasToken: false,
      workspace: defaultWorkspace(),
      portalConfigPath: undefined,
    };
    await rm(path.join(this.directory, 'connection.json'), { force: true });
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
      const tools = config.tools as Record<string, unknown> | undefined;
      const security = config.security as Record<string, unknown> | undefined;
      const connection =
        !this.connection && typeof config.connect === 'string' && config.connect.trim()
          ? parseConnection(config.connect)
          : null;
      const folder = configuredWorkspace(config, file) ?? this.settings.workspace;
      this.resolvedWorkspace = await realpath(folder).catch(() => undefined);
      this.settings = {
        ...this.settings,
        portalConfigPath: file,
        ...(!this.settings.hasToken &&
        typeof config.name === 'string' &&
        /^[a-zA-Z0-9_-]{1,80}$/.test(config.name)
          ? { portalName: config.name }
          : {}),
        workspace: folder,
        ...(!this.settings.hasToken &&
          security?.permission_mode !== undefined && {
            permissionMode: permissionMode(security.permission_mode),
          }),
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
    const next: Settings = {
      endpoint: connection.endpoint,
      being: connection.being,
      hasToken: true,
      permissionMode: mode,
      workspace:
        connection.homeAccountId &&
        this.savedConnection &&
        homeOwner(connection) !== this.workspaceOwner &&
        input.workspace === this.settings.workspace
          ? defaultWorkspace()
          : input.workspace,
      portalBinary: this.binary,
      portalName: input.portalName,
      autoStart: input.autoStart,
      allowExec: input.allowExec,
      kitsEnabled: input.kitsEnabled,
      backgroundEnabled: input.backgroundEnabled ?? this.settings.backgroundEnabled,
      portalConfigPath: input.portalConfigPath || undefined,
      portalEnvironmentPath: input.portalEnvironmentPath || undefined,
    };
    if (connection.homeAccountId)
      next.portalConfigPath = await this.prepareHomeConfig(connection, next);
    else if (next.portalConfigPath && next.portalConfigPath !== this.settings.portalConfigPath) {
      const file = next.portalConfigPath;
      let document;
      try {
        document = parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
      } catch {
        throw new Error(t('missingPortalConfig'));
      }
      next.workspace = configuredWorkspace(document, file) ?? next.workspace;
    }
    await mkdir(next.workspace, { recursive: true });
    if (!(await stat(next.workspace)).isDirectory()) throw new Error(t('directoryRequired'));
    const resolvedWorkspace = await realpath(next.workspace);
    const { hasToken: _, ...publicSettings } = next;
    const credential = this.storage
      .encryptString(
        JSON.stringify(
          connection.homeAccountId
            ? {
                homeAccountId: connection.homeAccountId,
                endpoint: connection.endpoint,
                relay_endpoint: connection.relayEndpoint,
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
    // Nested Portal startup saves may update the candidate only. The controller
    // supplies the verified connection explicitly at commit or rollback.
    const commit = persist && (!this.published || candidate !== undefined);
    if (commit) {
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
        JSON.stringify({
          version: 1,
          settings: publicSettings,
          pendingKitBinary: this.previousPortalBinary,
          credential,
          fullAccessProof,
        }),
        { mode: 0o600 },
      );
      await rename(temporary, path.join(this.directory, 'connection.json'));
      // Work must not allocate tasks in a staged or partially copied workspace.
      this.resolvedWorkspace = resolvedWorkspace;
    }
    this.connection = connection;
    this.settings = next;
    if (commit) this.committedPermissions = { permissionMode: mode, allowExec: next.allowExec };
  }
  resolveConnection(input: Pick<SaveSettings, 'connectionLink'>): Connection {
    if (!this.connectionAllowed) throw new Error(t('signInToTheHomeAccount'));
    const connection = input.connectionLink?.trim()
      ? parseConnection(input.connectionLink)
      : this.connection;
    if (!connection) throw new Error(t('enterABeingLinkFirst'));
    // Home publishes a new binding on login or rotation. Ordinary settings
    // saves should keep its live model catalog and verification.
    return connection.homeAccountId ? connection : { ...connection };
  }
}
