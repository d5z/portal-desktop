import { TOWN_ENABLED } from '../../shared/environment';
import { t } from '../locales/kits';
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
  rename,
  access,
} from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import path from 'node:path';
import { x as extract } from 'tar';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import { createGunzip } from 'node:zlib';
import { homeKitBundlePath, type HomeKitPreparation } from '../../shared/home/api';
import { TOWN_ORIGIN, TownClient } from '../../shared/town/client';
import { readKit, kitLocation } from './catalog';
import type { KitRuntime } from './runtime';
import { redact } from '../chat/connection';
import { managedRuntimeEnvironment } from '../platform/runtime-environment';
import { groveEntryKind } from '../../shared/plugins/manifest';
import type { Settings } from '../../shared/types';
import type { KitInstallPlan, KitInstallInput } from '../../shared/host/tools';

const MAX_DOWNLOAD = 64 * 1024 * 1024;
const MAX_FILES = 20000;
const MAX_UNPACKED = 256 * 1024 * 1024;
const hosts = new Set([
  ...(TOWN_ENABLED ? [new URL(TOWN_ORIGIN).hostname] : []),
  'github.com',
  'codeload.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);
const exists = (file: string) =>
  access(file).then(
    () => true,
    () => false,
  );
export function dotenv(values: Record<string, string>) {
  const quote = (value: string) =>
    `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n').replaceAll('\r', '\\r').replaceAll('\t', '\\t')}"`;
  return (
    Object.entries(values)
      .filter(([, value]) => value)
      .map(([name, value]) => `${name}=${quote(value)}`)
      .join('\n') + '\n'
  );
}
export function archivePath(value: string) {
  const name = value.replace(/^(\.\/)+/, '').replace(/\/$/, '');
  if (!name || name === '.') return '';
  if (
    path.posix.isAbsolute(name) ||
    path.win32.isAbsolute(name) ||
    /[\\:\x00-\x1f]/.test(name) ||
    name
      .split('/')
      .some(
        (p) =>
          !p ||
          p === '..' ||
          p === '.' ||
          /[. ]$/.test(p) ||
          /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(p),
      )
  )
    throw new Error(t('unsafeArchivePath'));
  return name;
}
export async function unpackKit(buffer: Buffer, directory: string, manifestFile = 'manifest.json') {
  if (buffer[0] !== 0x1f || buffer[1] !== 0x8b) throw new Error(t('invalidArchive'));
  let count = 0,
    bytes = 0;
  const seen = new Set<string>();
  await mkdir(directory, { recursive: true, mode: 0o700 });
  let expanded = 0;
  const limit = new Transform({
    transform(chunk, _encoding, callback) {
      expanded += chunk.length;
      callback(
        expanded > MAX_UNPACKED + 32 * 1024 * 1024 ? new Error(t('unpackLimit')) : null,
        chunk,
      );
    },
  });
  const tarFile = path.join(path.dirname(directory), '.beings-archive-' + randomUUID() + '.tar');
  let violation: Error | undefined;
  try {
    await pipeline(
      Readable.from([buffer]),
      createGunzip(),
      limit,
      createWriteStream(tarFile, { mode: 0o600, flags: 'wx' }),
    );
    await extract({
      file: tarFile,
      cwd: directory,
      strict: true,
      preservePaths: false,
      umask: 0o077,
      noChmod: true,
      filter: (name, entry) => {
        if (violation) return false;
        try {
          const normalized = archivePath(name);
          if (!('type' in entry) || !['File', 'Directory', 'OldFile'].includes(entry.type))
            throw new Error(t('archiveSpecialFiles'));
          if (!normalized) return false;
          const key = normalized.toLowerCase();
          if (seen.has(key)) throw new Error(t('duplicateFiles'));
          seen.add(key);
          if (
            ++count > MAX_FILES ||
            !Number.isSafeInteger(entry.size) ||
            entry.size < 0 ||
            (bytes += entry.size) > MAX_UNPACKED
          )
            throw new Error(t('archiveLimit'));
          return true;
        } catch (error) {
          violation = error as Error;
          return false;
        }
      },
    });
    if (violation) throw violation;
  } finally {
    await rm(tarFile, { force: true });
  }
  if (await exists(path.join(directory, manifestFile))) return directory;
  const entries = await readdir(directory, { withFileTypes: true });
  const folders = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.'));
  if (folders.length === 1 && (await exists(path.join(directory, folders[0].name, manifestFile))))
    return path.join(directory, folders[0].name);
  throw new Error(t('manifestMissing', { manifestFile }));
}
export async function downloadKit(id: string, fetcher: typeof fetch) {
  if (!/^[a-zA-Z0-9_-]{1,160}$/.test(id)) throw new Error(t('invalidId'));
  return downloadBundle(`${TOWN_ORIGIN}/api/grove/${id}/download`, fetcher);
}
export async function downloadBundle(
  url: string,
  fetcher: typeof fetch,
  allowSource: (url: URL, hop: number) => boolean = (source) => hosts.has(source.hostname),
) {
  const signal = AbortSignal.timeout(120000);
  for (let attempt = 0; attempt < 6; attempt++) {
    const parsed = new URL(url);
    if (
      parsed.protocol !== 'https:' ||
      parsed.username ||
      parsed.password ||
      parsed.port ||
      !allowSource(parsed, attempt)
    )
      throw new Error(t('unsupportedSource'));
    const response = await fetcher(url, {
      redirect: 'manual',
      credentials: 'omit',
      signal,
      headers: { Accept: 'application/gzip,application/octet-stream' },
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const next = response.headers.get('location');
      await response.body?.cancel();
      if (!next) throw new Error(t('redirectMissing'));
      url = new URL(next, url).href;
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(t('downloadFailed', { status: response.status }));
    }
    if (Number(response.headers.get('content-length')) > MAX_DOWNLOAD) {
      await response.body?.cancel();
      throw new Error(t('downloadLimit'));
    }
    const reader = response.body?.getReader();
    if (!reader) throw new Error(t('downloadEmpty'));
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_DOWNLOAD) throw new Error(t('downloadLimit'));
        chunks.push(value);
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    }
    return Buffer.concat(chunks);
  }
  throw new Error(t('redirectLimit'));
}
function kill(child: ReturnType<typeof spawn>) {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    const p = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
    p.on('error', () => child.kill());
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  }
}
export async function runInstallCommand(
  step: string,
  program: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(program, args, {
      cwd,
      env,
      shell: false,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '',
      timedOut = false;
    for (const stream of [child.stdout, child.stderr])
      stream?.on('data', (data) => {
        output = (output + data).slice(-3000);
      });
    const timer = setTimeout(() => {
      timedOut = true;
      kill(child);
      child.stdout?.destroy();
      child.stderr?.destroy();
    }, 300000);
    child.once('error', () => {
      clearTimeout(timer);
      reject(new Error(t('launchFailed', { step, program: path.basename(program) })));
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0 && !timedOut) {
        resolve();
        return;
      }
      const status = code === null ? t('signal', { signal }) : t('exitCode', { code });
      const reason = timedOut ? t('installTimeout', { status }) : status;
      const error = new Error(t('stepFailed', { step, reason }));
      const secrets = Object.entries(env)
        .filter(([key]) => /KEY|TOKEN|SECRET|PASSWORD/i.test(key))
        .map(([, value]) => value || '');
      if (output.trim()) error.stack += `\n${redact(output, secrets).trim()}`;
      reject(error);
    });
  });
}
interface Prepared {
  sourceId: string;
  releaseId?: string;
  plan: KitInstallPlan;
  root: string;
  directory: string;
  manifest: any;
  settings: Settings;
  created: number;
}

