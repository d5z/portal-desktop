import { createHash } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// Address-only data cannot establish the owner of a managed connection.
// Leave those files intact. Only unscoped clients use the legacy key.
export function workStorageKey(endpoint: string, subject?: string) {
  return createHash('sha256')
    .update(subject ? JSON.stringify([subject, endpoint]) : endpoint)
    .digest('hex');
}

// Each Work store serializes its writes. Keep the previous snapshot readable
// while Windows releases a transient handle on the file being replaced.
export async function writeWorkJson(file: string, value: unknown, beforeCommit?: () => void) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = file + '.tmp';
  await writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
  for (let attempt = 0; ; attempt++) {
    try {
      beforeCommit?.();
      return await rename(temporary, file);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (process.platform !== 'win32' || (code !== 'EPERM' && code !== 'EBUSY') || attempt === 5)
        throw error;
      await delay(25 * 2 ** attempt);
    }
  }
}
