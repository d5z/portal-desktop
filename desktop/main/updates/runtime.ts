import { createHash, randomUUID } from 'node:crypto';
import { chmod, copyFile, lstat, mkdir, readFile, stat } from 'node:fs/promises';
import { removeFile as rm } from '../platform/file-operations';
import path from 'node:path';
import { BackgroundPortal, atomic, contentHash, fingerprint, portalBinaryName, type Service } from '../portal/background';
import { unixRunner, windowsRunner } from '../portal/runner';
import type { Connection } from '../chat/connection';
import type { Settings } from '../../shared/types';
import { readPortalJson } from '../portal/read-json';
import { portalConfig } from '../portal/config';
import { ensurePortalRuntime, installedPortalRuntime, portalRuntimeId } from '../portal/task-runtime';
import { parse as parseToml } from 'smol-toml';
import type { InstallIntent } from './client-install';
import { PortalRuntimeError } from '../../shared/errors';

export interface RuntimeBundle { schema: 1; id: string; clientVersion: string; portalVersion: string; sha256: string; taskRuntimeId?: string; platform: string; arch: string }
interface Journal { schema: 1; previous: Service; candidate: Service; enabled: boolean; previousPlist?: string; external?: Service[] }
export interface RuntimeUpdateResult { phase: 'current' | 'updated' | 'skipped' | 'error'; message: string; portalVersion?: string }
export const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
export function compareVersions(left: string, right: string) {
  const parse = (value: string) => {
    const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(value);
    if (!match) throw new Error('无效的稳定版版本号。');
    return match.slice(1).map(Number);
  };
  const a = parse(left), b = parse(right);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  return 0;
}
export async function loadRuntimeBundle(resources: string): Promise<{ bundle: RuntimeBundle; binary: string }> {
  const manifest = path.join(resources, 'runtime-bundle.json');
  const invalidManifest = '安装包中的 Portal 版本清单无效。';
  const bundle = await readPortalJson<RuntimeBundle>(manifest, invalidManifest);
  if (bundle.schema !== 1 || bundle.platform !== process.platform || bundle.arch !== process.arch ||
      !/^[a-f0-9]{64}$/.test(bundle.sha256) || !/^[a-f0-9]{64}$/.test(bundle.id)) throw Object.assign(new Error(invalidManifest), { path: manifest });
  try { compareVersions(bundle.portalVersion, bundle.portalVersion); }
  catch (cause) { throw Object.assign(new Error(invalidManifest, { cause }), { path: manifest }); }
  const binary = path.join(resources, portalBinaryName());
  if (digest(await readFile(binary)) !== bundle.sha256) throw Object.assign(new Error('安装包内 Portal 校验失败，旧服务未修改。'), { path: binary });
  if (await portalRuntimeId(binary) !== bundle.taskRuntimeId) throw Object.assign(new Error('安装包内运行时版本与清单不一致。'), { path: manifest });
  return { bundle, binary };
}

// Only invoked under the main process mutation queue and Electron's profile lock.
// Journal precedes any stop; recovery always restores the old registration first.
export class RuntimeUpdater {
  private journal: string;
  step = '';
  switchingRuntime = false;
  constructor(private directory: string, private background: BackgroundPortal,
    private platform = process.platform,
    private ready: (service: Service) => Promise<void> = service => this.background.waitReady(service),
  ) { this.journal = path.join(directory, 'runtime-update.json'); }

