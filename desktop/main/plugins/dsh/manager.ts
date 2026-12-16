import { listSeparator, locale, localeRuntime, type HostLocale } from '../../../shared/i18n';
import { t } from '../../locales/plugins';
import { fork, execFile, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, rm, mkdtemp } from 'node:fs/promises';
import { promisify } from 'node:util';
import path from 'node:path';
import { publicErrorMessage } from '../../../shared/errors';
import { managedRuntimeEnvironment } from '../../platform/runtime-environment';
import { packageName, readDshPackage } from './package';
import { externalizePluginScripts } from './html';
import {
  DEFAULT_DSH_SERVICE_CONFIG,
  modelCompatibility,
  modelCompatibilityText,
  type DshServiceConfig,
  type DshPlugin,
  type DshHostEntry as Entry,
  type DshHostRequest,
  type DshHostEvent,
  type DshPluginState,
  type DshActivationFailure,
  type DshMissingClient,
  type DshModelCompatibility,
} from '../../../shared/plugins/dsh';
const execute = promisify(execFile);

const empty = (): DshPluginState => ({ plugins: [], clients: [], injections: [], routes: [] });

function validMissingClient(value?: DshMissingClient) {
  return (
    value === undefined ||
    ((value?.kind === 'module' || value?.kind === 'service') &&
      Array.isArray(value.ids) &&
      value.ids.length > 0 &&
      value.ids.every((id) => typeof id === 'string' && id.trim()))
  );
}

