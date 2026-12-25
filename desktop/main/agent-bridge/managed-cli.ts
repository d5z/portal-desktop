import { constants, renameSync } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { compare, valid } from 'semver';
import type { WorkCLISource } from '../../shared/work/executor';
import { t } from '../locales/subagent';
import { managedRuntimeEnvironment } from '../platform/runtime-environment';
import { probeWorkCLI } from './cli';
import { JsonRpcProcess } from './json-rpc';
import { AgentError } from './protocol';

export type CLIInstaller = (directory: string) => Promise<void>;
export type CLIAction = 'install' | 'upgrade' | WorkCLISource;
type Choice = { source: WorkCLISource; release?: string; executable?: string };
export type CLICommand = {
  program: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  legacy?: boolean;
};

async function verifiedVersion(command: CLICommand) {
  const version = await probeWorkCLI(command.program, command.args, command.env, 15000).catch(
    () => undefined,
  );
  if (!version || !valid(version)) throw new AgentError(t('cliVersionFailed'));
  return version;
}

function executablePath(file: unknown): file is string {
  return (
    typeof file === 'string' &&
    path.isAbsolute(file) &&
    !/\p{Cc}/u.test(file) &&
    (process.platform !== 'win32' || /^[a-z]:[\\/].*\.exe$/i.test(file))
  );
}

/** A release becomes visible only when its selection file is replaced. Older installs live at the root. */
export class ManagedCLI {
  private changing = false;
  // A sign-in terminal may outlive the desktop's handle to this process.
  private retainedRelease = false;
  retainRelease() {
    this.retainedRelease = true;
  }
  get retained() {
    return this.retainedRelease;
  }
  constructor(
    private directory: string | undefined,
    private resolve: (directory?: string) => Promise<CLICommand | undefined>,
    readonly busy: () => boolean,
    private protocol?: {
      command: string;
      initialize(rpc: JsonRpcProcess): Promise<unknown>;
      changed?(): void;
    },
    private executableEnv = managedRuntimeEnvironment(process.env),
  ) {}

