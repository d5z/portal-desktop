import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { claudeExecutor, geminiExecutor } from '../../shared/work/executor';
import { managedRuntimeEnvironment } from '../platform/runtime-environment';
import { workCLIPath } from './cli';
import { ManagedCLI, type CLICommand } from './managed-cli';

const claudePackage = {
  ...claudeExecutor,
  packageName: '@anthropic-ai/claude-code',
};
export const npmAgents = [
  { id: 'codex', name: 'Codex', packageName: '@openai/codex' },
  { ...geminiExecutor, packageName: '@google/gemini-cli' },
  claudePackage,
];

export const signInArgs = new Map<string, string[]>([
  ['codex', ['login']],
  ['agv', ['login']],
  ['claude', ['auth', 'login']],
  ['gemini', []],
]);

// Only consume the documented exit code. stdout/stderr can contain account data.
export function signedIn(id: string, command: CLICommand) {
  const check =
    id === 'codex'
      ? ['login', 'status']
      : id === 'claude'
        ? ['auth', 'status']
        : id === 'agv'
          ? ['login', '--status']
          : undefined;
  if (!check) return;
  return new Promise<boolean | undefined>((resolve) => {
    execFile(
      command.program,
      [...command.args, ...check],
      { env: command.env, windowsHide: true, timeout: 8000 },
      (error) => {
        resolve(!error ? true : error.code === 1 ? false : undefined);
      },
    );
  });
}

const executable = (file: string) =>
  access(file, constants.X_OK).then(
    () => true,
    () => false,
  );

export function claudeCLI(root: string, node: string, busy: () => boolean) {
  const windows = process.platform === 'win32';
  const binary = windows ? 'claude.exe' : 'claude';
  const dirs = workCLIPath(path.dirname(node));
  const env = managedRuntimeEnvironment({ ...process.env, PATH: dirs.join(path.delimiter) });
  return new ManagedCLI(
    path.join(root, claudePackage.id),
    async (directory) => {
      const modules = directory ? [path.join(directory, 'node_modules')] : [];
      if (!directory) {
        for (const dir of dirs) {
          const file = path.join(dir, binary);
          if (await executable(file)) return { program: file, args: [], env };
        }
        if (!windows) return;
        // Resolve npm shims without invoking cmd.exe.
        for (const dir of dirs)
          modules.push(
            path.basename(dir) === '.bin' ? path.dirname(dir) : path.join(dir, 'node_modules'),
          );
      }
      // Resolve the platform package directly, with postinstall scripts disabled.
      const name = claudePackage.packageName;
      const platformPackage = name + '-' + process.platform + '-' + process.arch;
      for (const base of modules) {
        for (const modulesRoot of [base, path.join(base, name, 'node_modules')]) {
          const file = path.join(modulesRoot, platformPackage, binary);
          if (await executable(file)) return { program: file, args: [], env };
        }
      }
    },
    busy,
    undefined,
    env,
  );
}
