import { describe, it, expect, vi } from 'vitest';
import { ConversationSearch, searchEntries } from '../../desktop/renderer/chat/history/conversation-search';
import { HistoryCache } from '../../desktop/renderer/chat/history/history-cache';
describe('conversation search',()=>{
 it('keeps user examples searchable and omits thinking prefixes from reply previews',()=>{
  const content = '<thinking>internal</thinking>\nanswer';
  const rows = ['user', 'being', 'assistant'].map((role, index) => ({ seq:index + 1, role, content }));
  expect(searchEntries(rows, 'internal')).toMatchObject([{ role:'user', text:content }]);
  expect(searchEntries(rows, 'answer').map(entry=>entry.text)).toEqual(['answer','answer',content]);
 });
 it('pages across scenes and matches replies as well as questions beyond a short preview',async()=>{
  const paths:string[]=[];
  const pages=[{messages:[{seq:1,role:'user',content:'计划',scene_id:'a'},{seq:2,role:'being',content:'x'.repeat(500)+'计划答案',scene_id:'b',scene_label:'读书'}]}, {messages:[{seq:3,role:'assistant',content:'计划三',scene_id:'c'}]}, {messages:[]}];
  const search=new ConversationSearch(async path=>{paths.push(path);return Response.json(pages.shift());});
  await search.sync(new AbortController().signal,()=>{});
  expect(paths).toEqual(['/api/history?limit=500&after=0','/api/history?limit=500&after=2','/api/history?limit=500&after=3']);
  const matches=searchEntries(search.rows,'计划');
  expect(matches.map(m=>m.sceneId)).toEqual(['c','b','a']);
  expect(matches[1].text).toContain('计划答案');
  expect(matches[1].sceneLabel).toBe('读书');
 });
 it('keeps a long matched phrase intact when the preview includes preceding context',()=>{
  const query='多段正文'.repeat(50);
  const [entry]=searchEntries([{seq:2,role:'being',content:'开头'.repeat(40)+query+'。'}],query);
  expect(entry.text).toContain(query);
 });
 it('stops when servers repeat a page and resumes without duplicating history',async()=>{
  const search=new ConversationSearch(async()=>Response.json({messages:[{seq:1,role:'being',content:'hello'}]}));
  await search.sync(new AbortController().signal,()=>{});
  await search.sync(new AbortController().signal,()=>{});
  expect(search.rows).toHaveLength(1);
  expect(searchEntries(search.rows,'HELLO')).toHaveLength(1);
  expect(searchEntries(search.rows,'')).toEqual([]);
 });
 it('reports incomplete history without discarding successful pages',async()=>{
  let count=0;const search=new ConversationSearch(async()=>++count===1?Response.json({messages:[{seq:1,role:'being',content:'reply'}]}):new Response('',{status:503}));
  await expect(search.sync(new AbortController().signal,()=>{})).rejects.toThrow();
  expect(searchEntries(search.rows,'reply')).toHaveLength(1);
 });
 it('merges local imports and remote results by sequence within the same history version', async () => {
  const cache = new HistoryCache('https://example.test', 'one/two');
  vi.spyOn(cache, 'read').mockResolvedValue({ lastSeq: 7, messages: [
   {seq: 7, role: 'user', content: 'cached', scene_id: 'work'},
   {seq: 2, role: 'being', content: 'imported'},
  ] });
  const paths: string[] = [];
  const search = new ConversationSearch(async path => {
   paths.push(path);
   if (paths.length > 1) return new Response(null, { status: 204 });
   return Response.json({history_epoch: cache.epoch, messages: [{seq: 7, role: 'user', content: 'updated'}]});
  }, () => cache);
  await search.sync(new AbortController().signal, () => {});
  expect(paths).toEqual(['/api/history?limit=500&after=0&history_epoch=one%2Ftwo', '/api/history?limit=500&after=7&history_epoch=one%2Ftwo']);
  expect(search.rows).toEqual([
   {seq: 2, role: 'being', content: 'imported'},
   {seq: 7, role: 'user', content: 'updated', scene_id: 'work'},
  ]);
 });
 it('starts a new search immediately after an account switch and ignores the old reply', async () => {
  let cache = new HistoryCache('https://old.test', 'same');
  vi.spyOn(cache, 'read').mockResolvedValue({lastSeq: 1, messages: [{seq: 1, role: 'user', content: 'private'}]});
  let finish!: (response: Response) => void;
  const first = new Promise<Response>(resolve => { finish = resolve; });
  const request = vi.fn().mockReturnValueOnce(first).mockResolvedValue(new Response(null, {status: 204}));
  const search = new ConversationSearch(request, () => cache);
  const signal = new AbortController().signal;
  const earlier = search.sync(signal, () => {});
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
  expect(search.rows[0].content).toBe('private');
  cache = new HistoryCache('https://new.test', 'same');
  vi.spyOn(cache, 'read').mockResolvedValue({lastSeq: 1, messages: [{seq: 1, role: 'being', content: 'current'}]});
  expect(search.rows).toEqual([]);
  await search.sync(signal, () => {});
  finish(Response.json({history_epoch:'same', messages: [{seq: 1, role: 'user', content: 'late'}]}));
  await earlier;
  expect(search.rows.map(row => row.content)).toEqual(['current']);
 });
 it.each([200,409])('clears previous matches when the runtime version changes (HTTP %s)', async status => {
  const cache = new HistoryCache('https://example.test', 'before');
  vi.spyOn(cache, 'read').mockResolvedValue({lastSeq: 1, messages: [{seq: 1, role: 'user', content: 'old'}]});
  const search = new ConversationSearch(async () => Response.json({
   code: 'history_cursor_expired', history_epoch: 'after', messages: [{seq: 1, role: 'being', content: 'new'}],
  }, {status}), () => cache);
  const counts: number[] = [];
  await expect(search.sync(new AbortController().signal, () => counts.push(search.rows.length))).rejects.toThrow();
  expect(counts).toEqual([1, 0]);
  expect(search.rows).toEqual([]);
 });
 it('restarts standalone pagination at zero after an expired cursor', async () => {
  const responses = [
   Response.json({history_epoch: 'old', messages: [{seq: 10, role: 'being', content: 'before'}]}),
   Response.json({code:'history_cursor_expired', history_epoch:'new'}, {status:409}),
   Response.json({history_epoch: 'new', messages: [{seq: 1, role: 'being', content: 'after'}]}),
   new Response(null, {status:204}),
  ];
  const paths: string[] = [];
  const search = new ConversationSearch(async path => { paths.push(path); return responses.shift()!; });
  await search.sync(new AbortController().signal, () => {});
  expect(paths[2]).toBe('/api/history?limit=500&after=0&history_epoch=new');
  expect(search.rows.map(row => row.content)).toEqual(['after']);
 });
});

