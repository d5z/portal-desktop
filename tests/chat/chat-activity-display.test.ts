import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatActivity } from '../../desktop/renderer/shared/components/chat-activity';
import bubbleStill from '../../desktop/renderer/shared/assets/being/being-bubble-still.svg';
import type { Run } from '../../desktop/renderer/shared/models/chat-activity';
import type { Message } from '../../desktop/renderer/chat/models/chat';
import { groupVisibleMessages, messageMood, quietProgressRuns } from '../../desktop/renderer/chat/models/reply-bubbles';
import { ConnectorCard, type CardEntry } from '../../desktop/renderer/chat/components/connector-card';
import type { ChatBridge } from '../../desktop/renderer/chat/services/bridge';
import { connectorToolIdentity, type ToolAction } from '../../desktop/shared/chat/connectors';

it('anchors notices to merged reply fragments only while their bubble is visible', () => {
  const bubble: Message = {
    kind: 'message', id: 'bubble', role: 'being', text: 'combined', sourceMessageIds: ['first', 'last'],
    timestamp: '', streaming: false, consecutive: false, label: 'Being',
  };
  const notice: Message = {
    kind: 'message', id: 'retry', role: 'system', text: 'retry', statusMessageId: 'last',
    timestamp: '', streaming: false, consecutive: false, label: 'system',
  };
  const group = groupVisibleMessages([bubble, notice]);
  expect(group.visibleTimeline).toEqual([bubble]);
  expect(group.bubbleNotices.get('last')).toEqual([notice]);
  expect(groupVisibleMessages([notice]).visibleTimeline).toEqual([notice]);
});

function renderPermissions(entries: CardEntry[]) {
  return renderToStaticMarkup(createElement(ConnectorCard, {
    entries, bridge: {} as ChatBridge, cancelled: false, continueDisabled: false,
    onRecord() {}, onCancel() {},
  }));
}

it('collapses repeated permission receipts on reload without hiding other accounts or tools', () => {
  const tool: ToolAction = {
    kind: 'connector_tool_enablement', version: 1, status: 'confirmation_required',
    installation_id: 'app', connection_id: 'account', being_profile_id: 'being',
    component_id: 'documents', export: 'edit', contract_digest: 'digest', expected_revision: 1,
    request_id: 'initial', expires_at: '2026-01-01T00:00:00Z',
  };
  const records: CardEntry[] = [
    {}, {request_id: 'replacement'}, {installation_id: 'other'}, {connection_id: 'other'},
    {being_profile_id: 'other'}, {component_id: 'other'}, {export: 'other'},
  ].map((changes, index) => {
    const key = 'enable:' + index;
    return {key, savedRecord: {
      key, kind: 'enable', name: 'receipt-' + index, status: index ? 'ready' : 'expired',
      toolIdentity: connectorToolIdentity({...tool, ...changes}),
    }};
  });
  const html = renderPermissions(records);
  expect(html).not.toContain('receipt-0');
  for (let i = 1; i < records.length; i++) expect(html).toContain('receipt-' + i);
  expect(html).not.toContain('<button');
});

it('keeps the permission receipt that expires later across time zones', () => {
  const tool = {kind: 'enable', status: 'ready', toolIdentity: 'docs/edit'} as const;
  const html = renderPermissions([
    {key: 'a', savedRecord: {...tool, key: 'a', name: 'Earlier', expiresAt: '2026-01-01T15:00:00+08:00'}},
    {key: 'b', savedRecord: {...tool, key: 'b', name: 'Later', expiresAt: '2026-01-01T08:00:00Z'}},
  ]);
  expect(html).toContain('Later');
  expect(html).not.toContain('Earlier');
});

it('shows the chosen cancelled receipt when a permission group collapses to a single card', () => {
  const tool = {kind: 'enable', toolIdentity: 'docs/edit'} as const;
  const html = renderPermissions([
    {key: 'a', savedRecord: {...tool, key: 'a', name: 'Old', status: 'expired', expiresAt: '2026-01-01T07:00:00Z'}},
    {key: 'b', savedRecord: {...tool, key: 'b', name: 'Deferred tool', status: 'cancelled', expiresAt: '2026-01-01T08:00:00Z'}},
  ]);
  expect(html).toContain('Deferred tool');
  expect(html).toContain('已暂缓');
  expect(html).not.toContain('Old');
  expect(html).not.toContain('<button');
});

