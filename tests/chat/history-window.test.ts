import {describe,it,expect} from 'vitest';
import {historyWindowStart,historyRevealStart,HISTORY_WINDOW_PAGE} from '../../desktop/renderer/chat/hooks/use-history-window';
import {historyTargetBubble,inferredPushMessages,placeReplyActivity,replyBubbles} from '../../desktop/renderer/chat/models/reply-bubbles';
import type { Message } from '../../desktop/renderer/chat/models/chat';
import type { Run } from '../../desktop/renderer/shared/models/chat-activity';
const rows=(n:number)=>Array.from({length:n},(_,i)=>({kind:'separator' as const,id:String(i),text:''}));
describe('progressive chat history window',()=>{
 it('keeps an empty failed fragment separate so retry targets its own history seq',()=>{
  const first={kind:'message',id:'first',historySeq:1,role:'being',text:'part one',replyId:'reply',sceneId:'scene'} as Message;
  const missing={...first,id:'missing',historySeq:2,text:'',historyContentError:true};
  const last={...first,id:'last',historySeq:3,text:'part three'};
  expect(replyBubbles([first,missing,last])).toEqual([first,missing,last]);
 });
 it('locates a later durable fragment inside its combined reply bubble',()=>{
  const first={kind:'message',id:'first',historySeq:1,role:'being',text:'part one',replyId:'reply',sceneId:'scene'} as Message;
  const second={...first,id:'second',historySeq:2,text:'part two'};
  const items=[first,second],timeline=replyBubbles(items);
  expect(timeline).toHaveLength(1);
  expect(historyTargetBubble(items,timeline,2)?.id).toBe('first');
  expect(historyTargetBubble(items,[],2)).toBeUndefined();
  expect(historyTargetBubble(items,timeline,3)).toBeUndefined();
 });
 it('places activity above a combined reply even when history moved that reply ahead of its run',()=>{
  const first={kind:'message',id:'first',role:'being',sceneId:'main',text:'part one',replyId:'reply'} as Message;
  const second={...first,id:'second',text:'part two'};
  const next={...first,id:'next',text:'another reply',replyId:'another'};
  const run={kind:'run',id:'run',sceneId:'main',progressMessageId:'second',entries:[],start:1,label:'思考中',hint:'',arg:''} satisfies Run;
  expect(placeReplyActivity(replyBubbles([first,second,next,run])).map(item=>item.id)).toEqual(['run','first','next']);
  expect(placeReplyActivity(replyBubbles([run,first,second,next])).map(item=>item.id)).toEqual(['run','first','next']);
  expect(placeReplyActivity([{...first,interim:true}, {...run,progressMessageId:first.id}]).map(item=>item.id)).toEqual(['run','first']);
  const question={...first,id:'question',role:'user',text:'question'} as Message;
  expect(placeReplyActivity([{...run,progressMessageId:question.id},question]).map(item=>item.id)).toEqual(['question','run']);
 });
 it('infers only separate legacy messages after the scene has answered a user turn',()=>{
  const history = (historySeq:number, role:Message['role'], createdAt:number, overrides:Partial<Message> = {}):Message => ({
   kind:'message', id:String(historySeq), historySeq, role, createdAt, sceneId:'main',
   text:'message', streaming:false, label:'Being', timestamp:'', consecutive:false, ...overrides,
  });
  const items = [
   history(1,'being',1_000),
   history(2,'user',2_000),
   history(3,'being',4_000),
   history(4,'being',5_000),
   history(5,'being',240_000),
   history(6,'being',420_000,{proactive:false}),
   history(7,'user',430_000),
   history(8,'being',510_000,{interim:true}),
   history(9,'being',660_000),
  ];
  expect(inferredPushMessages(items,'main')).toEqual(new Set(['5']));
  expect(items[4].proactive).toBeUndefined();
 });
 it('expands a partial global-cache seed when the scene cache arrives',()=>{
  expect(historyWindowStart(rows(6),'4')).toBe(0);
  expect(historyWindowStart(rows(100),'98')).toBe(60);
  expect(historyWindowStart(rows(110),'60')).toBe(60);
 });
 it('search expands older history without removing messages already visible',()=>{
  expect(historyRevealStart(rows(100),'20','80')).toBe(20);
  expect(historyRevealStart(rows(100),'60','25')).toBe(15);
 });
 it('initially exposes only the latest page',()=>{
  expect(rows(300).slice(historyWindowStart(rows(300)))).toHaveLength(HISTORY_WINDOW_PAGE);
  expect(historyWindowStart(rows(12))).toBe(0);
 });
 it('keeps the same messages on the latest page when a tool record is restored',()=>{
  const messages=Array.from({length:45},(_,i)=>({kind:'message',id:String(i),role:'user',text:String(i)} as Message));
  const run={kind:'run',id:'run',progressMessageId:'21',entries:[],start:1,end:2,label:'done',hint:'',arg:''} satisfies Run;
  const restored=placeReplyActivity([...messages,run]);
  expect(restored.slice(historyWindowStart(restored)).filter(item=>item.kind==='message'))
    .toEqual(messages.slice(-HISTORY_WINDOW_PAGE));
 });
 it('includes the first reply’s activity without bringing back the previous question’s tools',()=>{
  const question={kind:'message',id:'q',role:'user',text:'question'} as Message;
  const first={...question,id:'a',role:'being',replyId:'reply',text:'first'} as Message;
  const second={...first,id:'b',text:'second'};
  const run=(id:string,progressMessageId:string):Run=>({kind:'run',id,progressMessageId,entries:[],start:1,end:2,label:'done',hint:'',arg:''});
  const items=placeReplyActivity(replyBubbles([
   question,first,second,run('old','q'),run('one','a'),run('two','b'),...rows(HISTORY_WINDOW_PAGE-1),
  ]));
  expect(items.slice(historyWindowStart(items)).slice(0,3).map(item=>item.id)).toEqual(['one','two','a']);
 });
 it('keeps the first visible message when newer replies arrive or older history is prepended',()=>{
  expect(historyWindowStart(rows(305),'260')).toBe(260);
  expect(historyWindowStart([{kind:'separator',id:'older',text:''},...rows(300)],'260')).toBe(261);
 });
 it('falls back safely after a full history rebuild replaces row identities',()=>{
  expect(historyWindowStart(rows(100),'removed')).toBe(60);
 });
});
