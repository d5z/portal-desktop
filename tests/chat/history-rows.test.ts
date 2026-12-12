import { describe, expect, it, vi } from 'vitest';
import { mergeHistoryRow, normalizeHistoryRows } from '../../desktop/renderer/chat/history/history-cache';
import { SceneHistoryStatuses } from '../../desktop/renderer/chat/history/scene-history-status';

describe('durable history rows', () => {
  it('retains readable cached content when a later snapshot is blank, and accepts a repaired reply', () => {
    const previous = { seq: 2, role: 'assistant', content: 'saved reply', scene_id: 'room' };
    for (const content of ['', ' \n ']) {
      expect(mergeHistoryRow(previous, { seq: 2, role: 'assistant', content })).toEqual(previous);
    }
    expect(mergeHistoryRow(previous, { ...previous, content: 'repaired reply' }).content).toBe('repaired reply');
    expect(normalizeHistoryRows([{ seq: 3, role: 'assistant', content: '' }])).toHaveLength(1);
  });
  it('orders by seq, preserves distinct equal text, and merges duplicate metadata', () => {
    expect(normalizeHistoryRows([
      { seq: 3, role: 'being', content: 'same' },
      { seq: 1, role: 'user', content: 'question', scene_id: 'room', scene_meta: { scene_label: 'Room' } },
      { seq: 2, role: 'being', content: 'same' },
      { seq: 1, role: 'user', content: 'question' },
    ])).toEqual([
      { seq: 1, role: 'user', content: 'question', scene_id: 'room', scene_label: 'Room' },
      { seq: 2, role: 'being', content: 'same' },
      { seq: 3, role: 'being', content: 'same' },
    ]);
  });
  it('accepts role-less protocol markers but rejects malformed rows before computing a cursor', () => {
    expect(normalizeHistoryRows([
      null, { seq: 9999, role: 'user' }, { seq: -1, role: 'being', content: 'invalid' },
      { seq: 5000, content: 'missing role' },
      { seq: 2, from: 'system', type: 'marker', content: '[breath yielded]' },
    ])).toEqual([{ seq: 2, role: 'system', from: 'system', type: 'marker', content: '[breath yielded]' }]);
  });
});

it('clears a recovered stop when a newer turn arrives and ignores late older rows', () => {
  const publish = vi.fn();
  const statuses = new SceneHistoryStatuses(new Set(['room']), publish);
  const marker = { seq: 10, role: 'system', type: 'marker', content: '[breath interrupted]', scene_id: 'room' };
  statuses.observe([marker]);
  statuses.observe([{ seq: 11, role: 'user', content: 'another request', scene_id: 'room' }]);
  statuses.observe([marker]);
  expect(publish.mock.calls).toEqual([[{ room: 'stopped' }], [{}]]);
});

it('keeps a recovered stop until a readable reply arrives', () => {
  const publish = vi.fn();
  const statuses = new SceneHistoryStatuses(new Set(['room']), publish);
  const reply = { role: 'being', scene_id: 'room' };
  statuses.observe([{ ...reply, seq: 10, role: 'system', type: 'marker', content: '[breath interrupted]' }]);
  statuses.observe([
    { ...reply, seq: 11, from: 'partial', content: 'intermediate output' },
    { ...reply, seq: 12, from: 'act_talk', content: 'work in progress' },
    { ...reply, seq: 13, from: 'final', content: ' ' },
  ]);
  expect(publish.mock.calls).toEqual([[{ room: 'stopped' }]]);
  statuses.observe([{ ...reply, seq: 13, from: 'final', content: 'saved reply' }]);
  expect(publish.mock.calls).toEqual([[{ room: 'stopped' }], [{}]]);
});
