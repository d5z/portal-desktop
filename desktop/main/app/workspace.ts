import { lstat, mkdir, mkdtemp, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { t } from '../locales/app';
import { renameFile, removeFile, writeFileAtomically } from '../platform/file-operations';
import type { SecretStorage } from './settings';

async function readOptional(file: string) {
  return readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
}

// Neither a path from the renderer nor an imported workspace can register a root.
export async function dedicatedWorkspace(
  profile: string,
  subject: string,
  storage: SecretStorage,
  create: boolean,
) {
  const parent = path.join(profile, 'workspaces');
  if (create) await mkdir(parent, { recursive: true, mode: 0o700 });
  if (!(await lstat(parent)).isDirectory()) throw new Error(t('workspaceChanged'));
  const file = path.join(parent, subject + '.binding');
  const existing = await readOptional(file);
  const binding =
    existing === undefined
      ? undefined
      : JSON.parse(storage.decryptString(Buffer.from(existing, 'base64')));
  if (!binding && !create) throw new Error(t('workspaceChanged'));
  const root: string = binding ? binding.root : await mkdtemp(path.join(parent, 'workspace-'));
  if (
    path.dirname(root) !== parent ||
    path.dirname(await realpath(root)) !== (await realpath(parent))
  )
    throw new Error(t('workspaceChanged'));
  const info = await lstat(root, { bigint: true });
  if (!info.isDirectory() || !info.ino) throw new Error(t('workspaceChanged'));
  const identity = [info.dev, info.ino, info.birthtimeNs].join(':');
  if (binding) {
    if (binding.subject !== subject || binding.identity !== identity)
      throw new Error(t('workspaceChanged'));
  } else {
    const record = storage.encryptString(JSON.stringify({ root, subject, identity }));
    await writeFileAtomically(file, record.toString('base64'));
    // Single-use handoff. The engine also pins its own volume, file ID and creation time.
    await writeFileAtomically(
      path.join(parent, subject + '.new'),
      JSON.stringify({ name: path.basename(root), inode: info.ino.toString() }),
    );
  }
  return root;
}

export const stagedConnection = 'workspace-pending.json';
export const savedConnection = 'connection.json';

// SQLite owns the commit decision. A lost IPC reply or process exit cannot
// turn a committed permission change into a rollback of the directory alone.
export async function settleWorkspace(profile: string, acknowledged = false) {
  const file = path.join(profile, stagedConnection);
  const raw = await readOptional(file);
  if (raw === undefined) return false;
  if (!acknowledged) {
    const {
      workspaceChange: { subject, id },
    } = JSON.parse(raw);
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path.join(profile, 'permissions', 'permissions.sqlite3'));
    try {
      // Serialize cancellation with the engine's final check of the staged file.
      db.exec('BEGIN IMMEDIATE');
      const committed = db
        .prepare('SELECT 1 FROM workspace_commits WHERE subject=? AND id=?')
        .get(subject, id);
      if (!committed) {
        await removeFile(file);
        return false;
      }
    } finally {
      db.close();
    }
  }
  await renameFile(file, path.join(profile, savedConnection));
  return true;
}