it('classifies the original replies independently of the display language', () => {
  expect(messageMood([])).toBe('neutral');
  expect(messageMood(['感谢你', 'I LOVE it', 'API error'])).toBe('warm');
  expect(messageMood(['DEPLOY', '代码报错', '哈哈'])).toBe('cool');
});

const run: Run = {kind:'run',id:'quiet',start:1,status:'working',label:'处理任务',hint:'',arg:'',
  entries:[{type:'tool',text:'private diagnostic output',artifactPath:'/tmp/report.html'}]};
const render = (value: Run, showDetails = false) => renderToStaticMarkup(createElement(ChatActivity,{run:value,showDetails}));
it.each([
  ['queued','queued','1 项排队中'], ['running','running','1 项运行中'], ['done','done','全部完成'],
  ['cancelled','stopped','1 项已停止'], ['interrupted','stopped','1 项已停止'],
  ['failed','failed','1 项失败'], ['timeout','timeout','1 项超时'], ['budget_exhausted','budget_exhausted','1 项预算用尽'],
  ['unknown','unknown','1 项状态待确认'],
] as const)('distinguishes delegated %s in its compact entry', (status, displayStatus, label) => {
  const html=renderToStaticMarkup(createElement(ChatActivity,{run:{...run,scheduling:{hint:'',tasks:[
    {id:'child',sceneId:'a',createdAt:1,status},
  ]}},onOpenSubagents:()=>{}}));
  expect(html).toContain(`class="run-subagent-activity" data-status="${displayStatus}"`);
  expect(html).toContain(label);
  expect(html).toContain('run-subagent-mark');
  expect(html).not.toContain('run-delegation-label');
});
it.each(['done', 'running', 'queued', 'failed', 'cancelled', 'timeout', 'budget_exhausted'] as const)('never hides an unconfirmed child beside a %s child', status => {
  const html = renderToStaticMarkup(createElement(ChatActivity, {run: {...run, scheduling: {hint: '', tasks: [
    {id: 'unconfirmed', sceneId: 'a', createdAt: 1, status: 'unknown'},
    {id: 'other', sceneId: 'a', createdAt: 2, status},
  ]}}, onOpenSubagents: () => {}}));
  expect(html).toContain('1 项状态待确认');
  expect(html).not.toContain('全部完成');
});
it('keeps a failed child visible while another child is running', () => {
  const html = renderToStaticMarkup(createElement(ChatActivity, {run: {...run, scheduling: {hint: '', tasks: [
    {id: 'active', sceneId: 'a', createdAt: 1, status: 'running'},
    {id: 'failed', sceneId: 'a', createdAt: 2, status: 'failed'},
  ]}}, onOpenSubagents: () => {}}));
  expect(html).toContain('1 项运行中 · 1 项失败');
});
it.each([true, false])('exposes delegated work even when reasoning visibility is %s', showDetails => {
  const delegated: Run = {...run, scheduling: { hint: '', tasks: [
    {id:'child-a',sceneId:'a',createdAt:1,status:'running',brief:'Python 文件校验\n用内置运行环境写入文件'},
    {id:'child-b',sceneId:'a',createdAt:2,status:'done',brief:'Node 文件校验\n读回并校验'},
  ]}};
  const html = renderToStaticMarkup(createElement(ChatActivity, {run:delegated,showDetails,onOpenSubagents:()=>{}}));
  expect(html.match(/aria-label="查看子智能体执行详情"/g)).toHaveLength(1);
  expect(html).not.toContain('Python 文件校验');
  expect(html).toContain('子智能体 · 2 项');
  expect(html).toContain('1 项运行中');
  expect(html).not.toContain('run-delegation-label');
  expect(html).not.toContain('run-subagent-icons');
  const entry = html.indexOf('aria-label="查看子智能体执行详情"');
  expect(entry).toBeGreaterThan(html.indexOf('</summary>'));
  expect(entry).toBeLessThan(html.indexOf('</details>'));
  expect(html).not.toContain('run-subagent-messages');
  expect(html).not.toMatch(/<details[^>]*\bopen[= >]/);
  expect(html).not.toContain('用内置运行环境写入文件');
  expect(html).not.toContain('private diagnostic output');
  const finished = {...delegated,end:3,scheduling:{hint:'',tasks:delegated.scheduling!.tasks.map(task=>({...task,status:'failed' as const}))}};
  const completed = renderToStaticMarkup(createElement(ChatActivity, {run:finished,showDetails,onOpenSubagents:()=>{}}));
  expect(completed).toContain('2 项失败');
  expect(completed).not.toContain('查看本轮 subagent 执行详情');
});
function expectThinkingButterfly(html: string) {
  expect(html).toContain('media="(prefers-reduced-motion: no-preference)"');
  expect(html).toContain('being-bubble.svg');
  // The still image can be an inline SVG URL with HTML-escaped quotes.
  expect(html).toContain(`src="${renderToStaticMarkup(bubbleStill)}"`);
}
it('shows an accessible butterfly bubble without mounting the trace and preserves file results', () => {
  const html = render(run);
  expect(html).toContain('thinking-bubble');
  expectThinkingButterfly(html);
  expect(html).toContain('role="status"');
  expect(html).toContain('report.html');
  expect(html).not.toContain('run-activity');
  expect(html).not.toContain('private diagnostic output');
});
it('removes the successful thinking bubble while retaining generated files', () => {
  const html = render({...run,end:2,status:'done',outcome:'done'});
  expect(html).not.toContain('thinking-bubble');
  expect(html).toContain('report.html');
});
it.each(['error','timeout','stopped'] as const)('keeps the %s notice visible with reasoning hidden', status => {
  const html = render({...run,end:2,status,outcome:status,hint:'需要确认任务结果'});
  expect(html).toContain('需要确认任务结果');
  expect(html).toContain(`data-tone="${status === 'stopped' ? 'stopped' : 'error'}"`);
  expect(html).not.toContain('thinking-bubble');
});
it('can render the full activity when the preference is enabled', () => {
  expect(render({...run,end:2,status:'done'},true)).toContain('run-activity');
});

