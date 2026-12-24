import { t } from '../locales/portal';
import { access, chmod, copyFile, lstat, mkdir, readFile } from 'node:fs/promises';
import { writeFileAtomically, removeFile as rm } from '../platform/file-operations';
import { randomUUID } from 'node:crypto';
import type { Connection } from '../chat/connection';
import {
  contentHash,
  permissionSubject,
  fingerprint,
  serviceLabel,
  type Service,
  type ServiceRegistration,
} from './service-record';
import { readCandidateDiagnostics, readServiceStatus } from './service-status';
import { retainedServices, protectedServicePaths, pruneMacHistory } from './service-history';
import {
  windowsServiceStatus,
  windowsServiceRegistration,
  windowsServiceShutdown,
} from './windows-service';
import { constants } from 'node:fs';
import {
  macExecutable,
  macRuntimeActivation,
  portalBinaryName,
  serviceDirectory,
  sh,
} from './executable';
import os from 'node:os';
import path from 'node:path';
import { portalConfig } from './config';
import { portalMessage, readPortalSample, readPortalReady } from './status';
import type { BackgroundState, PortalState } from '../../shared/host/portal';
import type { Settings } from '../../shared/types';
import {
  ensurePortalRuntime,
  installedPortalRuntime,
  isRuntimeId,
  portalRuntimeId,
  prunePortalRuntimes,
} from './task-runtime';
import { command, portableCommand, ps, windowsPowerShellScript, type Command } from './command';
import {
  launchAgent,
  macConnectionExport,
  unixRunner,
  windowsRunner,
  writeCommandSwitch,
} from './runner';