  private async choice(): Promise<Choice | undefined> {
    if (!this.directory) return;
    const input = await readFile(path.join(this.directory, 'current.json'), 'utf8').catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      },
    );
    if (input === undefined) return;
    let choice;
    try {
      choice = JSON.parse(input);
    } catch {
      throw new AgentError(t('invalidConnection'));
    }
    if (
      (choice?.source !== 'managed' && choice?.source !== 'external') ||
      Object.keys(choice).some((key) => !['source', 'release', 'executable'].includes(key)) ||
      (choice.executable !== undefined && !executablePath(choice.executable)) ||
      (choice.release !== undefined &&
        (typeof choice.release !== 'string' || !/^release-[a-zA-Z0-9]{6}$/.test(choice.release)))
    )
      throw new AgentError(t('invalidConnection'));
    return choice;
  }

  private async custom(file: string): Promise<CLICommand | undefined> {
    const entry = await stat(file).catch(() => undefined);
    if (!entry?.isFile()) return;
    const runnable = await access(file, constants.X_OK).then(
      () => true,
      () => false,
    );
    if (runnable) return { program: file, args: [], env: this.executableEnv };
  }

  async lookup() {
    const choice = await this.choice();
    const directory = this.directory && path.join(this.directory, choice?.release ?? '');
    const executable = choice?.executable;
    const [external, managed] = await Promise.all([
      executable ? this.custom(executable) : this.resolve(),
      directory ? this.resolve(directory) : undefined,
    ]);
    // A missing explicit path stays unavailable until the user switches or resets it.
    if (choice?.source === 'external' && executable)
      return {
        command: external,
        source: 'external' as const,
        external,
        managed,
        release: choice.release,
        executable,
      };
    const preferManaged = choice ? choice.source === 'managed' : external?.legacy;
    const command = preferManaged ? (managed ?? external) : (external ?? managed);
    const source: WorkCLISource | undefined = !command
      ? undefined
      : command === managed
        ? 'managed'
        : 'external';
    return { command, source, external, managed, release: choice?.release, executable };
  }

  private requireIdle() {
    if (this.busy()) throw new AgentError(t('cliBusy'), 409);
  }

  setExecutable(file: string | null, allowCommit = () => true) {
    return this.update({ file }, undefined, allowCommit);
  }

  change(action: CLIAction, install?: CLIInstaller, allowCommit = () => true) {
    return this.update(action, install, allowCommit);
  }

  private async update(
    action: CLIAction | { file: string | null },
    install: CLIInstaller | undefined,
    allowCommit: () => boolean,
  ) {
    const root = this.directory;
    if (!root) throw new AgentError(t('installGuide'), 400);
    this.requireIdle();
    if (this.changing) throw new AgentError(t('cliChangePending'), 409);
    this.changing = true;
    let staged: string | undefined;
    const file = path.join(root, 'current.json');
    try {
      const current = await this.lookup();
      let { release, executable } = current;
      let source: WorkCLISource = action === 'external' ? 'external' : 'managed';
      let candidate: CLICommand | undefined;
      let prior: string | undefined;
      if (typeof action === 'object') {
        if (action.file === null) {
          if (!executable) return { changed: false };
          executable = undefined;
          source = current.source ?? 'external';
        } else {
          if (!executablePath(action.file)) throw new AgentError(t('invalidCliExecutable'), 400);
          source = 'external';
          executable = action.file;
          candidate = await this.custom(executable);
          if (!candidate) throw new AgentError(t('invalidCliExecutable'), 400);
          await mkdir(root, { recursive: true, mode: 0o700 });
        }
      } else if (action === 'install' || action === 'upgrade') {
        if (!install) throw new AgentError(t('installGuide'), 400);
        if (action === 'install' && current.managed)
          throw new AgentError(t('alreadyInstalled'), 409);
        if (action === 'upgrade' && current.source !== 'managed')
          throw new AgentError(t('managedOnly'), 409);
        prior = current.managed && (await verifiedVersion(current.managed));
        await mkdir(root, { recursive: true, mode: 0o700 });
        staged = await mkdtemp(path.join(root, 'release-'));
        await install(staged);
        candidate = await this.resolve(staged);
        if (!candidate) throw new AgentError(t('detectionFailed'));
        release = path.basename(staged);
      } else {
        candidate = current[source];
        if (!candidate) throw new AgentError(t('cliSourceMissing'), 409);
        if (source === current.source) return { changed: false };
      }
      if (candidate) {
        const version = await verifiedVersion(candidate);
        if (prior && compare(version, prior) <= 0) return { changed: false };
      }
      if (this.protocol && candidate && !candidate.legacy) {
        const rpc = new JsonRpcProcess();
        rpc.start(
          candidate.program,
          [...candidate.args, this.protocol.command],
          candidate.env,
          staged ?? root,
        );
        try {
          await this.protocol.initialize(rpc);
        } finally {
          rpc.close();
        }
      }
      if (executable && source === 'external') {
        if (!(await this.custom(executable))) throw new AgentError(t('invalidCliExecutable'), 400);
        if (current.source === source && current.executable === executable)
          return { changed: false };
      }
      await writeFile(file + '.tmp', JSON.stringify({ source, release, executable }), {
        mode: 0o600,
      });
      // Recheck after the download. No turn can start between this check and the swap.
      this.requireIdle();
      if (!allowCommit()) return { changed: false };
      renameSync(file + '.tmp', file);
      staged = undefined;
      this.protocol?.changed?.();
      if (!this.retained && current.release && current.release !== release)
        await rm(path.join(root, current.release), { recursive: true, force: true }).catch(
          () => {},
        );
      return { changed: true };
    } finally {
      await Promise.allSettled([
        staged && rm(staged, { recursive: true, force: true }),
        rm(file + '.tmp', { force: true }),
      ]);
      this.changing = false;
    }
  }
}