it('shows the butterfly beside live reasoning and keeps the timer and disclosure', () => {
  const live: Run = { ...run, status: 'thinking', label: '思考中', entries: [{ type: 'think' }] };
  const html = render(live, true);
  expectThinkingButterfly(html);
  expect(html).toContain('run-elapsed');
  expect(html).toContain('run-chevron');
  expect(html).not.toContain('thinking-bubble');
  expect(render({ ...live, waitingForReply: true, status: 'waiting' }, true)).not.toContain('thinking-butterfly');
  for (const outcome of ['done', 'stopped', 'error', 'timeout'] as const) {
    expect(render({ ...live, end: 3001, status: outcome, outcome }, true)).not.toContain('thinking-butterfly');
  }
});

it.each([
  {seconds:13, name:'exec', label:'在执行', expected:'用时 13 秒'},
  {seconds:73, name:'exec', label:'在执行', expected:'用时 1 分钟 13 秒'},
  {seconds:120, name:'read_file', label:'在读取', expected:'用时 2 分钟 0 秒'},
])('replaces the completed tool label with elapsed time: $expected', ({seconds,name,label,expected}) => {
  const html = render({...run,end:run.start+seconds*1000,status:'done',outcome:'done',
    entries:[{type:'tool',name,label,done:true}]},true);
  expect(html).toContain(expected);
  expect(html).not.toContain(label);
  expect(html).toContain('class="run-icon" aria-hidden="true"');
  expect(html).toContain('run-chevron');
  expect(html).not.toContain('run-activity running');
});

it('shows elapsed time for completed delegation with reasoning hidden', () => {
  const html = renderToStaticMarkup(createElement(ChatActivity, {
    run:{...run,end:run.start+73000,status:'done',outcome:'done',scheduling:{hint:'',tasks:[
      {id:'child',sceneId:'a',createdAt:1,status:'done'},
    ]}},showDetails:false,onOpenSubagents:()=>{},
  }));
  expect(html).toContain('用时 1 分钟 13 秒');
  expect(html).not.toContain('思考过程');
  expect(html).toContain('查看子智能体执行详情');
});

it.each(['working','error','stopped','timeout'] as const)('keeps the %s status instead of showing a completed duration', status => {
  const html = render({...run,status,end:status==='working' ? undefined : 73001,
    label:'当前状态',entries:[{type:'tool',label:'在执行'}]},true);
  expect(html).not.toContain('用时');
  expect(html).toContain(status==='working' ? '在执行' : '当前状态');
});

