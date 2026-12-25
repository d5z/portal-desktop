import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RecentChatHistory } from '../../desktop/main/chat/recent-history';
import { createPluginServices } from '../../desktop/main/plugins/services';
import { historyText } from '../../desktop/shared/chat/content';
import { localAttachmentNote } from '../../desktop/shared/chat/guide';
import { AttachmentMessageContent, originalMessageText } from '../../desktop/renderer/chat/components/message-content';
import { messageMarker, messageReferences } from '../../desktop/renderer/chat/attachments/services/messages';
import { HistoryCache, mergeHistoryRow, normalizeHistoryRows } from '../../desktop/renderer/chat/history/history-cache';
import { SceneHistoryStatuses } from '../../desktop/renderer/chat/history/scene-history-status';
import { createHistoryReconciler } from '../../desktop/renderer/chat/history/reconcile';
import { ChatState, type Message } from '../../desktop/renderer/chat/models/chat';

function imageHistory() {
  vi.stubGlobal('location', new URL('beings://chat/?scene_id=room'));
  onTestFinished(() => { vi.unstubAllGlobals(); });
  const state = new ChatState();
  let id = 0;
  const history = createHistoryReconciler(state, {
    nextId: () => ++id, selectedScene: () => ({ sceneId: 'room' }), historyOwner: () => null,
    liveReplyIds: () => new Set(), onStopMarker: vi.fn(), onUserTextChanged: vi.fn(), restoredHistory: new WeakSet(),
  }, new Map(), () => 0, () => true, vi.fn(), vi.fn());
  const upload = (name: string, attachmentRef = 'img_' + crypto.randomUUID()) => {
    const message: Message = {
      id: name, kind: 'message', role: 'user', text: 'same', sceneId: 'room', timestamp: '', label: 'you',
      consecutive: false, streaming: false, attachmentRef,
      attachmentUploads: [{ name, size: 3, direct: true }],
    };
    state.items.push(message);
    history.noteLocalEcho('user', message.text, message, message);
    return message;
  };
  return { state, upload, insert: history.insertCachedHistory };
}

const caption = { role: 'user', scene_id: 'room', content: 'same' };

it('matches a local document and image only to their own room, reference and text', () => {
  const { state, upload, insert } = imageHistory();
  const ref = 'doc_' + crypto.randomUUID();
  const live = upload('scan.png', ref);
  const receipt = { ...caption, scene_meta: { client_ref: ref } };
  insert(normalizeHistoryRows([
    { ...caption, seq: 1 },
    { ...receipt, seq: 2, scene_id: 'other' },
    { ...receipt, seq: 3, content: 'different' },
    { ...receipt, seq: 4, content: [
      { type: 'text', text: caption.content },
      { type: 'image', media_type: 'image/png', data: 'YWJj' },
    ] },
  ]));
  expect(state.items).toHaveLength(4);
  expect(live).toMatchObject({ historySeq: 4, attachmentRef: ref });
  const imageCache = new HistoryCache('https://fixture.test');
  const lookup = vi.spyOn(imageCache, 'peekPreviews').mockReturnValue({ images: [{ name: 'scan.png', blob: new Blob(['abc']) }], localNames: ['draft.pdf'] });
  const html = renderToStaticMarkup(createElement(AttachmentMessageContent, { message: live, imageCache }));
  expect(lookup).toHaveBeenCalledWith('room', ref);
  expect(html).toContain('scan.png');
  expect(html).toContain('draft.pdf');
  expect(html).toContain('same');
  imageCache.close();
});

it('preserves local file-only history without looking up a gateway message or requiring images', () => {
  const { state, insert } = imageHistory();
  const ref = 'doc_' + crypto.randomUUID();
  const row = { ...caption, seq: 1, content: 'Report (1).pdf' };
  const rows = normalizeHistoryRows([{ ...row, scene_meta: { client_ref: ref, guide: '/private/path' } }]);
  expect(rows).toEqual([{ ...row, attachmentRef: ref }]);
  expect(messageReferences(messageMarker('msg_' + 'a'.repeat(64)), ref)).toEqual([]);
  insert(rows);
  const message = state.items[0] as Message;
  expect(originalMessageText(message)).toBe(row.content);
  const html = renderToStaticMarkup(createElement(AttachmentMessageContent, { message }));
  expect(html).toContain(row.content);
  expect(html).not.toContain('attachment-fallback');
  expect(html).not.toContain('attachment-image');
});

it.each(['before', 'after'])('ignores an obsolete caption page replayed %s the receipt', order => {
  const { state, insert } = imageHistory();
  const ref = 'img_' + crypto.randomUUID();
  const stale = { ...caption, seq: 1, attachmentRef: ref, imageSource: 'caption' as const };
  const receipt = { ...caption, seq: 2, attachmentRef: ref, imageSource: 'client_ref' as const };
  if (order === 'before') insert([stale]);
  insert([receipt]);
  insert([stale]);
  insert([{ ...stale, seq: 2, attachmentRef: 'img_' + crypto.randomUUID() }]);
  expect(state.items).toHaveLength(2);
  expect(state.items[0]).not.toHaveProperty('attachmentRef', ref);
  expect(state.items[1]).toMatchObject({ historySeq: 2, attachmentRef: ref, imageSource: 'client_ref' });
});

