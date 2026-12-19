import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { cp, lstat, readFile, readdir, readlink, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse, stringify, type TomlTable } from 'smol-toml';
import { t } from '../locales/portal';
import { removeFile, writeFileAtomically } from '../platform/file-operations';

export function configuredWorkspace(config: TomlTable, file: string) {
  const security = config.security as Record<string, unknown> | undefined;
  const value = config.workspace ?? security?.workspace_root;
  if (typeof value !== 'string' || !value) return;
  return path.resolve(
    path.dirname(file),
    value.replace(/^~(?=$|[\\/])/, () => os.homedir()),
  );
}

export async function setManagedWorkspace(
  file: string,
  contents: string,
  workspace: string,
  stagedWorkspace?: string,
) {
  let document;
  try {
    document = parse(contents.replace(/^\uFEFF/, ''));
  } catch {
    // During recovery leave a damaged file to the normal backup and repair path.
    if (stagedWorkspace !== undefined) return;
    // Do not surface TOML diagnostics containing credentials.
    throw new Error(t('workspaceConfigInvalid'));
  }
  if (stagedWorkspace !== undefined && configuredWorkspace(document, file) !== stagedWorkspace)
    return;
  document.workspace = workspace;
  await writeFileAtomically(file, stringify(document));
}

export type WorkspaceChange = {
  profile: string;
  owner?: string;
  from: string;
  to: string;
  copy: boolean;
  workspace: string;
  previous: string;
};

const journal = (directory: string) => path.join(directory, 'workspace-change.json');

export async function readWorkspaceChange(directory: string) {
  const raw = await readFile(journal(directory), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!raw) return;
  const change: WorkspaceChange = JSON.parse(raw);
  if (
    !change ||
    !/^[a-f0-9]{64}$/.test(change.profile) ||
    (change.owner !== undefined && !/^[a-f0-9]{64}$/.test(change.owner)) ||
    typeof change.copy !== 'boolean' ||
    ![change.from, change.to, change.workspace, change.previous].every(
      (value) => typeof value === 'string' && path.isAbsolute(value),
    )
  )
    throw new Error(t('workspaceConfigInvalid'));
  return change;
}

function contains(parent: string, child: string) {
  const relative = path.relative(parent, child);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

export async function recordWorkspaceChange(directory: string, change: WorkspaceChange) {
  const last = await readWorkspaceChange(directory);
  const retry =
    !!last?.copy &&
    last.profile === change.profile &&
    last.owner === change.owner &&
    last.from === change.from &&
    last.to === change.to;
  if (change.copy) await checkWorkspaceCopy(change.from, change.to, directory, retry);
  await writeFileAtomically(journal(directory), JSON.stringify(change));
  return retry;
}

export function clearWorkspaceChange(directory: string) {
  return removeFile(journal(directory), { force: true });
}

// Re-evaluate the selected path after Portal startup and on crash recovery.
// A stale alias must never grant Work access to a different volume.
export async function verifyWorkspaceTarget(change: WorkspaceChange, workspace: string) {
  if (workspace !== change.workspace || (await realpath(workspace)) !== change.to)
    throw new Error(t('workspaceTargetChanged'));
}

async function checkWorkspaceCopy(from: string, to: string, directory: string, retry: boolean) {
  const profile = await realpath(directory);
  if (contains(from, to) || contains(to, from) || contains(from, profile) || contains(to, profile))
    throw new Error(t('workspaceNested'));
  if (!retry && (await readdir(to)).length) throw new Error(t('workspaceNotEmpty'));
}

// Compare complete trees, including hidden entries and link targets. Never read through a link.
async function treeDigest(directory: string) {
  const hash = createHash('sha256');
  for (const name of (await readdir(directory)).sort()) {
    const file = path.join(directory, name);
    const info = await lstat(file);
    if (info.isSymbolicLink()) hash.update(JSON.stringify([name, 'link', await readlink(file)]));
    else if (info.isDirectory()) hash.update(JSON.stringify([name, 'dir', await treeDigest(file)]));
    else if (info.isFile()) {
      hash.update(JSON.stringify([name, 'file', info.size]));
      for await (const chunk of createReadStream(file)) hash.update(chunk);
    } else throw new Error(t('workspaceChanged'));
  }
  return hash.digest('hex');
}

export async function copyWorkspace(from: string, to: string, retry = false) {
  if (contains(from, to) || contains(to, from)) throw new Error(t('workspaceNested'));
  const occupied = (await readdir(to)).length > 0;
  if (occupied && !retry) throw new Error(t('workspaceNotEmpty'));
  if (!occupied) {
    for (const name of await readdir(from)) {
      await cp(path.join(from, name), path.join(to, name), {
        recursive: true,
        force: false,
        errorOnExist: true,
        verbatimSymlinks: true,
      });
    }
  }
  const [before, after] = await Promise.all([treeDigest(from), treeDigest(to)]);
  if (before !== after) throw new Error(t('workspaceChanged'));
}
