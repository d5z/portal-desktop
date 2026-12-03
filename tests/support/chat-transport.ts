import { expect } from 'vitest';
import { withComposerCommandContext } from '../../desktop/renderer/chat/services/composer-command-context';

const end = '\n[/客户端斜杠功能上下文]';
const baseline = withComposerCommandContext('你好', false).slice('你好'.length);

// The visible text and scene cue must match exactly. Reject extra or repeated instructions.
export function ordinaryTurnText(message: unknown) {
  if (typeof message !== 'string') throw new TypeError('Expected a string chat payload');
  expect(baseline).toContain('普通讨论只读');
  expect(message.endsWith(baseline)).toBe(true);
  return message.slice(0, -baseline.length);
}

// Inspect instructions added specifically by a work reference separately from the ordinary-turn guide.
export function scopedGuidance(message: string) {
  const common = baseline.slice(0, -end.length);
  expect(message).toContain(common);
  return message.slice(message.indexOf(common) + common.length);
}
