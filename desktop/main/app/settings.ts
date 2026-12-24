import { t } from '../locales/app';
import { mkdir, readFile, realpath, stat } from 'node:fs/promises';
import { permissionSubject } from '../portal/service-record';
import {
  dedicatedWorkspace,
  savedConnection,
  stagedConnection,
  settleWorkspace,
} from './workspace';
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
} from '../portal/workspace';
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
      return { valid: true, bytes, workspace: configuredWorkspace(document, file) };
  } catch {
    // TOML diagnostics can contain model keys. Preserve the original bytes privately.
  }
  return { valid: false, bytes };
}

function homeOwner(connection: Connection) {
  return createHash('sha256')
    .update(JSON.stringify([connection.homeAccountId, connection.endpoint]))
    .digest('hex');
}

async function workspaceIdentity(folder: string) {
  const root = await realpath(folder);
  const info = await stat(root, { bigint: true });
  if (!info.isDirectory() || !info.ino) throw new Error(t('workspaceChanged'));
  return {
    path: root,
    identity: [info.dev, info.ino, info.birthtimeNs].join(':'),
    inode: String(info.ino),
  };
}

export class SettingsStore {
  confirmWorkspaceReuse?: (folder: string, external: boolean) => Promise<boolean>;
  private workspaceChange?: { id: string; subject: string; path: string; previous: Settings };
  stagePermissionWorkspace(path: string) {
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
    if (committed) this.resolvedWorkspace = await realpath(this.settings.workspace);
    this.workspaceChange = undefined;
    return committed;
  }
  private storedConnection: Connection | null = null;
  // Invalidate reviewed business actions without changing the connection or
  // interrupting unrelated conversations and drafts.
  approvalRevision = randomUUID();
  private changingAccess = false;
  get switchingAccess() {
    return this.changingAccess;
  }
  set switchingAccess(value: boolean) {
    if (value) this.access = undefined;
    this.changingAccess = value;
  }

  get removalRevision() {
    return JSON.stringify([this.connectionRevision, this.approvalRevision, this.switchingAccess]);
  }