it.each(['same page', 'separate pages'])('keeps both uploads when delayed receipts shift two same-caption photos (%s)', order => {
  const { state, upload, insert } = imageHistory();
  const a = upload('a.png');
  insert([{ ...caption, seq: 1 }]);
  const b = upload('b.png');
  insert([{ ...caption, seq: 2 }]);
  const rows = [a, b].map((message, index) => ({
    ...caption, seq: index + 2, attachmentRef: message.attachmentRef, imageSource: 'client_ref' as const,
  }));
  if (order === 'same page') insert(rows);
  else for (const row of rows) insert([row]);
  expect(state.items).toHaveLength(3);
  expect(state.items[0]).not.toHaveProperty('attachmentUploads');
  expect(state.items[1]).toBe(a);
  expect(state.items[2]).toBe(b);
  for (const [i, message] of [a, b].entries())
    expect(message).toMatchObject({ historySeq: i + 2, attachmentRef: rows[i].attachmentRef, imageSource: 'client_ref' });
});

it('moves a tentative upload aside when its sequence receives a different photo', () => {
  const { state, upload, insert } = imageHistory();
  const a = upload('a.png');
  const original = a.attachmentRef;
  insert([{ ...caption, seq: 1 }]);
  const b = upload('b.png');
  insert([{ ...caption, seq: 1, attachmentRef: b.attachmentRef, imageSource: 'client_ref' }]);
  expect(a.attachmentRef).toBe(original);
  insert([{ ...caption, seq: 2, attachmentRef: original, imageSource: 'client_ref' }]);
  expect(state.items).toHaveLength(2);
  expect(state.items[0]).toBe(b);
  expect(state.items[1]).toBe(a);
});

describe('durable history rows', () => {
  it.each(['doc_' + crypto.randomUUID(), 'msg_' + 'c'.repeat(64)])(
    'recovers %s from older Heart receipts without caching the attachment note',
    ref => {
      const text = '请读取报价单';
      const sent = text + localAttachmentNote(ref, { 1: '/private/报价单.xlsx', 2: null });
      const content = [{type:'text',text:sent},{type:'image',media_type:'image/png',data:'YWJj'}];
      const rows = normalizeHistoryRows([
        { ...caption, seq: 1, content: sent },
        { ...caption, seq: 2, content },
      ]);
      expect(rows).toEqual([1, 2].map(seq => ({ ...caption, seq, content: text, attachmentRef: ref })));
      expect(normalizeHistoryRows(rows, true)).toEqual(rows);
      expect(historyText(sent)).toBe(text);
      expect(historyText(content)).toBe(text);
    },
  );
  it('prefers an explicit receipt and leaves assistant text intact', () => {
    const ref = 'msg_' + 'f'.repeat(64);
    const content = caption.content + localAttachmentNote('doc_' + crypto.randomUUID(), { 1: '/private/input.xlsx' });
    const answer = { seq: 2, role: 'assistant', content };
    expect(normalizeHistoryRows([
      { ...caption, seq: 1, content, scene_meta: { client_ref: ref } },
      answer,
    ])).toEqual([{ ...caption, seq: 1, attachmentRef: ref }, answer]);
  });
  it('removes local paths before truncating recent questions and plugin history', async () => {
    const endpoint = 'https://fixture.test/being';
    const text = 'x'.repeat(15900);
    const note = localAttachmentNote('doc_' + crypto.randomUUID(), { 1: '/private/' + 'a'.repeat(150) + '.xlsx' });
    const messages = [
      { ...caption, seq: 1, content: text + note },
      { ...caption, seq: 2, role: 'being', content: 'answer' + note },
    ];
    const proxy = { handle: async (request: Request) => Response.json({
      messages: new URL(request.url).searchParams.get('after') === '2' ? [] : messages,
    }) };
    const identity = { endpoint };
    const recent = new RecentChatHistory(proxy, () => identity);
    expect(await recent.read(endpoint)).toMatchObject([{ seq: 1, content: text }]);
    const plugins = createPluginServices({
      contextKey: () => 'fixture', endpoint: () => endpoint, proxy,
      being: () => ({ connected: true, name: 'Test', sceneId: 'room', sceneLabel: 'Room' }),
      town: vi.fn(), confirmChat: vi.fn(),
    });
    const history = await plugins.call('being.history', {}, {
      manifest: {
        schemaVersion: 1, apiVersion: 1, id: 'example.history', name: 'History', version: '1.0.0',
        description: 'History test', author: 'Test', entry: 'index.html', capabilities: ['being.read'],
        contributes: { views: [] },
      },
      signal: new AbortController().signal, emit: vi.fn(), check: vi.fn(),
    });
    expect(history).toEqual({ sceneId: 'room', messages: [
      { role: 'user', content: text }, { role: 'being', content: 'answer' + note },
    ] });
  });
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
    expect(rows).toEqual([{seq:3,role:'user',content:'caption',attachmentRef:ref,imageSource:'client_ref'}]);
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


it('reuses global neighbors from status recovery without treating the page prefix as empty', async () => {
  const cache = new HistoryCache('https://fixture.test', 'v1');
  vi.spyOn(cache, 'readScene').mockResolvedValue([]);
  const page = [10, 20, 30].map(seq => ({seq, role: 'user', content: 'question', scene_id: 'other'}));
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({history_epoch: 'v1', messages: page}))
    .mockResolvedValueOnce(new Response(null, {status: 204}));
  const statuses = new SceneHistoryStatuses(new Set(['room']), vi.fn());
  await statuses.recover(cache, request, new AbortController().signal);
  expect(cache.coversRemoteGap(0, 10)).toBe(false);
  expect(cache.coversRemoteGap(10, 15)).toBe(true);
  expect(cache.coversRemoteGap(10, 30)).toBe(false);
  expect(cache.coversRemoteGap(20, 30)).toBe(true);
  cache.close();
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
