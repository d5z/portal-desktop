import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { workTouches, type WorkEventActor, type WorkTouch } from '../../shared/work';
import { WorkError } from './work-items';

/**
 * What a person and their Being may tune (D12: few at first). A smaller number is always the tighter one. One table
 * holds the default and the range of each; nothing else in the client repeats them.
 */
export const workSettings = {
  /** How long an executor may stay silent before its run counts as lost and is read as failed (D8). */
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

/** The entries a keyword can stand for. `ambiguous` is not among them: two readings are not found by a word, only declared. */
export type WorkKeywordTouch = Exclude<WorkTouch, 'ambiguous'>;
export type WorkKeywords = Record<WorkKeywordTouch, string[]>;
/**
 * The keyword table a dispatch is read against before it starts (D10), as it is until someone changes it. A word that
 * is found in what is to be done says the dispatch may touch its entry. This is the only place the defaults are written.
 */
export const workThresholdKeywords: Readonly<Record<WorkKeywordTouch, readonly string[]>> = {
  irreversible: ['push --force', 'force push', 'rm -rf', 'drop table', 'truncate'],
  outward: ['deploy', '部署', '上线', 'merge 到 main', 'merge 到 master', '合进主干', '发邮件', 'send email', '发帖', '发布', 'publish'],
  spend: ['付费', '购买', 'purchase', '订阅'],
  others: [],
};
const keywordTouches = Object.keys(workThresholdKeywords) as WorkKeywordTouch[];

/** Text the way keywords are looked for in it: case and the amount of white space make no difference. */
export const keywordText = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Whether a keyword is found in a text, both as `keywordText` gives them. The keyword is looked for as one string. An
 * end of it that is a Latin letter or a digit has to be the end of a word: no Latin letter or digit comes right before
 * or after it there. So `deploy` is found in "deploy to prod" and in "把deploy跑一下", and not in "redeployment";
 * `rm -rf` is found in "rm -rf build/", and not in "farm -rf" or "rm -rfv". An end that is anything else, a Chinese
 * character or a sign, is held to nothing: 发布 is found wherever those two characters are.
 */
export function keywordFound(text: string, word: string) {
  const letter = (char: string | undefined) => !!char && /[a-z0-9]/.test(char);
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
    // Here the keyword is a part of a longer word when a letter of its own meets a letter of the text.
    const part = (letter(word[0]) && letter(text[at - 1])) || (letter(word.at(-1)) && letter(text[at + word.length]));
    if (!part) return true;
  }
  return false;
}

/**
 * One change to the keyword table, checked: one word is added to an entry or removed from it. A person does either. A
 * Being only adds: the table is what stops it, so it may make it stop more often and never less. Removing a word needs a reason.
 */
export function keywordChange(current: WorkKeywords, input: { touch?: unknown; add?: unknown; remove?: unknown; reason?: unknown }, actor: WorkEventActor) {
  const touch = keywordTouches.find(row => row === input.touch);
  if (!touch) throw new WorkError('invalid_argument', input.touch === 'ambiguous' ? `${workTouches.ambiguous}（ambiguous）没有关键词：它只认申报。` : `touch 无效：只能是 ${keywordTouches.join(' / ')}。`);
  const change = input.add !== undefined && input.remove === undefined ? 'added' as const : input.remove !== undefined && input.add === undefined ? 'removed' as const : undefined;
  const said = change === 'added' ? input.add : input.remove;
  if (!change || typeof said !== 'string' || !keywordText(said) || said.length > 80)
    throw new WorkError('invalid_argument', '一次改一个词：带 add 或 remove 其中一个，是不超过 80 个字符的文字。');
  if (input.reason !== undefined && (typeof input.reason !== 'string' || input.reason.length > 1000))
    throw new WorkError('invalid_argument', 'reason 必须是不超过 1000 个字符的文本。');
  const word = keywordText(said), reason = input.reason?.trim() || '';
  if (change === 'removed' && actor.kind !== 'human')
    throw new WorkError('forbidden_boundary', '关键词只有人能删。你可以加词：@work config {"touch":"…","add":"…"}。', 403);
  if (change === 'removed' && !reason) throw new WorkError('invalid_argument', `删掉「${word}」以后，带这个词的派发不再被拦下来确认，必须写明理由（reason）。加词不用。`);
  const has = current[touch].includes(word);
  if (change === 'removed' && !has) throw new WorkError('not_found', `${touch} 的关键词里没有「${word}」。现在有：${current[touch].join('、') || '（空）'}`, 404);
  return { touch, word, change, reason, changed: change === 'removed' || !has };
}

interface SavedSettings extends Partial<WorkSettingValues> { keywords?: WorkKeywords }

/** The settings of one Being, one file each. Until the first change there is no file, and every value is its default. */
export class WorkSettings {
  private writing: Promise<unknown> = Promise.resolve();
  constructor(private directory: string) {}
  private file(endpoint: string) { return path.join(this.directory, `${createHash('sha256').update(endpoint).digest('hex')}.json`); }
  private load(endpoint: string) {
    return readFile(this.file(endpoint), 'utf8').then(text => JSON.parse(text) as SavedSettings, error => {
      if (error.code !== 'ENOENT') throw error;
      return {} as SavedSettings;
    });
  }
  async read(endpoint: string): Promise<WorkSettingValues> {
    const saved = await this.load(endpoint);
    return Object.fromEntries(keys.map(key => [key, saved[key] ?? workSettings[key].initial])) as WorkSettingValues;
  }
  /** The keyword table of this Being: the defaults until the first word is added or removed. */
  async keywords(endpoint: string): Promise<WorkKeywords> {
    return (await this.load(endpoint)).keywords ?? Object.fromEntries(keywordTouches.map(touch => [touch, [...workThresholdKeywords[touch]]])) as WorkKeywords;
  }
  /** One write at a time. */
  private write<T>(endpoint: string, change: (saved: SavedSettings) => Promise<T>) {
    const write = this.writing.then(async () => {
      const saved = await this.load(endpoint);
      const result = await change(saved);
      await mkdir(this.directory, { recursive: true });
      const file = this.file(endpoint);
      await writeFile(file + '.tmp', JSON.stringify(saved), { mode: 0o600 });
      await rename(file + '.tmp', file);
      return result;
    });
    this.writing = write.catch(() => undefined);
    return write;
  }
  /** `change` reads the current values and edits them in place. */
  update<T>(endpoint: string, change: (values: WorkSettingValues) => T) {
    return this.write(endpoint, async saved => {
      const values = await this.read(endpoint);
      const result = change(values);
      Object.assign(saved, values);
      return result;
    });
  }
  /** `change` reads the current keyword table and edits it in place. */
  updateKeywords<T>(endpoint: string, change: (keywords: WorkKeywords) => T) {
    return this.write(endpoint, async saved => {
      const keywords = await this.keywords(endpoint);
      const result = change(keywords);
      saved.keywords = keywords;
      return result;
    });
  }
}