it('searches earlier pages without keeping every body or an unbounded match list', async () => {
  const cache = new HistoryCache('https://fixture.test');
  const rows = Array.from({length:600}, (_,i) => ({
    seq:i+1,role:'being',content:'x'.repeat(8000)+(i<300?'match':'other'),
  }));
  const read = vi.spyOn(cache,'read').mockResolvedValue({messages:rows.slice(-200),lastSeq:600});
  const before = vi.spyOn(cache,'readBefore').mockImplementation(async (seq,count)=>rows.filter(row=>row.seq<seq).slice(-count));
  const search = new ConversationSearch(async () => new Response(null,{status:204}),()=>cache);
  await search.sync(new AbortController().signal,()=>{},'match');
  expect(read).toHaveBeenCalledWith(200, false);
  expect(before).toHaveBeenCalledTimes(2);
  expect(search.rows).toHaveLength(200);
  expect(search.rows[0].seq).toBe(101);
  expect(search.rows.every(row=>row.content.length<230 && row.content.includes('match'))).toBe(true);
});

it('resumes the same query after cancellation without reprocessing its excerpt', async () => {
  let release!: (value: Response) => void;
  const pending = new Promise<Response>((resolve) => { release = resolve; });
  const request = vi.fn()
    .mockReturnValueOnce(pending)
    .mockResolvedValueOnce(Response.json({messages: [{seq:1, role:'being', content:'x'.repeat(300)+'needle'}]}))
    .mockResolvedValueOnce(new Response(null, {status:204}));
  const search = new ConversationSearch(request);
  const first = new AbortController();
  const stale = search.sync(first.signal, () => {}, 'needle');
  first.abort();
  const current = search.sync(new AbortController().signal, () => {}, 'needle');
  release(Response.json({messages: [{seq:2, role:'being', content:'needle stale'}]}));
  await Promise.all([stale, current]);
  expect(search.entries('needle').map(entry => entry.text)).toEqual(['…'+'x'.repeat(55)+'needle']);
  expect(search.entries('another query')).toEqual([]);
});
