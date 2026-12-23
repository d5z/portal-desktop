import { t } from '../locales/updates';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, copyFile, lstat, mkdir, readFile, stat } from 'node:fs/promises';
import { removeFile as rm, writeFileAtomically } from '../platform/file-operations';
import path from 'node:path';
import type { BackgroundPortal } from '../portal/background';
import {
  contentHash,
  fingerprint,
  permissionSubject,
  type Service,
} from '../portal/service-record';
import { portalBinaryName } from '../portal/executable';
import { unixRunner } from '../portal/runner';
import type { Connection } from '../chat/connection';
import type { Settings } from '../../shared/types';
import { readPortalJson } from '../portal/read-json';
import { legacyTaskRuntimeHints, portalConfig, taskRuntimeHint } from '../portal/config';
import {
  ensurePortalRuntime,
  installedPortalRuntime,
  portalRuntimeId,
} from '../portal/task-runtime';
import { parse as parseToml } from 'smol-toml';
import type { InstallIntent } from './client-install';
import { PortalRuntimeError } from '../../shared/errors';

export interface RuntimeBundle {
  schema: 1;
  id: string;
  clientVersion: string;
  portalVersion: string;
  sha256: string;
  taskRuntimeId?: string;
  platform: string;
  arch: string;
}
interface Journal {
  schema: 1;
  previous: Service;
  candidate: Service;
  enabled: boolean;
  previousPlist?: string;
  external?: Service[];
}
export interface RuntimeUpdateResult {
  phase: 'current' | 'updated' | 'skipped' | 'error';
  message: string;
  portalVersion?: string;
}
export const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
export function compareVersions(left: string, right: string) {
  const parse = (value: string) => {
    const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(value);
    if (!match) throw new Error(t('invalidStableVersion'));
    return match.slice(1).map(Number);
  };
  const a = parse(left),
    b = parse(right);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  return 0;
}
export async function loadRuntimeBundle(
  resources: string,
): Promise<{ bundle: RuntimeBundle; binary: string }> {
  const manifest = path.join(resources, 'runtime-bundle.json');
  const invalidManifest = t('invalidManifest');
  const bundle = await readPortalJson<RuntimeBundle>(manifest, invalidManifest);
  if (
    bundle.schema !== 1 ||
    bundle.platform !== process.platform ||
    bundle.arch !== process.arch ||
    !/^[a-f0-9]{64}$/.test(bundle.sha256) ||
    !/^[a-f0-9]{64}$/.test(bundle.id)
  )
    throw Object.assign(new Error(invalidManifest), { path: manifest });
  try {
    compareVersions(bundle.portalVersion, bundle.portalVersion);
  } catch (cause) {
    throw Object.assign(new Error(invalidManifest, { cause }), { path: manifest });
  }
  const binary = path.join(resources, portalBinaryName());
  if (digest(await readFile(binary)) !== bundle.sha256)
    throw Object.assign(new Error(t('bundleVerificationFailed')), { path: binary });
  if ((await portalRuntimeId(binary)) !== bundle.taskRuntimeId)
    throw Object.assign(new Error(t('runtimeMismatch')), { path: manifest });
  return { bundle, binary };
}

// Only invoked under the main process mutation queue and Electron's profile lock.
// Journal precedes any stop; recovery always restores the old registration first.
export class RuntimeUpdater {
  private journal: string;
  step = '';
  switchingRuntime = false;
  constructor(
    private directory: string,
    private background: BackgroundPortal,
    private platform = process.platform,
    private ready: (service: Service) => Promise<void> = (service) =>
      this.background.waitReady(service),
  ) {
    this.journal = path.join(directory, 'runtime-update.json');
  }

