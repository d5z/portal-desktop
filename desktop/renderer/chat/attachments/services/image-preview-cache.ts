// Image messages may contain multiple full-size Blobs. Bound retained bytes
// independently of the message count, as for delivery previews.
const maxBytes = 24 * 1024 * 1024;

export class ImagePreviewCache<T> {
  private entries = new Map<string, { value: T; bytes: number }>();
  private used = 0;

  constructor(private readonly limit: number) {}

  get(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T, bytes: number) {
    this.delete(key);
    if (bytes > maxBytes) return;
    while (this.entries.size >= this.limit || this.used + bytes > maxBytes)
      this.delete(this.entries.keys().next().value!);
    this.entries.set(key, { value, bytes });
    this.used += bytes;
  }

  delete(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.used -= entry.bytes;
    this.entries.delete(key);
  }

  clear() {
    this.entries.clear();
    this.used = 0;
  }
}
