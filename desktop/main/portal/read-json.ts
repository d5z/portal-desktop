import { readFile } from 'node:fs/promises';

/** JSON.parse can quote credentials from a malformed service record in its error. */
export async function readPortalJson<T>(file: string, invalidMessage: string): Promise<T> {
  const text = await readFile(file, 'utf8');
  try {
    return JSON.parse(text) as T;
  } catch {
    throw Object.assign(new Error(invalidMessage), { path: file });
  }
}
