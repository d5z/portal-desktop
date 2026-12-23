import { lstat } from 'node:fs/promises';
import { renameFile } from './file-operations';

const renameTimeoutMs = 30_000;

// Windows can deny a directory move while a reader holds any child open.
// Retry only the atomic move, never the copy or dependency installation.
export async function publishInstallDirectory(
  source: string,
  destination: string,
  timeoutError?: (cause: unknown, seconds: number) => Error,
) {
  const deadline = performance.now() + renameTimeoutMs;
  let delay = 500;
  for (;;) {
    try {
      return await renameFile(source, destination);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (process.platform !== 'win32' || (code !== 'EPERM' && code !== 'EBUSY')) throw error;
      const remaining = deadline - performance.now();
      if (remaining <= 0) throw timeoutError?.(error, renameTimeoutMs / 1000) ?? error;
      await new Promise((resolve) => setTimeout(resolve, Math.min(delay, remaining)));
      delay = Math.min(delay * 2, 2000);

      // An existing destination can also produce EPERM. Never retry over it.
      const absent = await lstat(destination).then(
        () => false,
        (failure: NodeJS.ErrnoException) => failure.code === 'ENOENT',
      );
      if (!absent) throw error;
    }
  }
}