  async recover(installIntent?: InstallIntent | null) {
    let transaction: Journal;
    const invalidJournal = '升级恢复记录损坏，请保留运行目录并检查日志。';
    try { transaction = await readPortalJson<Journal>(this.journal, invalidJournal); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
    if (transaction?.schema !== 1 || typeof transaction.previous?.root !== 'string' || typeof transaction.candidate?.root !== 'string') {
      throw Object.assign(new Error(invalidJournal), { path: this.journal });
    }
    const staging = this.background.runtimeDirectory;
    const candidateRoot = path.resolve(transaction.candidate.root);
    const invalidPath = () => Object.assign(new Error('升级恢复记录路径无效，未修改服务。'), { path: this.journal });
    if (!path.isAbsolute(transaction.candidate.root) || path.relative(staging, path.dirname(candidateRoot)) !== '' ||
        path.relative(transaction.previous.root, candidateRoot) === '' ||
        transaction.candidate.existing || transaction.candidate.kind || !path.isAbsolute(transaction.previous.root) ||
        transaction.candidate.label !== transaction.previous.label ||
        (transaction.candidate.file !== transaction.previous.file && transaction.candidate.file !== path.join(candidateRoot, 'launch.plist'))) {
      throw invalidPath();
    }
    transaction.candidate.root = candidateRoot;
    const candidate = await lstat(candidateRoot, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (candidate && !candidate.isDirectory()) throw invalidPath();
    if (candidate && !transaction.previous.existing && !transaction.previous.kind) {
      const previous = await stat(transaction.previous.root, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      // Path strings alone cannot identify aliases on case-insensitive macOS volumes.
      if (previous && previous.ino !== 0n && previous.dev === candidate.dev && previous.ino === candidate.ino) throw invalidPath();
    }
    if (transaction.external?.some(s => s.kind !== 'portable' || !s.binary || !path.isAbsolute(s.root) || !path.isAbsolute(s.binary))) throw new Error('独立 Portal 恢复记录无效。');
    transaction.enabled = installIntent?.services.find(item => item.service.root === transaction.previous.root &&
      item.service.label === transaction.previous.label)?.enabled ?? transaction.enabled;
    await this.restore(transaction, installIntent?.services.map(item => item.service));
    return true;
  }
  private async restore(t: Journal, pendingInstall?: Service[]) {
    // Never start the old engine until the candidate's entire service is stopped.
    await this.background.unload(t.candidate);
    await this.background.recordCandidateDiagnostics(t.candidate.root);
    if (t.previous.existing || t.previous.kind === 'portable') {
      // Old migration journals can survive an app update. Keep their files,
      // but never resume an independent engine or its guardian.
      await this.background.forget();
      await rm(this.journal);
      return;
    }
    if (this.platform === 'darwin') {
      if (t.previousPlist === undefined) throw new Error('旧服务登记备份缺失。');
      await atomic(t.previous.file, t.previousPlist);
      if (t.candidate.file !== t.previous.file) await rm(t.candidate.file, { force: true });
    } else await this.background.installRegistration(t.previous);
    if (t.enabled) await this.background.load(t.previous);
    else if (this.platform === 'win32') await this.background.unload(t.previous);
    await this.background.setService(t.previous);
    await rm(this.journal);
    // Keep files until recovery is committed; never delete the original config.
    await this.background.discardCandidate(t.candidate, t.previous, pendingInstall);
  }
  async sync(binary: string, bundle: RuntimeBundle, settings: Settings, connection: Connection, installIntent?: InstallIntent | null): Promise<RuntimeUpdateResult> {
    this.switchingRuntime = false;
    const previous = this.background.installedService;
    if (!previous || previous.existing || previous.kind === 'portable') return { phase: 'skipped', message: '尚未安装客户端管理的后台服务。' };
    this.switchingRuntime = previous.bundleId !== bundle.id;
    this.step = '校验引擎并准备任务运行时';
    const sourceBytes = await readFile(binary);
    if (digest(sourceBytes) !== bundle.sha256) throw Object.assign(new Error('Portal 文件校验失败，旧服务未修改。'), { path: binary });
    const runtime = bundle.taskRuntimeId ? installedPortalRuntime(this.directory, bundle.taskRuntimeId) : undefined;
    // A client release owns one tested engine/runner pair. Preserve the user's
    // configuration, but always activate the binary covered by this manifest.
    const previousBinary = path.join(previous.root, portalBinaryName(this.platform));
    if (previous.bundleId === bundle.id && this.background.usesManagedLayout(previous)) {
      const installed = await readFile(previousBinary)
        .catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
      if (installed && digest(installed) === bundle.sha256 && previous.runtimeId === bundle.taskRuntimeId &&
          (!runtime || previous.environment?.HEART_PORTAL_RUNTIME_DIR === runtime)) {
        if (bundle.taskRuntimeId) await ensurePortalRuntime(binary, this.directory, bundle.taskRuntimeId);
        if (this.platform === 'darwin') await this.background.pruneServices(previous, null, settings, installIntent?.services.map(item => item.service));
        return { phase: 'current', message: '客户端、Portal 与守护程序已同步。', portalVersion: bundle.portalVersion };
      }
    }
    this.switchingRuntime = true;
    let config = settings.portalConfigPath || previous.configPath || path.join(previous.root, 'portal.toml');
    this.step = '读取并校验原 Portal 配置';
    // Missing ownership metadata is not proof that a legacy TOML is disposable.
    // Validate before stopping the service; never silently replace an unreadable
    // or malformed custom configuration with defaults.
    const contents = await readFile(config, 'utf8');
    try { parseToml(contents.replace(/^\uFEFF/, '')); }
    catch { throw Object.assign(new Error('原 Portal 配置无效，请修复配置后重试升级；旧服务未修改。'), { path: config }); }
    // Refresh only an untouched client-generated config. Imported/edited files
    // keep their exact bytes, including an explicit screenshot opt-out.
    const generatedConfig =
      ((previous.generatedConfig !== false && (!settings.portalConfigPath || settings.portalConfigPath === previous.configPath)) &&
        [portalConfig(settings), portalConfig(settings).replace('screenshot = true', 'screenshot = false')].includes(contents));
    const wasEnabled = installIntent?.services.find(item => item.service.root === previous.root &&
      item.service.label === previous.label)?.enabled ?? (await this.background.refresh()).enabled;
    const root = path.join(this.background.runtimeDirectory, randomUUID());
    if (generatedConfig) config = path.join(root, 'portal.toml');
    const environment: Record<string, string> = { ...previous.environment, HEART_PORTAL_CLIENT_FILE: path.join(this.directory, '.portal-client.json'), ...(runtime ? { HEART_PORTAL_RUNTIME_DIR: runtime } : {}) };
    if (!runtime) delete environment.HEART_PORTAL_RUNTIME_DIR;
    const candidate: Service = { label: previous.label, file: previous.file, root, existing: false, beingEndpoint: previous.beingEndpoint,
      ...await this.background.macRegistration(previous, sourceBytes, previous.bundleId === bundle.id ? bundle.sha256 : undefined),
      name: settings.portalName, environment, bundleId: bundle.id, runtimeId: bundle.taskRuntimeId, configPath: config, generatedConfig: Boolean(generatedConfig), cwd: settings.workspace,
      fingerprint: fingerprint({ ...settings, portalConfigPath: config }, connection) };
    this.step = '暂存新引擎、凭据和服务配置';
    await mkdir(root, { recursive: true, mode: 0o700 });
    try {
      if (bundle.taskRuntimeId) await ensurePortalRuntime(binary, this.directory, bundle.taskRuntimeId);
      if (generatedConfig) {
        const contents = portalConfig(settings);
        await atomic(config, contents);
        if (this.platform === 'darwin') candidate.generatedConfigHash = contentHash(contents);
      }
      // Preserve stored credentials exactly for already-owned services.
      await copyFile(path.join(previous.root, this.platform === 'win32' ? 'connection.dpapi' : 'connection.url'), path.join(root, this.platform === 'win32' ? 'connection.dpapi' : 'connection.url'));
      const launchSettings = { ...settings, portalConfigPath: config };
      await atomic(path.join(root, this.platform === 'win32' ? 'run.ps1' : 'run.sh'), this.platform === 'win32'
        ? '\ufeff' + windowsRunner(root, config, launchSettings, candidate.environment) : unixRunner(root, config, launchSettings, this.background.macExecutable, candidate.environment));
      const target = path.join(root, portalBinaryName(this.platform));
      await copyFile(binary, target); await chmod(target, 0o700);
      if (digest(await readFile(target)) !== bundle.sha256) throw Object.assign(new Error('暂存 Portal 校验失败。'), { path: target });
      await atomic(path.join(root, 'runtime-bundle.json'), JSON.stringify(bundle));
      const transaction: Journal = { schema: 1, previous, candidate, enabled: wasEnabled,
        ...(this.platform === 'darwin' ? { previousPlist: await readFile(previous.file, 'utf8') } : {}) };
      this.step = '写入升级恢复记录';
      await atomic(this.journal, JSON.stringify(transaction));
    } catch (error) {
      await this.background.discardCandidate(candidate, previous, installIntent?.services.map(item => item.service), settings);
      throw error;
    }
    try {
      this.step = '停止旧服务';
      await this.background.unload(previous);
      this.step = '注册新服务';
      await this.background.installRegistration(candidate);
      this.step = '启动新服务';
      await this.background.load(candidate);
      this.step = '保存新服务登记';
      await this.background.setService(candidate);
      this.step = '检查新服务是否就绪';
      await this.ready(candidate);
      this.step = '提交升级并移除恢复记录';
      await rm(this.journal);
    } catch (error) {
      let restored: boolean;
      try { restored = await this.recover(installIntent); }
      catch (recovery) { throw new PortalRuntimeError('restore-failed', { cause: new AggregateError([error, recovery]), path: this.journal }); }
      if (!restored) throw new PortalRuntimeError('restore-record-missing', { cause: error, path: this.journal });
      throw new PortalRuntimeError('registration-restored', { cause: error });
    }
    await this.background.pruneServices(candidate, previous, settings, installIntent?.services.map(item => item.service));
    return { phase: 'updated', message: '旧 Portal 和守护已停止，已按原配置启动当前引擎与新守护。', portalVersion: bundle.portalVersion };
  }
}
