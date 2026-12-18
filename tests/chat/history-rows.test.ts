import { describe, expect, it, vi } from 'vitest';
import { HistoryCache, mergeHistoryRow, normalizeHistoryRows } from '../../desktop/renderer/chat/history/history-cache';
import { SceneHistoryStatuses } from '../../desktop/renderer/chat/history/scene-history-status';

describe('durable history rows', () => {
  it('retains only the attachment identity from transient scene metadata', () => {
    const id = 'msg_' + 'b'.repeat(64);
    const row = {seq:42,role:'user',content:'',scene_id:'room'};
    const result = normalizeHistoryRows([{...row,scene_meta:{client_ref:id,guide:'private data',token:'secret'}}]);
    expect(result).toEqual([{...row,attachmentRef:id}]);
    expect(normalizeHistoryRows(result,true)).toEqual(result);
    expect(mergeHistoryRow(result[0],row)).toEqual(result[0]);
    expect(normalizeHistoryRows([{...row,scene_meta:{client_ref:'not-a-message'}}])).toEqual([row]);
  });
  it('keeps only the caption and local image reference in structured history rows', () => {
    const ref = 'img_' + crypto.randomUUID();
    const content = [{type:'text',text:'caption'},{type:'image',media_type:'image/png',data:'YWJj'}];
    const rows=normalizeHistoryRows([{seq:3,role:'user',content,scene_meta:{client_ref:ref}}]);
    expect(rows).toEqual([{seq:3,role:'user',content:'caption',attachmentRef:ref}]);
    expect(normalizeHistoryRows(rows,true)).toEqual(rows);
  });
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


it.each([409, 200])('restarts a scene scan at zero on a %i epoch change without contaminating the previous cache', async (status) => {
  const publish = vi.fn();
  const statuses = new SceneHistoryStatuses(new Set(['room', 'old']), publish);
  const cache = new HistoryCache('https://fixture.test', 'before');
  const marker = { role: 'system', type: 'marker', content: '[breath interrupted]' };
  vi.spyOn(cache, 'readScene').mockImplementation(async id => id === 'old' ? [{ ...marker, seq: 90, scene_id: id }] : []);
  const write = vi.spyOn(cache, 'write').mockResolvedValue();
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ history_epoch: 'before', messages: [{ ...marker, seq: 20, scene_id: 'room' }] }))
    .mockResolvedValueOnce(Response.json({ code: 'history_cursor_expired', history_epoch: 'new epoch' }, { status }))
    .mockResolvedValueOnce(Response.json({ history_epoch: 'new epoch', messages: [{ ...marker, seq: 1, scene_id: 'room' }] }))
    .mockResolvedValueOnce(Response.json({ history_epoch: 'new epoch', messages: [] }));
  await statuses.recover(cache, request, new AbortController().signal);
  expect(request.mock.calls.map(([path]) => path)).toEqual([
    '/api/history?limit=500&after=0&history_epoch=before',
    '/api/history?limit=500&after=20&history_epoch=before',
    '/api/history?limit=500&after=0&history_epoch=new%20epoch',
    '/api/history?limit=500&after=1&history_epoch=new%20epoch',
  ]);
  expect(publish.mock.calls).toEqual([[{ old: 'stopped' }], [{}], [{ room: 'stopped' }]]);
  expect(write).not.toHaveBeenCalled();
});
