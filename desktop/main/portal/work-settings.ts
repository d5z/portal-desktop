import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { WorkError } from './work-items';

/**
 * What a person and their Being may tune (D12: few at first). A smaller number is always the tighter one. One table
 * holds the default and the range of each; nothing else in the client repeats them.
 */
export const workSettings = {
  /** How long an executor may stay silent before it counts as lost (D8). Stored and read only; nothing acts on it yet. */
  graceMinutes: { initial: 15, min: 1, max: 1440, unit: '分钟' },
  /** How many items the Being may end as done in a row with no person looking. */
  autoRunLimit: { initial: 10, min: 1, max: 100, unit: '件' },
  /** How long the Being may run on its own with no person looking. */
  autoRunHours: { initial: 8, min: 0.5, max: 72, unit: '小时' },
} as const;
export type WorkSettingKey = keyof typeof workSettings;
export type WorkSettingValues = Record<WorkSettingKey, number>;

const keys = Object.keys(workSettings) as WorkSettingKey[];

/**
 * One change to one setting, checked: the key is one of the three, the value is a finite number in its range, and a
 * larger value than the current one comes with a reason. Tightening needs none.
 */
export function settingChange(current: WorkSettingValues, input: { key?: unknown; value?: unknown; reason?: unknown }) {
  const key = keys.find(row => row === input.key);
  if (!key) throw new WorkError('invalid_argument', `key 无效：只能是 ${keys.join(' / ')}。`);
  const { min, max, unit } = workSettings[key];
  const { value } = input;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
    throw new WorkError('invalid_argument', `${key} 必须是 ${min} 到 ${max} 之间的数字（${unit}）。`);
  if (input.reason !== undefined && (typeof input.reason !== 'string' || input.reason.length > 1000))
    throw new WorkError('invalid_argument', 'reason 必须是不超过 1000 个字符的文本。');
  const reason = input.reason?.trim() || '';
  if (value > current[key] && !reason)
    throw new WorkError('invalid_argument', `放宽 ${key}（${current[key]}→${value}）必须写明理由（reason）。收紧不用。`);
  return { key, from: current[key], to: value, reason };
}

/** The settings of one Being, one file each. Until the first change there is no file, and every value is its default. */
export class WorkSettings {
  private writing: Promise<unknown> = Promise.resolve();
  constructor(private directory: string) {}
  private file(endpoint: string) { return path.join(this.directory, `${createHash('sha256').update(endpoint).digest('hex')}.json`); }
  async read(endpoint: string): Promise<WorkSettingValues> {
    const saved = await readFile(this.file(endpoint), 'utf8').then(text => JSON.parse(text) as Partial<WorkSettingValues>, error => {
      if (error.code !== 'ENOENT') throw error;
      return {};
    });
    return { ...Object.fromEntries(keys.map(key => [key, workSettings[key].initial])) as WorkSettingValues, ...saved };
  }
  /** One write at a time: `change` reads the current values and edits them in place. */
  update<T>(endpoint: string, change: (values: WorkSettingValues) => T) {
    const write = this.writing.then(async () => {
      const values = await this.read(endpoint);
      const result = change(values);
      await mkdir(this.directory, { recursive: true });
      const file = this.file(endpoint);
      await writeFile(file + '.tmp', JSON.stringify(values), { mode: 0o600 });
      await rename(file + '.tmp', file);
      return result;
    });
    this.writing = write.catch(() => undefined);
    return write;
  }
}