export class KitInstaller {
  private pending = new Map<string, Prepared>();
  constructor(
    private fetcher: typeof fetch = fetch,
    private runtime?: KitRuntime,
  ) {}
  async prepare(
    id: string,
    settings: Settings,
    home?: HomeKitPreparation,
  ): Promise<KitInstallPlan> {
    for (const [ticket, value] of this.pending)
      if (Date.now() - value.created > 30 * 60000) await this.discard(ticket);
    if (this.pending.size >= 3) throw new Error(t('closeInstallers'));
    const { directory, enabled } = await kitLocation(settings);
    if (!enabled) throw new Error(t('enableKits'));
    let data: Buffer, name: string, version: string, catalogManifest: any;
    if (home) {
      const detail = home.detail;
      if (
        detail?.kind !== 'local_kit' ||
        detail.app?.release_id !== home.releaseId ||
        detail.app.availability !== 'listed' ||
        detail.local_kit?.source_id !== id ||
        home.sourceId !== id ||
        detail.local_kit.installer !== 'desktop_legacy' ||
        !detail.local_kit.bundle
      )
        throw new Error(t('localUnavailable'));
      homeKitBundlePath(home.releaseId, detail.local_kit.bundle);
      if (!(home.archive instanceof Uint8Array)) throw new Error(t('invalidPackage'));
      data = Buffer.from(home.archive);
      if (
        data.length !== detail.local_kit.bundle.size_bytes ||
        createHash('sha256').update(data).digest('hex') !== detail.local_kit.bundle.sha256
      )
        throw new Error(t('verificationFailed'));
      catalogManifest = detail.local_kit.install_manifest;
      name = catalogManifest?.name;
      version = catalogManifest?.version;
      if (
        typeof name !== 'string' ||
        !name ||
        typeof version !== 'string' ||
        !version ||
        version !== detail.app.version
      )
        throw new Error(t('invalidHomeManifest'));
    } else if (TOWN_ENABLED) {
      const details = await new TownClient(() => '', this.fetcher).query({ kind: 'kit', id });
      if (!details.ok) throw new Error(details.message);
      if (details.data.ambiguous) throw new Error(t('ambiguousName'));
      if (details.data.kind === 'app') throw new Error(t('appNoBundle'));
      if (groveEntryKind(details.data) === 'plugin') throw new Error(t('usePluginInstall'));
      if (details.data.has_bundle === false && !details.data.source_url)
        throw new Error(t('noPackage'));
      data = await downloadKit(id, this.fetcher);
      name = String(details.data.name);
      version = String(details.data.version);
      catalogManifest = details.data.manifest;
    } else throw new Error(t('localUnavailable'));
    // Stage beside kits_dir, so final activation uses an atomic same-filesystem rename.
    await mkdir(path.dirname(directory), { recursive: true });
    const root = await mkdtemp(path.join(path.dirname(directory), '.beings-download-'));
    try {
      const source = await unpackKit(data, path.join(root, 'unpacked'));
      const file = path.join(source, 'manifest.json');
      if ((await stat(file)).size > 1024 * 1024) throw new Error(t('kitManifestLimit'));
      const archivedManifest = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
      if (archivedManifest.name !== name || archivedManifest.version !== version)
        throw new Error(t('releaseMismatch'));
      const manifest = home ? { ...archivedManifest, ...catalogManifest } : archivedManifest;
      // Home preserves the author's execution/provision manifest alongside the original archive.
      manifest.provision = home
        ? { ...archivedManifest.provision, ...catalogManifest.provision }
        : { ...catalogManifest?.provision, ...manifest.provision };

      if (manifest.transport && manifest.transport !== 'stdio') throw new Error(t('stdioRequired'));
      manifest.platform ??= manifest.provision?.platforms;
      manifest.tools = (manifest.tools || []).map((t: any) => ({
        ...t,
        description: t.description || '',
        params: t.params ||
          t.inputSchema ||
          (home && t.input_schema) || { type: 'object', properties: {} },
      }));
      await writeFile(file, JSON.stringify(manifest));
      const kit = await readKit(source);
      if (!kit.compatible) throw new Error(t('systemUnsupported'));
      // Normalize the platform command before dependency setup and final write.
      manifest.command = home
        ? kit.command.map((value) => value.replaceAll('{{KIT_HOME}}', '{{KIT_DIR}}'))
        : kit.command;
      if (
        home &&
        manifest.command.some((value: string) =>
          /\{\{.*?\}\}/.test(value.replaceAll('{{KIT_DIR}}', '')),
        )
      )
        throw new Error(t('placeholders'));
      if (await exists(path.join(directory, kit.name))) throw new Error(t('alreadyInstalled'));
      const environment = (manifest.provision?.env || []).map((v: any) => {
        if (
          !v ||
          typeof v.name !== 'string' ||
          !/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(v.name) ||
          /^(PATH|HOME|USERPROFILE|NODE_OPTIONS|LD_PRELOAD|DYLD_.*|ELECTRON_.*|PORTAL_.*)$/i.test(
            v.name,
          )
        )
          throw new Error(t('unsupportedEnvironment'));
        return {
          name: v.name,
          description: String(v.description || ''),
          required: v.required !== false,
        };
      });
      let dependency: KitInstallPlan['dependency'] = 'none';
      if (await exists(path.join(source, 'package.json'))) dependency = 'npm';
      else if (await exists(path.join(source, 'requirements.txt'))) dependency = 'python';
      const plan: KitInstallPlan = {
        ticket: randomUUID(),
        name: kit.name,
        version: kit.version,
        description: kit.description,
        tools: kit.tools.length,
        command: kit.command,
        environment,
        dependency,
        sha256: createHash('sha256').update(data).digest('hex'),
        notes:
          manifest.provision?.install || manifest.provision?.post_install
            ? t('customStepsSkipped')
            : '',
      };
      this.pending.set(plan.ticket, {
        sourceId: id,
        releaseId: home?.releaseId,
        plan,
        root,
        directory: source,
        manifest,
        settings: { ...settings },
        created: Date.now(),
      });
      return plan;
    } catch (error) {
      await rm(root, { recursive: true, force: true });
      throw error;
    }
  }
  async discard(ticket: string) {
    const item = this.pending.get(ticket);
    if (item) {
      this.pending.delete(ticket);
      await rm(item.root, { recursive: true, force: true });
    }
  }
  async dispose() {
    for (const ticket of this.pending.keys()) await this.discard(ticket);
  }
  async install(input: KitInstallInput, settings: Settings) {
    const item = this.pending.get(input?.ticket);
    if (!item) throw new Error(t('installExpired'));
    if (JSON.stringify(settings) !== JSON.stringify(item.settings))
      throw new Error(t('configChanged'));
    const supplied = input.environment || {};
    if (Object.keys(supplied).some((key) => !item.plan.environment.some((e) => e.name === key)))
      throw new Error(t('invalidField'));
    for (const field of item.plan.environment) {
      const value = supplied[field.name];
      if (value === undefined && !field.required) continue;
      if (typeof value !== 'string' || value.length > 8192 || value.includes('\0'))
        throw new Error(t('invalidConfig', { name: field.name }));
      if (field.required && !value.trim())
        throw new Error(t('requiredField', { name: field.name }));
    }
    const location = await kitLocation(settings);
    const target = path.join(location.directory, item.plan.name);
    if (await exists(target)) throw new Error(t('duplicateKit'));
    const runtime = this.runtime;
    if (item.plan.dependency !== 'none' && !runtime) throw new Error(t('runtimeMissing'));
    const env = managedRuntimeEnvironment(process.env);
    if (runtime)
      env.PATH = [
        path.dirname(runtime.node),
        path.dirname(runtime.python),
        settings.portalEnvironmentPath || process.env.PATH,
      ]
        .filter(Boolean)
        .join(path.delimiter);
    let original: string[] = item.manifest.command;
    if (runtime && item.plan.dependency === 'npm') {
      const { node, pnpm } = runtime;
      const install = (args: string[]) =>
        runInstallCommand(t('installPnpm'), node, [pnpm, ...args], item.directory, env);
      const locked = await exists(path.join(item.directory, 'pnpm-lock.yaml'));
      const legacy = !locked && (await exists(path.join(item.directory, 'package-lock.json')));
      if (legacy) await install(['import']);
      await install([
        'install',
        '--config.node-linker=hoisted',
        '--config.dangerously-allow-all-builds=true',
        locked || legacy ? '--frozen-lockfile' : '--no-frozen-lockfile',
      ]);
    } else if (runtime && item.plan.dependency === 'python') {
      await runInstallCommand(
        t('createVenv'),
        runtime.python,
        ['-I', '-B', '-m', 'venv', '.venv'],
        item.directory,
        env,
      );
      const executable = path.join(
        item.directory,
        '.venv',
        process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
      );
      await runInstallCommand(
        t('installPip'),
        executable,
        [
          '-I',
          '-B',
          '-m',
          'pip',
          '--disable-pip-version-check',
          'install',
          '-r',
          'requirements.txt',
        ],
        item.directory,
        env,
      );
      if (/^python[\d.]*$/.test(original[0]))
        original = [
          path.join(
            '{{KIT_DIR}}',
            '.venv',
            process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
          ),
          ...original.slice(1),
        ];
    }
    const command = original.map((v) => v.replaceAll('{{KIT_DIR}}', target));
    if (command.some((v) => /\{\{.*?\}\}/.test(v))) throw new Error(t('nonportableCommand'));
    // Without a stable path, leave interpreter lookup to Portal's current runtime.
    if (!path.isAbsolute(command[0]) && (await exists(path.join(item.directory, command[0]))))
      command[0] = path.join(target, command[0]);
    else if (runtime?.stable && command[0] === 'node') command[0] = runtime.node;
    else if (runtime?.stable && ['python', 'python3'].includes(command[0]))
      command[0] = runtime.python;
    const finalManifest = { ...item.manifest };
    finalManifest.command = command;
    // Portal owns Kit configuration and process lifecycle. Keep credentials in
    // its documented kit-local dotenv file instead of wrapping the command.
    await rm(path.join(item.directory, '.env'), { force: true });
    if (Object.values(supplied).some(Boolean))
      await writeFile(path.join(item.directory, '.env'), dotenv(supplied), { mode: 0o600 });
    await writeFile(
      path.join(item.directory, 'manifest.json'),
      JSON.stringify(finalManifest, null, 2) + '\n',
    );
    await writeFile(
      path.join(item.directory, '.beings-install.json'),
      JSON.stringify({
        ...(item.releaseId ? { sourceId: item.sourceId, releaseId: item.releaseId } : {}),
        sha256: item.plan.sha256,
        installedAt: new Date().toISOString(),
      }),
      { mode: 0o600 },
    );
    await mkdir(location.directory, { recursive: true });
    await rename(item.directory, target);
    await this.discard(input.ticket);
    return { name: item.plan.name, tools: item.plan.tools, message: t('installed') };
  }
}
