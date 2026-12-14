const storageKey = 'attachment-image-sizes-v1';
type Size = { width: number; height: number };
function valid(value: unknown): value is Size {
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
function read(): Record<string, unknown> {
  try {
    const data = JSON.parse(localStorage.getItem(storageKey) || '{}');
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}
export function imagePreviewSize(endpoint: string, id: string): Size | undefined {
  const value = read()[JSON.stringify([endpoint, id])];
  if (!valid(value)) return;
  const scale = Math.min(1, 220 / value.width, 320 / value.height);
  return { width: value.width * scale + 2, height: value.height * scale + 2 };
}
export function rememberImageSize(endpoint: string, id: string, width: number, height: number) {
  const value = { width, height };
  if (!valid(value)) return;
  const entries = read(),
    key = JSON.stringify([endpoint, id]);
  delete entries[key];
  entries[key] = value;
  try {
    localStorage.setItem(
      storageKey,
      JSON.stringify(Object.fromEntries(Object.entries(entries).slice(-256))),
    );
  } catch {
    /* Preview remains usable without storage. */
  }
}