/** Durable installation records and a disposable, independent plugin host process. */
export class DshPluginManager {
  private entries: Entry[] = [];
  private child?: ChildProcess;
  private port = 0;
  private token = '';
  private documentScripts = new Map<string, string>();
  private snapshot = empty();
  private pending: Promise<unknown> = Promise.resolve();
  private initializing?: Promise<void>;
  private closing = false;
  openClient?: () => void;
  resolveModel?: () => Promise<{
    compatibility: DshModelCompatibility;
    services?: DshServiceConfig;
  }>;
  onModelNotice?: (message: string) => void;
  private modelCompatibility?: DshModelCompatibility;
  private modelRevision = 0;
  private modelNoticeAt = 0;
  private services = { ...DEFAULT_DSH_SERVICE_CONFIG };
  constructor(
    readonly home: string,
    readonly worker: string,
    readonly pnpmCLI: string,
    readonly shellOrigin: string,
    readonly nodeBin: string,
  ) {}
  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pending.then(operation);
    this.pending = result.catch(() => {});
    return result;
  }
  initialize() {
    return (this.initializing ??= this.serial(() => this.load()).catch((error) => {
      this.snapshot.error = String(error);
    }));
  }
  whenReady() {
    return this.initializing ?? Promise.resolve();
  }
  private async load() {
    await mkdir(this.home, { recursive: true, mode: 0o700 });
    try {
      this.entries = JSON.parse(await readFile(path.join(this.home, 'plugins.json'), 'utf8'));
      if (!Array.isArray(this.entries)) throw new Error(t('installCorrupt'));
      for (const entry of this.entries) {
        packageName(entry.plugin?.id);
        if (!validMissingClient(entry.plugin.missingClient)) delete entry.plugin.missingClient;
        if (!path.resolve(entry.root).startsWith(path.resolve(this.home, 'packages') + path.sep))
          throw new Error(t('invalidThirdPartyPath'));
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.entries = [];
        this.snapshot.error = String(error);
        return;
      }
    }
    await this.restart();
  }
  state() {
    return {
      ...this.snapshot,
      ...(this.modelCompatibility ? { modelCompatibility: this.modelCompatibility } : {}),
    };
  }
  updateLocale(locale: HostLocale) {
    if (this.child?.connected) this.child.send({ type: 'locale', locale } satisfies DshHostRequest);
  }
  async refreshModelCompatibility() {
    if (!this.resolveModel) return;
    const revision = ++this.modelRevision;
    const model = await this.resolveModel();
    if (revision === this.modelRevision) this.publishModel(model.compatibility, model.services);
  }
  clearModel() {
    this.modelRevision++;
    this.publishModel(modelCompatibility({ key: 'beingDisconnected' }));
  }
  private publishModel(compatibility: DshModelCompatibility, services?: DshServiceConfig) {
    this.modelCompatibility = compatibility;
    this.services = services ?? { ...DEFAULT_DSH_SERVICE_CONFIG };
    if (this.child?.connected)
      this.child.send({
        type: 'model-compatibility',
        value: this.modelCompatibility,
        services: this.services,
      } satisfies DshHostRequest);
  }
  private async save() {
    const file = path.join(this.home, 'plugins.json');
    await writeFile(file + '.tmp', JSON.stringify(this.entries, null, 2), { mode: 0o600 });
    await rename(file + '.tmp', file);
  }
  async prepare(source: string) {
    if (
      typeof source !== 'string' ||
      !source.trim() ||
      source.length > 4096 ||
      source.startsWith('-') ||
      /[\r\n\0]/.test(source)
    )
      throw new Error(t('enterPackage'));
    const packages = path.join(this.home, 'packages');
    await mkdir(packages, { recursive: true });
    const stage = await mkdtemp(path.join(packages, 'package-'));
    // Package scripts must use our Electron Node runtime, even without system Node.
    // Windows environment keys are case-insensitive; keep only one PATH key.
    const environment = Object.fromEntries(
      Object.entries(managedRuntimeEnvironment(process.env)).filter(
        ([key]) => key.toUpperCase() !== 'PATH',
      ),
    );
    const searchPath =
      Object.entries(process.env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] ?? '';
    const env = {
      ...environment,
      PATH: this.nodeBin + path.delimiter + searchPath,
      PORTAL_DESKTOP_NODE_EXECUTABLE: process.execPath,
      ELECTRON_RUN_AS_NODE: '1',
      npm_config_update_notifier: 'false',
    };
    try {
      const hostLibraries = {
        '@deepseek-ai/cordis': '4.0.5',
        '@deepseek-ai/dsh-typert-protocol': '0.2.1-rc.5',
        '@deepseek-ai/dsh-settings': '0.2.1-rc.5',
        '@deepseek-ai/dsh-home-paths': '0.2.1-rc.5',
        '@deepseek-ai/dsh-credentials': '0.2.1-rc.5',
        '@deepseek-ai/dsh-llm': '0.2.1-rc.5',
      };
      await writeFile(
        path.join(stage, 'package.json'),
        JSON.stringify({
          name: 'town-third-party-install',
          private: true,
          dependencies: hostLibraries,
        }),
      );
      // A file dependency is copied into the approved staging directory. A link would
      // let edits in the source directory change an already installed plugin.
      const dependency = path.isAbsolute(source) ? 'file:' + source : source;
      const options = {
        cwd: stage,
        env,
        timeout: 180000,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
      };
      await execute(
        process.execPath,
        [
          this.pnpmCLI,
          'add',
          '--ignore-scripts',
          '--config.node-linker=hoisted',
          '--config.auto-install-peers=false',
          '--save-exact',
          '--',
          dependency,
        ],
        options,
      );
      const manifest = JSON.parse(await readFile(path.join(stage, 'package.json'), 'utf8'));
      const names = Object.keys(manifest.dependencies || {}).filter(
        (name) => !(name in hostLibraries),
      );
      if (names.length !== 1) throw new Error(t('onePackage'));
      packageName(names[0]);
      const root = path.join(stage, 'node_modules', names[0]);
      const pkg = await readDshPackage(root, true, true);
      const plugin: DshPlugin = {
        id: pkg.data.name,
        version: pkg.data.version,
        description: String(pkg.data.description || ''),
        source,
        enabled: true,
        installedAt: new Date().toISOString(),
        status: 'disabled',
      };
      return {
        entry: { root, plugin } as Entry,
        build: async () => {
          await execute(
            process.execPath,
            [
              this.pnpmCLI,
              'rebuild',
              '--config.node-linker=hoisted',
              '--config.dangerously-allow-all-builds=true',
            ],
            options,
          );
          await readDshPackage(root);
        },
        discard: () => rm(stage, { recursive: true, force: true }),
      };
    } catch (error) {
      await rm(stage, { recursive: true, force: true });
      throw error;
    }
  }
  install(entry: Entry) {
    return this.serial(async () => {
      if (this.snapshot.error) throw new Error(this.snapshot.error);
      const previous = this.entries.find((p) => p.plugin.id === entry.plugin.id);
      const oldEntries = this.entries;
      const configFile = path.join(
        this.home,
        'config',
        encodeURIComponent(entry.plugin.id) + '.json',
      );
      entry.config =
        previous?.config ??
        (await readFile(configFile, 'utf8')
          .then(JSON.parse)
          .catch((error) => {
            if (error.code === 'ENOENT') return undefined;
            throw error;
          }));
      this.entries = [...this.entries.filter((p) => p.plugin.id !== entry.plugin.id), entry];
      try {
        await this.restart();
        const activated = this.snapshot.plugins.find((p) => p.id === entry.plugin.id);
        if (previous && activated?.status !== 'active') {
          const reason = activated?.missingServices?.length
            ? t('missingServices', { services: activated.missingServices.join(listSeparator) })
            : publicErrorMessage(activated?.error ?? t('updateFailed'), t('checkHostLog'));
          throw new Error(t('rolledBack', { id: entry.plugin.id, reason }));
        }
        if (activated?.status !== 'active') {
          this.markFailed(entry, activated);
          await this.restart();
        }
        await this.save();
        return entry.plugin.enabled;
      } catch (error) {
        this.entries = oldEntries;
        await this.save();
        await this.restart();
        throw error;
      }
    });
  }
  private markFailed(entry: Entry, result?: DshPlugin, failure?: DshActivationFailure) {
    const missing = failure?.missingClient;
    entry.plugin = {
      ...entry.plugin,
      enabled: false,
      status: 'disabled',
      missingServices: result?.missingServices,
      missingClient: missing && { kind: missing.kind, ids: missing.ids },
      error: (failure?.error || result?.error || t('startupFailed')).slice(0, 4096),
    };
  }
  // Only apply a renderer verdict to the package revision that was actually tested.
  reportFailures(failures: DshActivationFailure[]) {
    return this.serial(async () => {
      if (
        !Array.isArray(failures) ||
        !failures.every(
          (row) =>
            typeof row?.id === 'string' &&
            typeof row.installedAt === 'string' &&
            typeof row.error === 'string' &&
            validMissingClient(row.missingClient),
        )
      )
        throw new Error(t('invalidStartup'));
      let changed = false;
      for (const failure of failures) {
        const { id, installedAt } = failure;
        const entry = this.entries.find(
          (e) => e.plugin.id === id && e.plugin.installedAt === installedAt,
        );
        if (!entry?.plugin.enabled) continue;
        const plugin = this.snapshot.plugins.find((p) => p.id === id);
        if (plugin?.status === 'error') continue; // The shared worker exited before the renderer reported back.
        this.markFailed(entry, plugin, failure);
        changed = true;
      }
      if (changed) {
        await this.save();
        await this.restart();
      }
    });
  }
  enable(id: string, enabled: boolean) {
    return this.serial(async () => {
      if (typeof enabled !== 'boolean') throw new Error(t('invalidEnabled'));
      const entry = this.entry(id);
      entry.plugin = {
        ...entry.plugin,
        enabled,
        status: 'disabled',
        error: undefined,
        missingServices: undefined,
        missingClient: undefined,
      };
      await this.restart();
      const result = this.snapshot.plugins.find((p) => p.id === id);
      if (enabled && result?.status !== 'active') {
        this.markFailed(entry, result);
        await this.save();
        await this.restart();
        throw new Error(t('pluginDisabled', { id }));
      }
      await this.save();
    });
  }
  disableAll() {
    return this.serial(async () => {
      for (const entry of this.entries) entry.plugin.enabled = false;
      await this.save();
      await this.restart();
    });
  }
  configure(id: string, config: Record<string, unknown>) {
    return this.serial(async () => {
      if (
        !config ||
        Array.isArray(config) ||
        typeof config !== 'object' ||
        JSON.stringify(config).length > 65536
      )
        throw new Error(t('configLimit'));
      this.entry(id).config = config;
      await mkdir(path.join(this.home, 'config'), { recursive: true });
      const file = path.join(this.home, 'config', encodeURIComponent(id) + '.json');
      await writeFile(file + '.tmp', JSON.stringify(config), { mode: 0o600 });
      await rename(file + '.tmp', file);
      await this.save();
      await this.restart();
    });
  }
  remove(id: string) {
    return this.serial(async () => {
      this.entry(id);
      this.entries = this.entries.filter((entry) => entry.plugin.id !== id);
      await this.save();
      await this.restart();
      // Keep immutable package copies and DSH_HOME data for recovery; no user data deletion.
    });
  }
  private entry(id: string) {
    packageName(id);
    const entry = this.entries.find((p) => p.plugin.id === id);
    if (!entry) throw new Error(t('unknownThirdParty'));
    return entry;
  }
  matches(pathname: string) {
    return (
      pathname.startsWith('/@town-dsh/') ||
      this.snapshot.routes.some((r) =>
        r.kind === 'exact'
          ? pathname === r.path
          : pathname === r.path || pathname.startsWith(r.path + '/'),
      )
    );
  }
  async resource(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (!this.port || !this.matches(url.pathname))
      return new Response('Plugin host unavailable', { status: 503 });
    const origin = request.headers.get('origin');
    if (origin && origin !== this.shellOrigin && origin !== 'beings://desktop')
      return new Response('Forbidden origin', { status: 403 });
    if (request.method === 'GET' && this.documentScripts.has(url.pathname))
      return new Response(this.documentScripts.get(url.pathname), {
        headers: { 'content-type': 'text/javascript', 'cache-control': 'no-store' },
      });
    if (request.method === 'OPTIONS')
      return new Response(null, {
        status: 204,
        headers: {
          'access-control-allow-origin': this.shellOrigin,
          'access-control-allow-methods': 'GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS',
          'access-control-allow-headers': 'content-type',
        },
      });
    const headers = new Headers(request.headers);
    headers.set('x-town-plugin-token', this.token);
    headers.delete('host');
    headers.delete('origin');
    const controller = new AbortController();
    const cancel = () => controller.abort(request.signal.reason);
    request.signal.addEventListener('abort', cancel, { once: true });
    if (request.signal.aborted) cancel();
    const timer = setTimeout(() => controller.abort(new Error(t('responseTimeout'))), 30000);
    let response: Response;
    try {
      response = await fetch(`http://127.0.0.1:${this.port}${url.pathname}${url.search}`, {
        method: request.method,
        headers,
        redirect: 'manual',
        signal: controller.signal,
        ...(!['GET', 'HEAD'].includes(request.method) ? { body: await request.arrayBuffer() } : {}),
      });
    } catch (error) {
      request.signal.removeEventListener('abort', cancel);
      throw error;
    } finally {
      clearTimeout(timer);
    }
    const outgoing = new Headers(response.headers);
    // Node fetch decodes compressed bodies but retains their wire headers.
    // Electron must receive headers describing the decoded resource.
    if (response.body && outgoing.has('content-encoding')) {
      outgoing.delete('content-encoding');
      outgoing.delete('content-length');
    }
    outgoing.set('access-control-allow-origin', this.shellOrigin);
    outgoing.set('cache-control', 'no-store');
    if (
      response.ok &&
      request.method === 'GET' &&
      outgoing.get('content-type')?.includes('text/html')
    ) {
      outgoing.delete('content-length');
      outgoing.delete('content-encoding');
      try {
        return new Response(
          externalizePluginScripts(await response.text(), this.documentScripts, request.url),
          { status: response.status, headers: outgoing },
        );
      } finally {
        request.signal.removeEventListener('abort', cancel);
      }
    }
    if (!response.body) {
      request.signal.removeEventListener('abort', cancel);
      return new Response(null, { status: response.status, headers: outgoing });
    }
    const reader = response.body.getReader();
    const cleanup = () => request.signal.removeEventListener('abort', cancel);
    const body = new ReadableStream({
      async pull(stream) {
        try {
          const next = await reader.read();
          if (next.done) {
            cleanup();
            stream.close();
          } else stream.enqueue(next.value);
        } catch (error) {
          cleanup();
          stream.error(error);
        }
      },
      async cancel(reason) {
        cleanup();
        controller.abort(reason);
        await reader.cancel(reason).catch(() => {});
      },
    });
    return new Response(body, { status: response.status, headers: outgoing });
  }
  private async restart() {
    this.documentScripts.clear();
    await this.stop();
    if (this.closing) return;
    await this.refreshModelCompatibility();
    this.snapshot = {
      ...empty(),
      plugins: this.entries.map((e) => ({
        ...e.plugin,
        config: e.config,
        status: 'disabled',
        error: e.plugin.enabled ? undefined : e.plugin.error,
      })),
    };
    this.token = randomUUID();
    const child = fork(this.worker, [], {
      env: {
        ...managedRuntimeEnvironment(process.env),
        ELECTRON_RUN_AS_NODE: '1',
        DSH_HOME: path.join(this.home, 'data'),
        TOWN_LOCALE: locale,
        TOWN_DSH_TOKEN: this.token,
        TOWN_DSH_DOCUMENT_URL:
          this.shellOrigin === 'null' ? 'beings://desktop/' : this.shellOrigin + '/',
      },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      execArgv: [],
    });
    this.child = child;
    const logFile = path.join(this.home, 'host.log');
    for (const stream of [child.stdout, child.stderr])
      stream?.on('data', (chunk) => {
        void import('node:fs/promises')
          .then(async ({ appendFile, stat, truncate }) => {
            if ((await stat(logFile).catch(() => ({ size: 0 }))).size > 2 * 1024 * 1024)
              await truncate(logFile);
            await appendFile(logFile, chunk, { mode: 0o600 });
          })
          .catch(() => {});
      });
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(t('startupTimeout'))), 30000);
        child.once('error', (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.once('exit', () => {
          clearTimeout(timer);
          this.port = 0;
          this.snapshot = { ...empty(), plugins: this.snapshot.plugins };
          for (const plugin of this.snapshot.plugins)
            if (plugin.enabled) {
              plugin.status = 'error';
              plugin.error = t('hostExited');
            }
          reject(new Error(t('hostStartupExit')));
        });
        child.on('message', (message: DshHostEvent) => {
          if (
            (message.type === 'model-unavailable' || message.type === 'model-error') &&
            Date.now() - this.modelNoticeAt > 2000
          ) {
            this.modelNoticeAt = Date.now();
            this.onModelNotice?.(
              message.type === 'model-error'
                ? message.message
                : this.modelCompatibility
                  ? modelCompatibilityText(this.modelCompatibility)
                  : t('generationUnsupported'),
            );
          }
          if (message.type === 'open-client' && this.port) this.openClient?.();
          if (message.type === 'routes') this.snapshot.routes = message.routes;
          if (message.type === 'ready') {
            clearTimeout(timer);
            this.port = message.port;
            this.snapshot = message.state;
            resolve();
          }
          if (message.type === 'error') {
            clearTimeout(timer);
            reject(new Error(message.error));
          }
        });
        child.send({
          type: 'start',
          locale: localeRuntime.hostState(),
          entries: this.entries,
          services: this.services,
          modelCompatibility: this.modelCompatibility,
        } satisfies DshHostRequest);
      });
    } catch (error) {
      await this.stop();
      for (const plugin of this.snapshot.plugins)
        if (plugin.enabled) {
          plugin.status = 'error';
          plugin.error = String(error);
        }
    }
  }
  async shutdown() {
    this.closing = true;
    await this.stop();
  }
  resumeAfterFailedShutdown() {
    return this.serial(async () => {
      if (!this.closing) return;
      this.closing = false;
      await this.restart();
    });
  }
  async stop() {
    const child = this.child;
    this.child = undefined;
    this.port = 0;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => child.kill('SIGKILL'), 1500);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      // Windows SIGTERM kills immediately, bypassing the worker's disposers.
      if (child.connected)
        child.send({ type: 'shutdown' } satisfies DshHostRequest, (error) => {
          if (error) child.kill('SIGTERM');
        });
      else child.kill('SIGTERM');
    });
  }
}
