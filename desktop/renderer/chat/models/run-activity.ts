import { displayReasoning, type ActivityEntry } from '../../shared/models/chat-activity';
import { completeToolActivity, newToolActivity } from './tool-activity';

const MAX_ENTRIES = 50;

function reasoningPreview(text = '') {
  const trimmed = displayReasoning(text.trim());
  return trimmed.length > 100 ? structuredClone(trimmed.slice(0, 99) + '…') : trimmed;
}

// One live log per scene. Published entries belong to the transcript and
// must stay unchanged if a later buffer resumes this same run.
export class RunActivity {
  private entries: ActivityEntry[] = [];
  private published?: ActivityEntry[];

  get length() {
    return this.entries.length;
  }

  get latestTool() {
    return this.entries.findLast((entry) => entry.type === 'tool' && !entry.done && !entry.error);
  }

  private append(entry: ActivityEntry) {
    this.published = undefined;
    this.entries.push(entry);
    // Keep every pending call until we can pair its result.
    while (this.entries.length > MAX_ENTRIES) {
      const completed = this.entries.findIndex((item) => item.done);
      if (completed < 0) break;
      this.entries.splice(completed, 1);
    }
  }

  appendReasoning(text: string) {
    const last = this.entries.at(-1);
    if (last?.type === 'think' && !last.done) {
      if (!text) return 'continued';
      this.published = undefined;
      last.text = (last.text || '') + text;
      return 'continued';
    }
    this.append({ type: 'think', text, ts: Date.now() });
    return 'started';
  }

  // A reply boundary ends reasoning but cannot confirm a tool result.
  finishReasoning() {
    const now = Date.now();
    for (const entry of this.entries) {
      if (entry.type !== 'think' || entry.done) continue;
      this.published = undefined;
      entry.done = true;
      entry.preview = reasoningPreview(entry.text);
      entry.duration = Math.max(1, Math.round((now - (entry.ts ?? now)) / 1000));
    }
  }

  startTool(data: Record<string, unknown>, id: string) {
    const entry = newToolActivity(this.entries, data, id, Date.now());
    if (!entry) return;
    this.finishReasoning();
    this.append(entry);
    return entry;
  }

  finishTool(data: Record<string, unknown>) {
    const entry = completeToolActivity(this.entries, data);
    if (entry) this.published = undefined;
    return entry;
  }

  snapshot() {
    // Only in-flight entries can change. Reuse completed steps across frames.
    return (this.published ??= this.entries.map((entry) => {
      if (entry.done) return entry;
      return entry.type === 'think'
        ? { ...entry, preview: reasoningPreview(entry.text) }
        : { ...entry };
    }));
  }

  reset(entries: ActivityEntry[] = []) {
    this.published = entries;
    this.entries = entries.map((entry) => (entry.done ? entry : { ...entry }));
  }
}