export class BackgroundPortal {
  onCandidateDiagnostics?: (root: string, logs: Record<string, string>) => void;
  onCleanupError: (target: string, outcome: string, error: unknown) => void = (
    target,
    outcome,
    error,
  ) => console.warn(outcome, target, error);
  private service: Service | null = null;
  private connection: Connection | null = null;
  private launcherSource?: string;
  private stoppedSince?: number;
  state: BackgroundState;
  readonly label: string;
  get runtimeDirectory() {
    return serviceDirectory(this.directory);
  }
  get macExecutable() {
    return macExecutable(this.directory);
  }
  constructor(
    private directory: string,
    private run: Command = command,
    private platform = process.platform,
    private home = os.homedir(),
  ) {
    this.label = serviceLabel(directory);
    this.state = {
      supported: ['darwin', 'win32'].includes(platform),
      installed: false,
      enabled: false,
      running: false,
      existing: false,
      ...portalMessage(
        ['darwin', 'win32'].includes(platform) ? 'backgroundOff' : 'backgroundPlatforms',
      ),
    };
  }
  private get domain() {
    return `gui/${process.getuid?.() ?? 0}`;
  }
  private async removeRetiredDirectory(target: string, outcome: string) {
    await rm(target, { recursive: true, force: true }).catch((error) =>
      this.onCleanupError(target, outcome, error),
    );
  }
  private async cleanPreviousRuntime(previous: Service, current: Service, outcome: string) {
    if (
      path.relative(previous.root, current.root) !== '' &&
      path.relative(path.dirname(path.resolve(previous.root)), this.runtimeDirectory) === ''
    ) {
      const oldRoot = await lstat(previous.root).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') this.onCleanupError(previous.root, outcome, error);
        return null;
      });
      if (oldRoot?.isDirectory())
        await this.removeRetiredDirectory(path.join(previous.root, 'portal-runtime'), outcome);
      else if (oldRoot) this.onCleanupError(previous.root, outcome, new Error(t('oldPathInvalid')));
    }
    if (previous.runtimeId && previous.runtimeId !== current.runtimeId) {
      if (!isRuntimeId(previous.runtimeId)) {
        this.onCleanupError(
          path.join(this.directory, 'portal-service.json'),
          outcome,
          new Error(t('oldRuntimeIdInvalid')),
        );
        return;
      }
      await this.removeRetiredDirectory(
        installedPortalRuntime(this.directory, previous.runtimeId),
        outcome,
      );
    }
  }
  async recordCandidateDiagnostics(root: string) {
    if (!this.onCandidateDiagnostics) return;

    this.onCandidateDiagnostics(root, await readCandidateDiagnostics(root, this.connection));
  }
  async observe() {
    // An observation must not overwrite live state while start/stop changes it.
    const observer = new BackgroundPortal(this.directory, this.run, this.platform, this.home);
    observer.service = this.service && { ...this.service };
    observer.connection = this.connection;
    observer.state = { ...this.state };
    observer.stoppedSince = this.stoppedSince;
    const portal = await observer.portalState();
    return { portal, background: observer.state, stoppedSince: observer.stoppedSince };
  }
  acceptObservation(value: Awaited<ReturnType<BackgroundPortal['observe']>>) {
    this.state = value.background;
    this.stoppedSince = value.stoppedSince;
  }
  private powershell(script: string, input?: string) {
    return this.run(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
        Buffer.from(windowsPowerShellScript(script), 'utf16le').toString('base64'),
      ],
      input,
    );
  }
  async discover(settings: Settings, connection: Connection | null) {
    this.connection = connection;
    this.launcherSource = settings.portalBinary;
    try {
      this.service = JSON.parse(
        await readFile(path.join(this.directory, 'portal-service.json'), 'utf8'),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    // Old adoption records are configuration sources, never runtime ownership.
    if (
      this.service &&
      (this.service.existing || this.service.kind || this.service.label !== this.label)
    )
      this.service = null;
    if (this.service && this.platform === 'darwin' && this.service.kind !== 'portable') {
      try {
        await access(this.service.file);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') this.service = null;
        else throw error;
      }
    }
    // Older records lack the endpoint. Only infer it when the complete launch
    // configuration (including connection credentials) still matches.
    if (
      this.service &&
      !this.service.beingEndpoint &&
      connection &&
      this.service.fingerprint === fingerprint(settings, connection)
    ) {
      this.service.beingEndpoint = connection.endpoint;
    }
    return this.refresh();
  }
  async refresh(service = this.service): Promise<BackgroundState> {
    if (!service) return this.state;
    let enabled = false,
      running = false,
      loaded = true,
      pid: number | undefined;
    if (service.kind === 'portable') {
      const status = JSON.parse(
        await portableCommand(service.binary!, 'status', this.platform, this.run),
      );
      running =
        this.platform === 'win32'
          ? Boolean(status.ready)
          : Array.isArray(status.portal_pids) &&
            status.portal_pids.length === 1 &&
            Boolean(status.supervisor || status.launchagent_loaded);
      enabled = running;
      pid = running ? (this.platform === 'win32' ? status.pid : status.portal_pids[0]) : undefined;
    } else if (this.platform === 'darwin') {
      await access(service.file); // Missing registration must not be presented as healthy.
      const disabled = await this.run('/bin/launchctl', ['print-disabled', this.domain]);
      const entry = disabled.split('\n').find((line) => line.includes(`"${service.label}"`));
      enabled = !entry || !/=>\s*(?:true|disabled)\b/.test(entry);
      const status = await this.run('/bin/launchctl', [
        'print',
        `${this.domain}/${service.label}`,
      ]).catch(() => '');
      loaded = Boolean(status);
      enabled = enabled && loaded;
      running = /state = running/.test(status);
      pid = Number(status.match(/\bpid = (\d+)/)?.[1]) || undefined;
    } else if (this.platform === 'win32') {
      const status = JSON.parse(await this.powershell(windowsServiceStatus(service)));
      loaded = status.loaded !== false;
      enabled = status.enabled;
      running = status.running;
      if (running) pid = Number(status.pid) || undefined;
    }
    this.state = {
      supported: this.state.supported,
      installed: true,
      enabled,
      running,
      existing: service.existing,
      label: service.label,
      pid,
      ...portalMessage(!loaded ? 'restoreService' : enabled ? 'serviceEnabled' : 'serviceDisabled'),
    };
    if (!enabled || running) this.stoppedSince = undefined;
    else this.stoppedSince ??= Date.now();
    return this.state;
  }
  async portalState(): Promise<PortalState> {
    await this.refresh();
    if (!this.service)
      return {
        phase: 'stopped',
        message: this.state.message,
        messageKey: this.state.messageKey,
        logs: [],
      };

    return readServiceStatus(this.service, this.state, this.connection, this.stoppedSince);
  }
  async waitReady(service: Service) {
    const deadline = Date.now() + 25_000;
    let identity = '',
      since = 0;
    while (Date.now() < deadline) {
      const state = await this.refresh(service);
      const nonce = await readFile(path.join(service.root, '.portal-status-nonce'), 'utf8').catch(
        () => '',
      );
      const sample =
        state.running && state.pid
          ? await readPortalSample(
              path.join(service.root, '.portal-connection-status.json'),
              state.pid,
              nonce.trim(),
            )
          : null;
      // Cloud availability is not an installation health test.
      if (
        state.running &&
        state.pid &&
        (!sample || !['starting', 'invalid'].includes(sample.state)) &&
        ((sample && !sample.native) ||
          (await readPortalReady(
            path.join(service.root, '.portal-ready.json'),
            state.pid,
            nonce.trim(),
          )))
      ) {
        const current = `${state.pid}:${sample?.boot_id || nonce.trim()}`;
        if (identity !== current) {
          identity = current;
          since = Date.now();
        }
        if (Date.now() - since >= 2000) return;
      } else {
        identity = '';
        since = 0;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error(t('startupCheckFailed'));
  }
  usesManagedLayout(service: Service) {
    if (this.platform === 'win32') return service.liveCommands === true;
    return (
      this.platform !== 'darwin' ||
      (service.binary === this.macExecutable && service.rollback !== undefined)
    );
  }
  // Persist one complete previous registration without linking older generations.
  async macRegistration(previous: Service | null, newEngine: Buffer, sameBundleHash?: string) {
    if (this.platform !== 'darwin') return {};
    const executable = { binary: this.macExecutable, engineSha256: contentHash(newEngine) };
    if (!previous) return { ...executable, rollback: null };
    const { rollback, ...active } = previous;
    const engineFile = (service: ServiceRegistration) =>
      path.join(service.root, portalBinaryName(this.platform));
    const readEngine = (file: string) =>
      readFile(file).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
    const usable = (bytes: Buffer | null, sha?: string) =>
      Boolean(bytes?.length && (!sha || contentHash(bytes) === sha));
    const expected = sameBundleHash || active.engineSha256;
    if (usable(await readEngine(engineFile(active)), expected))
      return { ...executable, rollback: active };

    // A damaged slot must not displace the last good backup. If we still have
    // verified bytes for that slot, repair it before taking down its registration
    // so a failed replacement can also resume the exact pre-update service.
    let repaired = false;
    if (expected) {
      const bytes =
        expected === executable.engineSha256 ? newEngine : await readEngine(this.macExecutable);
      if (bytes && usable(bytes, expected)) {
        await writeFileAtomically(engineFile(active), bytes, 0o700);
        repaired = true;
      }
    }
    if (rollback && usable(await readEngine(engineFile(rollback)), rollback.engineSha256))
      return { ...executable, rollback };
    return { ...executable, rollback: repaired ? active : null };
  }
  async pruneServices(
    current: Service,
    previous: Service | null,
    settings: Settings,
    pendingInstall: Service[] = [],
  ) {
    if (this.platform !== 'darwin') {
      if (previous) await this.cleanPreviousRuntime(previous, current, t('cleanupFailed'));
      return;
    }
    try {
      await pruneMacHistory(this.directory, current, previous, settings, pendingInstall);
    } catch (error) {
      // Readiness and registration have already committed. Retry maintenance
      // on the next sync/start without rolling back a healthy service.
      this.onCleanupError(this.runtimeDirectory, t('cleanupPending'), error);
    }
  }
  async discardCandidate(
    candidate: Service,
    previous: Service | null,
    pendingInstall: Service[] = [],
    settings?: Settings,
  ) {
    await this.removeRetiredDirectory(candidate.root, t('candidateCleanupFailed'));
    if (this.platform === 'darwin' && candidate.runtimeId) {
      const retained = retainedServices(previous, pendingInstall);
      try {
        await prunePortalRuntimes(
          this.directory,
          new Set(retained.map((service) => service.runtimeId)),
          await protectedServicePaths(retained, settings),
          candidate.runtimeId,
        );
      } catch (error) {
        // The restored service has committed. Normal cache reconciliation retries cleanup.
        this.onCleanupError(
          installedPortalRuntime(this.directory, candidate.runtimeId),
          t('candidateCleanupPending'),
          error,
        );
      }
    }
  }
  async enable(
    settings: Settings,
    connection: Connection,
    restart = false,
    pendingInstall: Service[] = [],
  ) {
    this.launcherSource = settings.portalBinary;
    if (!this.state.supported) throw new Error(this.state.message);
    this.connection = connection;
    const signature = fingerprint(settings, connection);
    const previous = this.service;
    if (previous?.existing || previous?.kind === 'portable') throw new Error(t('stopPrevious'));
    // Settings can stay identical while a development rebuild replaces the engine.
    // Compare the actual installed copy, including services written by older clients.
    const sourceBytes = await readFile(settings.portalBinary);
    const installedBytes =
      previous && previous.fingerprint === signature
        ? await readFile(path.join(previous.root, portalBinaryName(this.platform))).catch(
            (error: NodeJS.ErrnoException) => {
              if (error.code === 'ENOENT') return null;
              throw error;
            },
          )
        : null;
    const runtimeId = await portalRuntimeId(settings.portalBinary);
    const runtime = runtimeId ? installedPortalRuntime(this.directory, runtimeId) : undefined;
    const installedRuntimeId = previous?.runtimeId;
    if (
      previous &&
      this.usesManagedLayout(previous) &&
      installedBytes?.equals(sourceBytes) &&
      runtimeId === installedRuntimeId &&
      (!runtime || previous.environment?.HEART_PORTAL_RUNTIME_DIR === runtime)
    ) {
      if (runtimeId) await ensurePortalRuntime(settings.portalBinary, this.directory, runtimeId);
      if (restart && (await this.refresh()).enabled) await this.unload(previous);
      try {
        await this.load(previous);
        await this.waitReady(previous);
      } catch (error) {
        await this.disable();
        throw error;
      }
      if (this.platform === 'darwin')
        await this.pruneServices(previous, null, settings, pendingInstall);
      return this.state;
    }
    await access(
      settings.portalBinary,
      this.platform === 'win32' ? constants.F_OK : constants.X_OK,
    );
    if (settings.portalConfigPath) await access(settings.portalConfigPath, constants.R_OK);
    const root = path.join(this.runtimeDirectory, randomUUID());
    let registrationChanged = false;
    let wasEnabled = false;
    let oldPlist: string | undefined;
    const service: Service = {
      label: this.label,
      root,
      existing: false,
      name: settings.portalName,
      beingEndpoint: connection.endpoint,
      fingerprint: signature,
      runtimeId,
      ...(await this.macRegistration(previous, sourceBytes)),
      environment: {
        HEART_PORTAL_PERMISSION_SUBJECT: permissionSubject(connection),
        HEART_PORTAL_WORKSPACE: settings.workspace,
        HEART_PORTAL_SHARED_WORKSPACE: connection.sharedWorkspace
          ? JSON.stringify(connection.sharedWorkspace)
          : '',
        HEART_PORTAL_CLIENT_FILE: path.join(this.directory, '.portal-client.json'),
        ...(runtime ? { HEART_PORTAL_RUNTIME_DIR: runtime } : {}),
      },
      file:
        this.platform === 'darwin'
          ? path.join(this.home, 'Library/LaunchAgents', this.label + '.plist')
          : '',
    };
    await mkdir(root, { recursive: true, mode: 0o700 });
    try {
      if (runtimeId) await ensurePortalRuntime(settings.portalBinary, this.directory, runtimeId);
      const config = settings.portalConfigPath || path.join(root, 'portal.toml');
      service.configPath = config;
      service.generatedConfig = !settings.portalConfigPath;
      service.cwd = settings.workspace;
      if (!settings.portalConfigPath) {
        const contents = portalConfig(settings);
        await writeFileAtomically(config, contents);
        service.generatedConfigHash = contentHash(contents);
      }

      await this.protectCredential(root, connection);
      if (this.platform === 'darwin') {
        await writeFileAtomically(
          path.join(root, 'run.sh'),
          unixRunner(root, config, settings, this.macExecutable, service.environment),
        );
        oldPlist = await readFile(service.file, 'utf8').catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error;
          return undefined;
        });
      } else {
        await this.prepareWindowsRunner(service, config, settings);
      }
      const binary = path.join(root, portalBinaryName(this.platform));
      await copyFile(settings.portalBinary, binary);
      await chmod(binary, 0o700);
      if (!(await readFile(binary)).equals(sourceBytes)) throw new Error(t('engineChanged'));
      if (previous) {
        wasEnabled = (await this.refresh()).enabled;
        await this.unload(previous);
      }
      registrationChanged = true;

      await this.installRegistration(service);
      await this.load(service);
      // launchd can accept a job before its runner has activated the binary.
      await this.waitReady(service);
      await writeFileAtomically(
        path.join(this.directory, 'portal-service.json'),
        JSON.stringify(service),
      );
    } catch (error) {
      if (registrationChanged) {
        await this.unload(service);
        if (this.platform === 'darwin') {
          if (oldPlist) await writeFileAtomically(service.file, oldPlist);
          else await rm(service.file, { force: true });
        } else if (previous) await this.registerWindows(previous);
        else
          await this.powershell(
            `Unregister-ScheduledTask -TaskName ${ps(service.label)} -Confirm:$false`,
          ).catch(() => {});
        if (previous && wasEnabled) await this.load(previous);
        else if (previous && this.platform === 'win32') await this.unload(previous);
      }
      if (previous) await this.refresh();
      else
        this.state = {
          supported: true,
          installed: false,
          enabled: false,
          running: false,
          existing: false,
          message: t('installFailed'),
        };
      await this.discardCandidate(service, previous, pendingInstall, settings);
      throw error;
    }
    this.service = service;
    await this.pruneServices(service, previous, settings, pendingInstall);
    return this.state;
  }
  async prepareWindowsRunner(service: Service, config: string, settings: Settings) {
    await writeCommandSwitch(service.root, settings.allowExec);
    await writeFileAtomically(
      path.join(service.root, 'run.ps1'),
      '\ufeff' + windowsRunner(service.root, config, settings, service.environment),
    );
    service.liveCommands = true;
  }

  async registerWindows(service: Service) {
    const launcher = path.join(service.root, 'portal-background-v1.exe');
    try {
      await access(launcher);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      await this.run(this.launcherSource || path.join(service.root, 'heart-portal.exe'), [
        '--export-windows-launcher',
        launcher,
      ]);
    }

    await this.powershell(windowsServiceRegistration(service, launcher));
  }
  async load(service: Service) {
    if (service.existing || service.kind || service.label !== this.label)
      throw new Error(t('clientOnly'));
    if (this.platform === 'darwin') {
      if (!service.binary && path.dirname(service.root) === this.runtimeDirectory) {
        // Rollback can reload a pre-migration runner. Keep its original launch
        // arguments and environment, switching just its final exec to the stable path.
        const runner = path.join(service.root, 'run.sh');
        const source = path.join(service.root, portalBinaryName(this.platform));
        const oldExec = `\nexec ${sh(source)} `;
        const script = await readFile(runner, 'utf8');
        if (script.includes(oldExec) && script.includes(macConnectionExport(service.root))) {
          await writeFileAtomically(
            runner,
            script.replace(
              oldExec,
              () =>
                `\n${macRuntimeActivation(source, this.macExecutable)}exec ${sh(this.macExecutable)} `,
            ),
          );
        }
      }
      await this.run('/bin/launchctl', ['enable', `${this.domain}/${service.label}`]);
      const status = await this.run('/bin/launchctl', [
        'print',
        `${this.domain}/${service.label}`,
      ]).catch(() => '');
      const loaded = Boolean(status);
      if (!service.existing && !/state = running/.test(status)) await this.resetRecovery(service);
      if (!loaded) {
        // bootout can return while launchd is still releasing the old job.
        for (let attempt = 0; ; attempt++) {
          try {
            await this.run('/bin/launchctl', ['bootstrap', this.domain, service.file]);
            break;
          } catch (error) {
            if (attempt >= 19 || !/\(5\)/.test(String(error))) throw error;
            // A previous shutdown may leave a persistent disabled override,
            // even after our initial enable. Error 5 also has other causes:
            // only repair this exact label when launchd reports it disabled.
            const disabled = await this.run('/bin/launchctl', [
              'print-disabled',
              this.domain,
            ]).catch(() => '');
            const entry = disabled.split('\n').find((line) => line.includes(`"${service.label}"`));
            if (entry && /=>\s*(?:true|disabled)\b/.test(entry)) {
              await this.run('/bin/launchctl', ['enable', `${this.domain}/${service.label}`]);
            }
            await new Promise((resolve) => setTimeout(resolve, 500));
          }
        }
      } else if (!/state = running/.test(status)) {
        // A loaded launchd job may have stopped after a terminal startup error.
        await this.run('/bin/launchctl', ['kickstart', `${this.domain}/${service.label}`]);
      }
    } else {
      const result = await this.powershell(`$t=Find-PortalTask ${ps(service.label)};
if (-not $t) { 'Missing' }
elseif ($t.Actions[0].Execute -ne ${ps(path.join(service.root, 'portal-background-v1.exe'))}) { 'Legacy:' + [string]$t.State }
else { [string]$t.State }`);
      const status = result.trim().replace(/^Legacy:/, '');
      if (status === 'Missing' || result.trim().startsWith('Legacy:')) {
        if (service.existing) throw new Error(t('scheduledTaskMissing'));
        // Recreate only the client's saved runtime when explicitly loading it.
        // A read-only status query never creates a task or enables login startup.
        for (const file of ['run.ps1', 'heart-portal.exe', 'connection.dpapi'])
          await access(path.join(service.root, file));
        await this.registerWindows(service);
      }
      if (status.trim() !== 'Running' && !service.existing) await this.resetRecovery(service);
      await this.powershell(
        `Enable-ScheduledTask -TaskName ${ps(service.label)} | Out-Null; Start-ScheduledTask -TaskName ${ps(service.label)}`,
      );
    }
  }
  private async resetRecovery(service: Service) {
    this.stoppedSince = undefined;
    await rm(path.join(service.root, '.portal-start-attempt'), { force: true });
    // Removing this marker may wake launchd immediately, so clear the budget first.
    await rm(path.join(service.root, '.portal-start-failure'), { force: true });
  }
  async unload(service: Service) {
    if (service.kind === 'portable') {
      await portableCommand(service.binary!, 'stop', this.platform, this.run);
      const status = JSON.parse(
        await portableCommand(service.binary!, 'status', this.platform, this.run),
      );
      if (
        status.supervisor ||
        status.portal_pids?.length ||
        status.launchagent_loaded ||
        status.supervised ||
        status.ready
      )
        throw new Error(t('previousActive'));
      return;
    }
    if (this.platform === 'darwin') {
      await this.run('/bin/launchctl', ['disable', `${this.domain}/${service.label}`]);
      const registration = await this.run('/bin/launchctl', [
        'print',
        `${this.domain}/${service.label}`,
      ]).catch(() => '');
      const loaded = Boolean(registration);
      const pid = registration.match(/\bpid = (\d+)/)?.[1];
      const identity = pid
        ? await this.run('/bin/ps', ['-p', pid, '-o', 'lstart=,comm=']).then(
            (s) => s.trim(),
            () => '',
          )
        : '';
      if (loaded) {
        await this.run('/bin/launchctl', ['bootout', `${this.domain}/${service.label}`]);
        for (let attempt = 0; ; attempt++) {
          const present = await this.run('/bin/launchctl', [
            'print',
            `${this.domain}/${service.label}`,
          ]).then(
            () => true,
            () => false,
          );
          if (!present) break;
          if (attempt >= 60) throw new Error(t('switchAborted'));
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
      // A removed launchd registration is not proof that its engine exited.
      // Wait for that exact process identity before replacing or starting it.
      if (pid && identity)
        for (let attempt = 0; ; attempt++) {
          const current = await this.run('/bin/ps', ['-p', pid, '-o', 'lstart=,comm=']).then(
            (s) => s.trim(),
            () => '',
          );
          if (current !== identity) break;
          if (attempt >= 120) throw new Error(t('installAborted'));
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
    } else await this.powershell(windowsServiceShutdown(service));
  }
  get installedService(): Service | null {
    return this.service;
  }
  async forget() {
    // Release an already-stopped adopted service; retain its files and registration.
    await rm(path.join(this.directory, 'portal-service.json'), { force: true });
    this.service = null;
    this.stoppedSince = undefined;
    this.state = {
      supported: this.state.supported,
      installed: false,
      enabled: false,
      running: false,
      existing: false,
      ...portalMessage('waiting'),
    };
  }
  async setService(service: Service) {
    await writeFileAtomically(
      path.join(this.directory, 'portal-service.json'),
      JSON.stringify(service),
    );
    if (this.service?.root !== service.root) this.stoppedSince = undefined;
    this.service = service;
    return this.refresh();
  }
  async installRegistration(service: Service) {
    if (this.platform === 'darwin')
      await writeFileAtomically(service.file, launchAgent(service.label, service.root));
    else await this.registerWindows(service);
  }
  async protectCredential(root: string, connection: Connection) {
    if (this.platform === 'darwin')
      await writeFileAtomically(path.join(root, 'connection.url'), connection.link);
    else {
      const encrypted = await this.powershell(
        `[Console]::In.ReadToEnd() | ConvertTo-SecureString -AsPlainText -Force | ConvertFrom-SecureString`,
        connection.link,
      );
      await writeFileAtomically(path.join(root, 'connection.dpapi'), encrypted.trim());
    }
  }
  async disable() {
    if (this.service) await this.unload(this.service);
    return this.refresh();
  }
  async restart() {
    if (!this.service || !this.state.enabled) throw new Error(t('notEnabled'));
    await this.unload(this.service);
    await this.load(this.service);
    return this.refresh();
  }
}