  async recover(installIntent?: InstallIntent | null) {
    let transaction: Journal;
    const invalidJournal = t('corruptJournal');
    try {
      transaction = await readPortalJson<Journal>(this.journal, invalidJournal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
    if (
      transaction?.schema !== 1 ||
      typeof transaction.previous?.root !== 'string' ||
      typeof transaction.candidate?.root !== 'string'
    ) {
      throw Object.assign(new Error(invalidJournal), { path: this.journal });
    }
    const staging = this.background.runtimeDirectory;
    const candidateRoot = path.resolve(transaction.candidate.root);
    const invalidPath = () =>
      Object.assign(new Error(t('invalidJournalPath')), { path: this.journal });
    if (
      !path.isAbsolute(transaction.candidate.root) ||
      path.relative(staging, path.dirname(candidateRoot)) !== '' ||
      path.relative(transaction.previous.root, candidateRoot) === '' ||
      transaction.candidate.existing ||
      transaction.candidate.kind ||
      !path.isAbsolute(transaction.previous.root) ||
      transaction.candidate.label !== transaction.previous.label ||
      (transaction.candidate.file !== transaction.previous.file &&
        transaction.candidate.file !== path.join(candidateRoot, 'launch.plist'))
    ) {
      throw invalidPath();
    }
    transaction.candidate.root = candidateRoot;
    const candidate = await lstat(candidateRoot, { bigint: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      },
    );
    if (candidate && !candidate.isDirectory()) throw invalidPath();
    if (candidate && !transaction.previous.existing && !transaction.previous.kind) {
      const previous = await stat(transaction.previous.root, { bigint: true }).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error;
          return null;
        },
      );
      // Path strings alone cannot identify aliases on case-insensitive macOS volumes.
      if (
        previous &&
        previous.ino !== 0n &&
        previous.dev === candidate.dev &&
        previous.ino === candidate.ino
      )
        throw invalidPath();
    }
    if (
      transaction.external?.some(
        (s) =>
          s.kind !== 'portable' ||
          !s.binary ||
          !path.isAbsolute(s.root) ||
          !path.isAbsolute(s.binary),
      )
    )
      throw new Error(t('invalidStandaloneJournal'));
    transaction.enabled =
      installIntent?.services.find(
        (item) =>
          item.service.root === transaction.previous.root &&
          item.service.label === transaction.previous.label,
      )?.enabled ?? transaction.enabled;
    await this.restore(
      transaction,
      installIntent?.services.map((item) => item.service),
    );
    return true;
  }
  private async restore(transaction: Journal, pendingInstall?: Service[]) {
    // Never start the old engine until the candidate's entire service is stopped.
    await this.background.unload(transaction.candidate);
    await this.background.recordCandidateDiagnostics(transaction.candidate.root);
    if (transaction.previous.existing || transaction.previous.kind === 'portable') {
      // Old migration journals can survive an app update. Keep their files,
      // but never resume an independent engine or its guardian.
      await this.background.forget();
      await rm(this.journal);
      return;
    }
    if (this.platform === 'darwin') {
      if (transaction.previousPlist === undefined) throw new Error(t('backupMissing'));
      await writeFileAtomically(transaction.previous.file, transaction.previousPlist);
      if (transaction.candidate.file !== transaction.previous.file)
        await rm(transaction.candidate.file, { force: true });
    } else await this.background.installRegistration(transaction.previous);
    if (transaction.enabled) await this.background.load(transaction.previous);
    else if (this.platform === 'win32') await this.background.unload(transaction.previous);
    await this.background.setService(transaction.previous);
    await rm(this.journal);
    // Keep files until recovery is committed; never delete the original config.
    await this.background.discardCandidate(
      transaction.candidate,
      transaction.previous,
      pendingInstall,
    );
  }
  async sync(
    binary: string,
    bundle: RuntimeBundle,
    settings: Settings,
    connection: Connection,
    installIntent?: InstallIntent | null,
  ): Promise<RuntimeUpdateResult> {
    this.switchingRuntime = false;
    const previous = this.background.installedService;
    if (!previous || previous.existing || previous.kind === 'portable')
      return { phase: 'skipped', message: t('serviceMissing') };
    this.switchingRuntime = previous.bundleId !== bundle.id;
    this.step = t('prepareRuntime');
    const sourceBytes = await readFile(binary);
    if (digest(sourceBytes) !== bundle.sha256)
      throw Object.assign(new Error(t('portalVerificationFailed')), { path: binary });
    const runtime = bundle.taskRuntimeId
      ? installedPortalRuntime(this.directory, bundle.taskRuntimeId)
      : undefined;
    // A client release owns one tested engine/runner pair. Preserve the user's
    // configuration, but always activate the binary covered by this manifest.
    const previousBinary = path.join(previous.root, portalBinaryName(this.platform));
    if (previous.bundleId === bundle.id && this.background.usesManagedLayout(previous)) {
      const installed = await readFile(previousBinary).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (
        installed &&
        digest(installed) === bundle.sha256 &&
        previous.runtimeId === bundle.taskRuntimeId &&
        (!runtime || previous.environment?.HEART_PORTAL_RUNTIME_DIR === runtime)
      ) {
        if (bundle.taskRuntimeId)
          await ensurePortalRuntime(binary, this.directory, bundle.taskRuntimeId);
        if (this.platform === 'darwin')
          await this.background.pruneServices(
            previous,
            null,
            settings,
            installIntent?.services.map((item) => item.service),
          );
        return {
          phase: 'current',
          message: t('synchronized'),
          portalVersion: bundle.portalVersion,
        };
      }
    }
    this.switchingRuntime = true;
    let config =
      settings.portalConfigPath || previous.configPath || path.join(previous.root, 'portal.toml');
    this.step = t('verifyConfig');
    // Missing ownership metadata is not proof that a legacy TOML is disposable.
    // Validate before stopping the service; never silently replace an unreadable
    // or malformed custom configuration with defaults.
    const contents = await readFile(config, 'utf8');
    try {
      parseToml(contents.replace(/^\uFEFF/, ''));
    } catch {
      throw Object.assign(new Error(t('invalidConfig')), { path: config });
    }
    // Refresh only an untouched client-generated config. Imported/edited files
    // keep their exact bytes, including an explicit screenshot opt-out.
    const defaults = portalConfig(settings);
    const previousDefaults = legacyTaskRuntimeHints.map((hint) =>
      defaults.replace(
        'append_system_prompt = ' + JSON.stringify(taskRuntimeHint),
        'append_system_prompt = ' + JSON.stringify(hint),
      ),
    );
    const beforeRuntimeHint = defaults.replace(/^append_system_prompt = .*\n/m, '');
    const generatedConfig =
      previous.generatedConfig !== false &&
      (!settings.portalConfigPath || settings.portalConfigPath === previous.configPath) &&
      (previous.generatedConfigHash
        ? contentHash(contents) === previous.generatedConfigHash
        : [defaults, ...previousDefaults, beforeRuntimeHint].some(
            (template) =>
              contents === template ||
              contents === template.replace('screenshot = false', 'screenshot = true'),
          ));
    const wasEnabled =
      installIntent?.services.find(
        (item) => item.service.root === previous.root && item.service.label === previous.label,
      )?.enabled ?? (await this.background.refresh()).enabled;
    const root = path.join(this.background.runtimeDirectory, randomUUID());
    if (generatedConfig) config = path.join(root, 'portal.toml');
    const environment: Record<string, string> = {
      ...previous.environment,
      HEART_PORTAL_PERMISSION_SUBJECT: permissionSubject(connection),
      HEART_PORTAL_WORKSPACE: settings.workspace,
      HEART_PORTAL_CLIENT_FILE: path.join(this.directory, '.portal-client.json'),
      ...(runtime ? { HEART_PORTAL_RUNTIME_DIR: runtime } : {}),
    };
    if (!runtime) delete environment.HEART_PORTAL_RUNTIME_DIR;
    const candidate: Service = {
      label: previous.label,
      file: previous.file,
      root,
      existing: false,
      beingEndpoint: previous.beingEndpoint,
      ...(await this.background.macRegistration(
        previous,
        sourceBytes,
        previous.bundleId === bundle.id ? bundle.sha256 : undefined,
      )),
      name: settings.portalName,
      environment,
      bundleId: bundle.id,
      runtimeId: bundle.taskRuntimeId,
      configPath: config,
      generatedConfig: Boolean(generatedConfig),
      cwd: settings.workspace,
      fingerprint: fingerprint({ ...settings, portalConfigPath: config }, connection),
    };
    this.step = t('stageEngine');
    await mkdir(root, { recursive: true, mode: 0o700 });
    try {
      if (bundle.taskRuntimeId)
        await ensurePortalRuntime(binary, this.directory, bundle.taskRuntimeId);
      if (generatedConfig) {
        await writeFileAtomically(config, defaults);
        candidate.generatedConfigHash = contentHash(defaults);
      }
      // Preserve stored credentials exactly for already-owned services.
      await copyFile(
        path.join(previous.root, this.platform === 'win32' ? 'connection.dpapi' : 'connection.url'),
        path.join(root, this.platform === 'win32' ? 'connection.dpapi' : 'connection.url'),
      );
      const launchSettings = { ...settings, portalConfigPath: config };
      if (this.platform === 'win32')
        await this.background.prepareWindowsRunner(candidate, config, launchSettings);
      else
        await writeFileAtomically(
          path.join(root, 'run.sh'),
          unixRunner(
            root,
            config,
            launchSettings,
            this.background.macExecutable,
            candidate.environment,
          ),
        );
      const target = path.join(root, portalBinaryName(this.platform));
      await copyFile(binary, target);
      await chmod(target, 0o700);
      if (digest(await readFile(target)) !== bundle.sha256)
        throw Object.assign(new Error(t('stagingFailed')), { path: target });
      await writeFileAtomically(path.join(root, 'runtime-bundle.json'), JSON.stringify(bundle));
      const transaction: Journal = {
        schema: 1,
        previous,
        candidate,
        enabled: wasEnabled,
        ...(this.platform === 'darwin'
          ? { previousPlist: await readFile(previous.file, 'utf8') }
          : {}),
      };
      this.step = t('writeJournal');
      await writeFileAtomically(this.journal, JSON.stringify(transaction));
    } catch (error) {
      await this.background.discardCandidate(
        candidate,
        previous,
        installIntent?.services.map((item) => item.service),
        settings,
      );
      throw error;
    }
    try {
      this.step = t('stopService');
      await this.background.unload(previous);
      this.step = t('registerService');
      await this.background.installRegistration(candidate);
      this.step = t('startService');
      await this.background.load(candidate);
      this.step = t('saveRegistration');
      await this.background.setService(candidate);
      this.step = t('checkService');
      await this.ready(candidate);
      this.step = t('commitUpgrade');
      await rm(this.journal);
    } catch (error) {
      let restored: boolean;
      try {
        restored = await this.recover(installIntent);
      } catch (recovery) {
        throw new PortalRuntimeError('restore-failed', {
          cause: new AggregateError([error, recovery]),
          path: this.journal,
        });
      }
      if (!restored)
        throw new PortalRuntimeError('restore-record-missing', {
          cause: error,
          path: this.journal,
        });
      throw new PortalRuntimeError('registration-restored', { cause: error });
    }
    await this.background.pruneServices(
      candidate,
      previous,
      settings,
      installIntent?.services.map((item) => item.service),
    );
    return { phase: 'updated', message: t('updated'), portalVersion: bundle.portalVersion };
  }
}
