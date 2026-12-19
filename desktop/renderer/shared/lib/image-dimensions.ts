import type { CSSProperties } from 'react';

const storageKey = 'attachment-image-sizes-v1';
const maxStoredEntries = 256;
const maxMemoryEntries = 512;

export type ImageDimensions = { width: number; height: number };

let activeStorage: Storage | null | undefined;
let memory = new Map<string, ImageDimensions>();

function valid(value: unknown): value is ImageDimensions {
  return (
    !!value &&
    typeof value === 'object' &&
    'width' in value &&
    typeof value.width === 'number' &&
    'height' in value &&
    typeof value.height === 'number' &&
    Number.isFinite(value.width) &&
    Number.isFinite(value.height) &&
    value.width > 0 &&
    value.height > 0 &&
    value.width <= 100000 &&
    value.height <= 100000
  );
}

function currentStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function ensureLoaded() {
  const storage = currentStorage();
  if (storage === activeStorage) return storage;
  activeStorage = storage;
  memory = new Map();
  if (!storage) return null;
  try {
    const parsed = JSON.parse(storage.getItem(storageKey) || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [key, value] of Object.entries(parsed)) {
        if (valid(value)) memory.set(key, { width: value.width, height: value.height });
      }
    }
  } catch {
    /* Preview remains usable without storage. */
  }
  return storage;
}

export function readImageDimensions(scope: string, id: string): ImageDimensions | undefined {
  if (!id) return undefined;
  ensureLoaded();
  const key = JSON.stringify([scope, id]);
  const found = memory.get(key);
  if (!found) return undefined;
  memory.delete(key);
  memory.set(key, found);
  return found;
}

export function rememberImageDimensions(
  scope: string,
  id: string,
  width: number,
  height: number,
): void {
  if (!id) return;
  const value = { width, height };
  if (!valid(value)) return;
  const storage = ensureLoaded();
  const key = JSON.stringify([scope, id]);
  const existing = memory.get(key);
  if (existing && existing.width === width && existing.height === height) return;
  memory.delete(key);
  memory.set(key, value);
  while (memory.size > maxMemoryEntries) {
    const oldest = memory.keys().next().value;
    if (oldest === undefined) break;
    memory.delete(oldest);
  }
  if (!storage) return;
  try {
    storage.setItem(
      storageKey,
      JSON.stringify(Object.fromEntries([...memory.entries()].slice(-maxStoredEntries))),
    );
  } catch {
    /* Preview remains usable without storage. */
  }
}

export function imageDimensionStyle(size?: ImageDimensions): CSSProperties | undefined {
  if (!size) return undefined;
  return {
    '--img-w': size.width,
    '--img-h': size.height,
  } as CSSProperties;
}
