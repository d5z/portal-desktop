import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// Each Work store serializes its writes. Keep the previous snapshot readable
// while Windows releases a transient handle on the file being replaced.
export async function writeWorkJson(file: string, value: unknown) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = file + '.tmp';
  await writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
  for (let attempt = 0; ; attempt++) {
    try {
      return await rename(temporary, file);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (process.platform !== 'win32' || (code !== 'EPERM' && code !== 'EBUSY') || attempt === 5)
        throw error;
      await delay(25 * 2 ** attempt);
    }
  }
}
