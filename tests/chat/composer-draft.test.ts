import { afterEach, expect, it, vi } from 'vitest';
import { ChatState } from '../../desktop/renderer/chat/models/chat';
import { createComposerDraft } from '../../desktop/renderer/chat/runtime/composer-draft';
import { ComposerDraftStore } from '../../desktop/renderer/chat/runtime/draft-store';

const picture = { name: 'proof.png', type: 'image/png', size: 3, base64: 'YWJj' };
const original = { text: '  报价\n\n保留原文 🐾  ', files: [picture], invalid: false };

function fixture() {
  vi.stubGlobal('location', new URL('https://fixture.test/?scene_id=a&history_scope=alice'));
  const state = new ChatState();
  const lifetime = new AbortController();
  const store = new ComposerDraftStore('alice');
  const write = vi.spyOn(store, 'write').mockResolvedValue();
  let restore!: (value: typeof original) => void;
  vi.spyOn(store, 'read').mockImplementation(() => new Promise(resolve => { restore = resolve; }));
  let next = 0;
  const draft = createComposerDraft(state, lifetime.signal, () => ++next, vi.fn(), vi.fn(), store);
  return { state, lifetime, draft, write, restore };
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('restores only into the editor and keeps overridden and restored queue sends independent', async () => {
  const { state, draft, write, restore } = fixture();
  restore(original);
  await draft.prepareSend();
  expect(state.draft).toBe(original.text);
  expect(draft.snapshot()).toMatchObject([picture]);
  expect(state.files).toEqual(draft.snapshot());
  expect(state.queued).toBe(0);
  expect(state.items.some(item => item.kind === 'message' && item.role === 'user')).toBe(false);
  draft.stageQueuedSend('another message', []);
  expect(state.draft).toBe(original.text);
  expect(write).not.toHaveBeenCalled();
  draft.removePending(0);
  expect(write).toHaveBeenCalledWith('a', { files: [] });
  state.draft = '';
  expect(write).toHaveBeenLastCalledWith('a', { text: '' });
});

it('does not erase a pending attachment restore when a user types and then clears text', async () => {
  const { state, draft, write, restore } = fixture();
  state.draft = 'new';
  state.draft = '';
  const prepared = draft.prepareSend();
  restore(original);
  expect(await prepared).toBe(false);
  expect(state.draft).toBe('');
  expect(draft.snapshot()).toMatchObject([picture]);
  expect(write.mock.calls).toEqual([['a', { text: 'new' }], ['a', { text: '' }]]);
});

it('appends new selections after a delayed restore without resurrecting old text', async () => {
  vi.stubGlobal('FileReader', class {
    result = 'data:text/plain;base64,YWJj';
    onload = () => {};
    readAsDataURL() { this.onload(); }
  });
  const { state, draft, write, restore } = fixture();
  state.draft = 'later';
  draft.handleFiles([new File(['abc'], 'quote.txt', { type: 'text/plain' })]);
  restore(original);
  await draft.prepareSend();
  expect(state.draft).toBe('later');
  expect(draft.snapshot().map(file => file.name)).toEqual(['proof.png', 'quote.txt']);
  expect(write).toHaveBeenLastCalledWith('a', { files: [picture, {
    name: 'quote.txt', type: 'text/plain', size: 3, base64: 'YWJj',
  }] });
});

it('discards a late read after the conversation is disposed', async () => {
  const { lifetime, state, draft, write, restore } = fixture();
  lifetime.abort();
  restore(original);
  await draft.prepareSend();
  expect(state.draft).toBe('');
  expect(draft.snapshot()).toEqual([]);
  expect(write).not.toHaveBeenCalled();
});

it.each([true, false])('keeps a durable draft until the outbox succeeds (new input %s)', async newer => {
  const { state, draft, write, restore } = fixture();
  restore(original);
  await draft.prepareSend();
  const queued = draft.stageQueuedSend(state.draft)!;
  expect(state.draft).toBe('');
  expect(write).not.toHaveBeenCalled();
  if (newer) state.draft = original.text;
  queued.onQueued?.();
  expect(write.mock.calls).toEqual([['a', { text: newer ? original.text : '', files: [] }]]);
});