it.each(['error','timeout','stopped'] as const)('keeps the previous error beside its message but retires transient %s status', status => {
  const previous:Run = {...run,end:73001,status,outcome:status,label:'旧轮次异常',hint:'旧错误详情',
    entries:[{type:'tool',error:true,done:true,result:'旧工具错误',artifactPath:'/tmp/report.html'}]};
  const detailed = renderToStaticMarkup(createElement(ChatActivity,{run:previous,showDetails:true,superseded:true}));
  expect(detailed).toContain('用时 1 分钟 13 秒');
  expect(detailed).toContain('class="run-icon" aria-hidden="true"');
  expect(detailed).not.toContain('1 次工具调用失败');
  expect(detailed.includes('旧轮次异常')).toBe(status === 'error');
  expect(detailed).toContain('report.html');
  const quiet = renderToStaticMarkup(createElement(ChatActivity,{run:previous,showDetails:false,superseded:true}));
  expect(quiet.includes('chat-status-row')).toBe(status === 'error');
  expect(quiet).toContain('<details class="run-activity"');
  expect(quiet).not.toContain('1 次工具调用失败');
  expect(quiet.includes('旧轮次异常')).toBe(status === 'error');
  if (status === 'error') {
    const shown = renderToStaticMarkup(createElement(ChatActivity,{run:previous,superseded:true,errorAlreadyShown:true}));
    expect(shown).not.toContain('旧轮次异常');
  }
  expect(quiet).toContain('report.html');
  expect(previous.outcome).toBe(status);
  expect(previous.entries[0].result).toBe('旧工具错误');
});

it('shows only the latest progress per scene without losing errors or artifacts', () => {
  const runs = [run, {...run,id:'next'}, {...run,id:'other',sceneId:'other'}];
  const visible = quietProgressRuns(runs);
  expect([...visible]).toEqual(['next','other']);
  const html = renderToStaticMarkup(createElement(ChatActivity, {run,showDetails:false,showProgress:false}));
  expect(html).not.toContain('thinking-bubble');
  expect(html).toContain('report.html');
  expect(renderToStaticMarkup(createElement(ChatActivity, {run:{...run,status:'error'},showDetails:false,showProgress:false}))).toContain('data-tone="error"');
});

it('replaces the waiting bubble with streamed text and restores it for an interrupt or tool stage', () => {
  const reply:any = {kind:'message',role:'being',id:'reply',text:'回答',streaming:true};
  expect([...quietProgressRuns([reply,run])]).toEqual([]);
  expect([...quietProgressRuns([{...reply,streaming:false},run])]).toEqual(['quiet']);
  expect([...quietProgressRuns([reply,{...reply,id:'interrupt',role:'user',streaming:false},run])]).toEqual(['quiet']);
  expect([...quietProgressRuns([reply,{...run,sceneId:'other'}])]).toEqual(['quiet']);
});

it('keeps the stopped status in its run while preserving artifacts', () => {
  const stopped = {...run,end:2,status:'stopped' as const,stopHistorySeq:3};
  expect(render(stopped,false)).toContain('chat-status-row');
  expect(render(stopped,false)).toContain('report.html');
  expect(render({...stopped,status:'error'},false)).toContain('data-tone="error"');
  const notice:any={kind:'message',role:'system',id:'stop-notice',text:'停止尚未确认',notice:'stop',statusRunId:run.id};
  expect([...quietProgressRuns([run,notice])]).toEqual([]);
});

it.each([true,false])('renders a stopped turn without records as a compact notice (details %s)', showDetails => {
  const stopped:Run={...run,entries:[],label:'已停止',status:'stopped',outcome:'stopped',end:1001};
  const html=render(stopped,showDetails);
  expect(html).toContain('已停止');
  expect(html).toContain('用时 1 秒');
  expect(html).not.toContain('<details');
  expect(html).not.toContain('run-empty');
  expect(renderToStaticMarkup(createElement(ChatActivity,{run:stopped,showDetails,superseded:true}))).toBe('');
});

it('keeps elapsed time beside the collapsed thinking label', () => {
  const html=render({...run,start:Date.now()-13000,status:'thinking',label:'思考中',entries:[]},true);
  expect(html).toMatch(/class="run-label"[^>]*>思考中<\/span><span class="run-elapsed">· 13 秒<\/span>/);
  expect(html).not.toContain('总耗时');
});

it('keeps an elapsed row without an empty disclosure after a plain reply', () => {
  const html = render({...run, entries:[], end:2001, status:'done', outcome:'done'}, true);
  expect(html).toContain('用时 2 秒');
  expect(html).not.toContain('<details');
  expect(render({...run, entries:[], status:'thinking'}, true)).toContain('run-activity');
});

it.each(['queued', 'waiting', 'reconnecting'] as const)('shows %s as a passive status without a waiting bubble', status => {
  const html = render({...run, entries:[], status, label:'等待状态', waitingForReply:true});
  expect(html).toContain('等待状态');
  expect(html).not.toContain('thinking-bubble');
  expect(html).toContain('role="status"');
});