  connectionRevision = randomUUID();
  private allowed = true;
  onConnectionInvalidated?: () => void;
  get connectionAllowed() {
    return this.allowed;
  }
  set connectionAllowed(value: boolean) {
    if (this.allowed === value) return;
    this.connectionRevision = randomUUID();
    this.access = undefined;
    this.allowed = value;
    if (!value) this.onConnectionInvalidated?.();
  }
  private published?: { settings: Settings; root: string };
  stageWorkspace() {
    this.published = { settings: this.snapshotSettings, root: this.workspaceRoot };
  }
  endWorkspaceChange() {
    this.published = undefined;
  }
  private async workspaceChangeFor(connection: Connection) {
    const change = await readWorkspaceChange(this.directory);
    const owner = connection.homeAccountId ? homeOwner(connection) : undefined;
    if (
      change &&
      change.owner === owner &&
      change.profile === createHash('sha256').update(connection.endpoint).digest('hex')
    )
      return change;
  }
  async resumeWorkspaceChange(
    migrate: (endpoint: string, from: string, to: string) => Promise<void>,
  ) {
    const connection = this.savedConnection;
    if (!connection) return;
    const change = await this.workspaceChangeFor(connection);
    if (!change?.copy || change.workspace !== this.settings.workspace) return;
    await verifyWorkspaceTarget(change, this.settings.workspace);
    await migrate(connection.endpoint, change.from, change.to);
    await clearWorkspaceChange(this.directory);
  }
  directLoom = false;
  get savedConnection() {
    return this.storedConnection;
  }
  get connection() {
    return this.connectionAllowed ? this.storedConnection : null;
  }
  private access?: { owner: Connection; revision: number; full: boolean };
  rememberAccess(owner: Connection, revision: number, full: boolean) {
    if (this.connection === owner && (!this.access || revision >= this.access.revision))
      this.access = { owner, revision, full };
  }
  get currentAccess() {
    return !this.switchingAccess && this.access?.owner === this.connection && this.access?.full
      ? ('full-access' as const)
      : ('supervised' as const);
  }
  set connection(value: Connection | null) {
    const previous = this.storedConnection;
    if (value !== previous) {
      this.connectionRevision = randomUUID();
      this.access = undefined;
    }
    this.storedConnection = value;
    if (
      previous &&
      (!value ||
        previous.endpoint !== value.endpoint ||
        previous.being !== value.being ||
        previous.homeAccountId !== value.homeAccountId ||
        previous.authMode !== value.authMode ||
        previous.token !== value.token)
    )
      this.onConnectionInvalidated?.();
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
    if (this.published) return { ...this.published.settings };
    const connection = this.connection;
    return {
      ...(this.workspaceChange?.previous ?? this.settings),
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
  get workspaceOwner() {
    return this.savedConnection?.homeAccountId ? homeOwner(this.savedConnection) : undefined;
  }
  private isHomeConfig(file: string) {
    return /^home-portal-[\da-f]{64}\.toml$/i.test(path.relative(this.directory, file));
  }
  async prepareHomeConfig(connection: Connection, settings: Settings, savedPath?: string) {
    const owner = homeOwner(connection);
    const config = path.join(this.directory, `home-portal-${owner}.toml`);
    const existing = await readHomeConfig(config, connection.endpoint);
    if (existing) {
      if (existing.valid) {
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
    if (!connection.homeAccountId) {
      connection.relaySecret = secrets.relaySecret || connection.token;
      if (typeof secrets.previousWorkSubject === 'string')
        connection.previousWorkSubject = secrets.previousWorkSubject;
      if (Array.isArray(secrets.earlierWorkSubjects))
        connection.earlierWorkSubjects = secrets.earlierWorkSubjects.filter(
          (id: unknown) => typeof id === 'string' && id,
        );
      if (secrets.sharedWorkspace) connection.sharedWorkspace = secrets.sharedWorkspace;
    }
    const settings: Settings = {
      ...this.settings,
      ...saved.settings,
      portalConfigPath: saved.settings.portalConfigPath,
      portalBinary: this.binary,
      endpoint: connection.endpoint,
      being: connection.being,
      hasToken: true,
    };
    delete settings.permissionMode;
    // connection.json is the commit point. A crash can leave the staged TOML ahead of it.
    const change = await this.workspaceChangeFor(connection);
    if (change?.previous === settings.workspace) {
      const file = settings.portalConfigPath || path.join(this.directory, 'desktop-portal.toml');
      if (this.isHomeConfig(file) || file === path.join(this.directory, 'desktop-portal.toml')) {
        const contents = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error;
        });
        if (contents)
          await setManagedWorkspace(file, contents, settings.workspace, change.workspace);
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
    this.resolvedWorkspace = undefined;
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
      const tools = config.tools as Record<string, unknown> | undefined;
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
  async save(
    input: SaveSettings,
    persist = true,
    candidate?: Connection,
    beforeIdentityWorkspace?: (moved: boolean) => Promise<void>,
  ) {
    if (!input || typeof input !== 'object') throw new Error(t('invalidSettings'));
    const connection = candidate ?? this.resolveConnection(input);
    if (!this.storage.isEncryptionAvailable())
      throw new Error(t('theSystemKeychainIsUnavailableEnable'));
    const previous = this.savedConnection;
    const newSubject = previous && permissionSubject(previous) !== permissionSubject(connection);
    const directChange =
      !candidate &&
      newSubject &&
      !previous.homeAccountId &&
      !connection.homeAccountId &&
      !!input.connectionLink?.trim() &&
      previous.endpoint === connection.endpoint;
    if (directChange) {
      connection.previousWorkSubject = permissionSubject(previous);
      const current = permissionSubject(connection);
      connection.earlierWorkSubjects = [
        ...new Set([previous.previousWorkSubject, ...(previous.earlierWorkSubjects ?? [])]),
      ].filter(
        (id): id is string => !!id && id !== current && id !== connection.previousWorkSubject,
      );
    } else if (!newSubject && previous?.previousWorkSubject) {
      connection.previousWorkSubject = previous.previousWorkSubject;
      connection.earlierWorkSubjects = previous.earlierWorkSubjects;
    }
    let reuse = false;
    if (
      directChange &&
      input.workspace &&
      input.workspace === this.settings.workspace &&
      input.portalConfigPath === this.settings.portalConfigPath &&
      (this.confirmWorkspaceReuse || !this.managedPortalConfig)
    ) {
      const before = await workspaceIdentity(input.workspace).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error;
        },
      );
      const external = !this.managedPortalConfig;
      reuse = !!(await this.confirmWorkspaceReuse?.(before?.path ?? input.workspace, external));
      if (external && !reuse) throw new Error(t('externalCredentialChange'));
      if (previous !== this.savedConnection || input.workspace !== this.settings.workspace)
        throw new Error(t('workspaceChanged'));
      if (reuse) {
        const after = await workspaceIdentity(input.workspace);
        if (!before || before.path !== after.path || before.identity !== after.identity)
          throw new Error(t('workspaceChanged'));
        if (after.path.startsWith(path.join(this.directory, 'workspaces') + path.sep))
          connection.sharedWorkspace = after;
      }
    }
    if (!newSubject && previous?.sharedWorkspace && input.workspace === this.settings.workspace)
      connection.sharedWorkspace = previous.sharedWorkspace;
    const initial =
      (!this.settings.workspace && input.workspace === '' && !this.settings.portalConfigPath) ||
      (newSubject &&
        !reuse &&
        (!candidate || !!connection.homeAccountId) &&
        input.workspace === this.settings.workspace &&
        !input.workspaceSelection);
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
    if (
      connection.sharedWorkspace &&
      !initial &&
      (candidate || workspace === this.settings.workspace)
    ) {
      const pin = await workspaceIdentity(workspace);
      if (
        pin.path !== connection.sharedWorkspace.path ||
        pin.identity !== connection.sharedWorkspace.identity
      )
        throw new Error(t('workspaceChanged'));
    } else {
      delete connection.sharedWorkspace;
    }
    if (initial || (!connection.sharedWorkspace && workspace.startsWith(roots + path.sep))) {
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
    if (
      directChange &&
      input.workspace === this.settings.workspace &&
      input.portalConfigPath === this.settings.portalConfigPath
    ) {
      await beforeIdentityWorkspace?.(workspace !== this.settings.workspace);
      if (previous !== this.savedConnection) throw new Error(t('workspaceChanged'));
    }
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

    if (!next.portalConfigPath || this.isHomeConfig(next.portalConfigPath))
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
                heart_being_id: connection.being,
                auth_mode: connection.authMode,
                credential: connection.token || connection.relaySecret,
              }
            : {
                link: connection.link,
                relaySecret: connection.relaySecret,
                directLoom: this.directLoom,
                sharedWorkspace: connection.sharedWorkspace,
                previousWorkSubject: connection.previousWorkSubject,
                earlierWorkSubjects: connection.earlierWorkSubjects,
              },
        ),
      )
      .toString('base64');
    // Nested Portal startup saves may update the candidate only. The controller
    // supplies the verified connection explicitly at commit or rollback.
    const change = this.workspaceChange;
    if (change && change.path === workspace && change.subject !== permissionSubject(connection))
      throw new Error(t('invalidSettings'));
    // The engine reads the permission transaction once, during startup.
    // Its private staging file must exist while the old settings are still published.
    const staged = change && change.path === workspace;
    if (staged || (persist && (!this.published || candidate))) {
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
      if (!staged) this.resolvedWorkspace = resolvedWorkspace;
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
