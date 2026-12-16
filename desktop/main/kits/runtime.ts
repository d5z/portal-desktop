import { lstat, readFile, readlink, rename, rm, symlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Settings } from '../../shared/types';
import { writeFileAtomically } from '../platform/file-operations';
import { localKits } from './catalog';

export interface KitRuntime {
  node: string;
  python: string;
  pnpm: string;
  stable?: boolean;
}

function interpreters(root: string) {
  return {
    node: path.join(root, 'node/bin', process.platform === 'win32' ? 'node.exe' : 'node'),
    python: path.join(root, 'python', process.platform === 'win32' ? 'python.exe' : 'bin/python3'),
  };
}

async function replaceLink(link: string, target: string) {
  const next = link + '.' + randomUUID();
  await symlink(target, next);
  try {
    await rename(next, link);
  } finally {
    await rm(next, { force: true });
  }
}

export async function kitRuntime(profile: string | undefined, root: string, pnpm: string) {
  // Unix Portal searches system tools before its inherited PATH. Keep the bundled
  // interpreter first without persisting the app location in every Kit manifest.
  const link =
    profile && process.platform !== 'win32' ? path.join(profile, 'kit-runtime') : undefined;
  if (link) {
    const current = await readlink(link).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!current) await symlink(root, link);
    else if (current !== root) await replaceLink(link, root);
  }
  return { ...interpreters(link || root), pnpm, stable: !!link };
}

// The installer uses Python's venv defaults. Rebind its base interpreter in place
// without executing Kit code or reinstalling packages during Desktop startup.
async function migrateVenv(venv: string, previous: string, python: string) {
  const file = path.join(venv, 'pyvenv.cfg');
  try {
    if (!(await lstat(venv)).isDirectory() || !(await lstat(file)).isFile()) return;
    const config = await readFile(file, 'utf8');
    const home = 'home = ' + path.dirname(previous);
    if (!config.split(/\r?\n/).includes(home)) return;
    if (process.platform !== 'win32') {
      const bin = path.join(venv, 'bin');
      const link = path.join(bin, 'python3');
      if (!(await lstat(bin)).isDirectory() || !(await lstat(link)).isSymbolicLink()) return;
      const target = await readlink(link);
      if (target === previous) await replaceLink(link, python);
      // A previous attempt may have replaced the link before the config write failed.
      else if (target !== python) return;
    }
    const updated = config
      .replace(home, () => 'home = ' + path.dirname(python))
      .replace(/^executable = .+$/m, () => 'executable = ' + python)
      .replace('command = ' + previous + ' ', () => 'command = ' + python + ' ');
    await writeFileAtomically(file, updated);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

/** Migrate independent Kits even if one directory is read-only. */
export async function migrateKitCommands(
  settings: Settings,
  previousBinary: string,
  runtime: KitRuntime,
) {
  const previous = interpreters(path.join(path.dirname(previousBinary), 'portal-runtime'));
  const replacements = new Map([
    [previous.node, runtime.stable ? runtime.node : 'node'],
    [previous.python, runtime.stable ? runtime.python : 'python3'],
  ]);
  let failure: unknown;
  for (const kit of (await localKits(settings)).kits) {
    if (!kit.installSource) continue;
    try {
      const command = kit.command[0];
      const venv = path.join(kit.directory, '.venv');
      if (
        command ===
        path.join(venv, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
      ) {
        await migrateVenv(venv, previous.python, runtime.python);
        continue;
      }
      const replacement = replacements.get(command);
      if (!replacement) continue;
      const file = path.join(kit.directory, 'manifest.json');
      const manifest = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
      if (!Array.isArray(manifest.command) || manifest.command[0] !== command) continue;
      manifest.command[0] = replacement;
      await writeFileAtomically(file, JSON.stringify(manifest, null, 2) + '\n');
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw failure;
}
