import { lstat, readdir, readFile, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { gt } from 'semver';
import migration from '../../github-migration.json';
import signing from '../../macos-signing.json';
import { removeFile } from '../platform/file-operations';
import { verifyMacSignature } from './mac-signature';
import { updateChannel } from './version';

const attemptId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

async function isDirectory(file: string) {
  return lstat(file).then(
    (stat) => stat.isDirectory(),
    (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return false;
    },
  );
}

// A retry can leave several helper journals. A live or unreadable journal
// takes priority over any earlier result for the same download.
async function* updateAttempts(directory: string, current: string) {
  const root = path.join(directory, 'client-updates');
  if (!updateChannel(current) || !(await isDirectory(root))) return;
  attempts: for (const attempt of await readdir(root, { withFileTypes: true })) {
    if (!attempt.isDirectory() || !attemptId.test(attempt.name)) continue;
    const folder = path.join(root, attempt.name);
    const entries = await readdir(folder, { withFileTypes: true });
    let completed = false;
    let target: string | undefined;
    let backupTime = 0;
    for (const entry of entries) {
      if (!/^install-.*\.json$/.test(entry.name)) continue;
      if (!entry.isFile()) continue attempts;
      const file = path.join(folder, entry.name);
      const text = await readFile(file, 'utf8');
      let status: { stage?: string; version?: string } | null;
      try {
        status = JSON.parse(text);
      } catch {
        continue attempts;
      }
      if (status?.stage === 'completed') {
        completed = true;
        // Older helpers only wrote the stage. They never shared a backup ID.
        if (status.version !== undefined) {
          if (!updateChannel(status.version) || gt(status.version, current)) continue attempts;
          target = status.version;
          backupTime = (await lstat(file)).mtimeMs;
        }
      } else if (!['failed', 'cancelled', 'shutdown-timeout'].includes(status?.stage ?? '')) {
        continue attempts;
      }
    }
    const files: string[] = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const version =
        /^(?:Being|portal-desktop)-(.+)-(?:macos-(?:arm64|x64)\.zip|windows-x64-Setup\.exe)$/.exec(
          entry.name,
        )?.[1];
      // The old GitHub helper records completion without a version. Its numeric
      // filename would otherwise sort above the RC it just installed.
      const migrated =
        completed && version === migration.base && current === migration.releaseVersion;
      if (
        version &&
        updateChannel(version) &&
        (target ? version === target : migrated || !gt(version, current))
      )
        files.push(path.join(folder, entry.name));
    }
    yield { id: attempt.name, completed, backupTime, files };
  }
}

// Explicit cleanup also covers historical downloads without a completion journal.
export async function cachedInstallers(directory: string, current: string) {
  const files = new Map<string, number>();
  for await (const attempt of updateAttempts(directory, current)) {
    for (const file of attempt.files) files.set(file, (await lstat(file)).size);
  }
  return files;
}

export async function pruneCompletedUpdates(directory: string, current: string, macApp?: string) {
  const backups: { stage: string; time: number }[] = [];
  for await (const attempt of updateAttempts(directory, current)) {
    if (!attempt.completed) continue;
    for (const file of attempt.files) await removeFile(file, { force: true });
    if (!macApp || !attempt.backupTime) continue;
    // Only new helpers share an attempt ID with their sibling staging directory.
    const stage = path.join(path.dirname(macApp), '.portal-desktop-update-' + attempt.id);
    if ((await isDirectory(stage)) && (await isDirectory(path.join(stage, 'Previous.app'))))
      backups.push({ stage, time: attempt.backupTime });
  }
  if (backups.length < 2) return;
  backups.sort((a, b) => b.time - a.time);
  for (const [index, { stage }] of backups.entries()) {
    const previous = path.join(stage, 'Previous.app');
    await verifyMacSignature(previous, signing.clientIdentifier);
    if (index === 0) continue;
    await removeFile(previous, { recursive: true });
    if (!(await readdir(stage)).length) await rmdir(stage);
  }
}
