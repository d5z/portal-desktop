import { portalGuide } from '../../desktop/shared/chat/portal-context';
import { fitsInlineGuide } from '../../desktop/shared/chat/guide';
import { initializeLocale, locale, localeRuntime } from '../../desktop/shared/i18n';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { availableComposerCommands, composerCommandQuery, feedbackCommandDraft, insertComposerCommand, matchingComposerCommands, parseComposerCommands } from '../../desktop/renderer/chat/models/composer-commands';
import { composerGuide, feedbackFormat, feedbackGuide } from '../../desktop/renderer/chat/services/composer-command-context';
import { stripClientMessageContext } from '../../desktop/renderer/chat/services/local-file-context';
import { parseFeedbackDraft } from '../../desktop/shared/chat/feedback';
import { feedbackReplies } from '../../desktop/renderer/chat/models/feedback-drafts';
import { ChatState, type Message } from '../../desktop/renderer/chat/models/chat';
import { createChatRuntime } from '../support/scene-runtime';
import { SceneQueueStore } from '../../desktop/renderer/chat/runtime/queue';
import { HistoryCache } from '../../desktop/renderer/chat/history/history-cache';
import { workDraftLink } from '../../desktop/renderer/shared/lib/navigation';
import type { WorkStage } from '../../desktop/shared/work/domain';

it('sends the Work handover instructions with the selected scene and keeps the visible message short', () => {
  const text = '请接管这项任务。';
  const request = composerGuide(text, false, undefined, undefined, 'dispatch-scene', { itemId: 'work_fixture', id: 'dispatch-fixture' });
  expect(request).toContain('task.get id=work_fixture');
  expect(request).toContain('run.executors');
  expect(request).toContain('run.decline');
  expect(request).not.toMatch(/@work|portal_exec/);
  expect(request).toContain('run.start input={"item_id":"work_fixture","dispatch_id":"dispatch-fixture","scene_id":"dispatch-scene"');
  expect(request).toContain('收到回执即报告状态');
  expect(request).not.toContain(text);
});

it('uses the same language pack and fallback for Work replies and the panel', () => {
  const previous = locale;
  const remove = localeRuntime.addLanguage({ id: 'qab', label: 'Test', fallback: 'zh' });
  const request = () => composerGuide('test', false, undefined, undefined, 'main', { itemId: 'work_fixture', id: 'dispatch-fixture' });
  try {
    initializeLocale('qab');
    expect(request()).toContain('简短中文回复');
    const unregister = localeRuntime.register('renderer.chat', 'qab', { workReplyInstructions: 'Fixture reply' });
    try {
      expect(request()).toContain('Fixture reply');
    } finally {
      unregister();
    }
    initializeLocale('en');
    expect(request()).toContain('Reply briefly in English');
  } finally {
    remove();
    initializeLocale(previous);
  }
});

it('expands Work references into scoped commands only while sending', () => {
  const item = 'work_12345678-abcd-4321-9876-123456789abc';
  const goal = item.replace('work_', 'goal_');
  const project = item.replace('work_', 'proj_');
  const session = item.replace('work_', 'agent_codex_');
  const run = workDraftLink('报表', item, { kind: 'run', value: 'after-original-run' });
  const result = workDraftLink('报表', session, { kind: 'result', value: `${session}:turn-28` });
  const assignment = workDraftLink('报表', item, { kind: 'assign', value: 't_fixture_collaborator' });
  const share = workDraftLink('报表', item, { kind: 'share', value: 't_status_recipient' });
  const inputs = [
    [`请为 ${run} 安排下一轮执行。`, [`task.get id=${item}`, `run.start input={"item_id":"${item}","scene_id":"desktop-scene","request_id":"after-original-run"}`, `run.status id=${item}`, '确认未接收才可重试', '收到各项启动回执后立即结束本轮']],
    [`一起看看 ${result} 的第 2 版交付。`, [`delivery.get id=${session}:turn-28`, 'file 记录中的归档路径 path']],
    [`一起看看 ${workDraftLink('报表', item)} 的进度。`, [`task.get id=${item}`, '查询任务摘要', '按需用 task.get']],
    [`一起看看 ${workDraftLink('会话', session)} 的执行情况。`, [`run.history id=${session}`, '使用 next_cursor 续读']],
    [`帮我为 ${workDraftLink('目标', goal, { kind: 'plan' })} 编排`, [`goal.get id=${goal}`, '可编辑的 work-plan', '复用已有任务']],
    [`帮我为 ${workDraftLink('报表', item, { kind: 'plan' })} 编排`, [`task.get id=${item}`, `parentId 固定为 ${item}`, '单项交付沿用该任务']],
    [`双击说明也加到 ${workDraftLink('目标', goal, { kind: 'continue' })}`, [`goal.get id=${goal}`, 'goal.update', 'expectedVersion']],
    [`请解决 ${workDraftLink('报表', item, { kind: 'continue' })} 的阻塞并继续。`, [`task.get id=${item}`, 'run.retry', 'run.send', '操作后用 task.get 读回状态']],
    [`一起看看 ${workDraftLink('目标', goal)} 的进度。`, [`goal.get id=${goal}`]],
    [`帮我在 ${workDraftLink('项目', project, { kind: 'project' })} 创建一个任务：生成 HTML 看板`, [`project.get id=${project}`, `projectId 固定为 ${project}`, 'task.create', '用户明确要求开工时']],
    [`请把 ${assignment} 的指派私信发给「协作者」。\n\n> 任务正文`, ['完整 Town ID t_fixture_collaborator', '正文取该指派语句下面的引用块']],
    [`请私信「协作者」，分享 ${share} 的当前状态。\n\n> 当前状态：待验收`, ['完整 Town ID t_status_recipient', '保持任务负责人、状态和执行原样']],
  ] as const;
  for (const [visible, instructions] of inputs) {
    const request = composerGuide(visible, false, undefined, undefined, 'desktop-scene');
    expect(request).not.toContain(visible);
    expect(request).toContain('状态用面板里的中文名称');
    for (const instruction of instructions) expect(request).toContain(instruction);
    expect(request).toContain('portal_work');
    expect(request).not.toMatch(/@work|portal_exec|heart-portal work/);
    expect(request).not.toContain('只发 /work 时');
    expect(request).not.toContain('在同一 Being 对话按标题或派发记录定位任务');
  }
  for (const visible of [`> ${run}`, `\`\`\`md\n${run}\n\`\`\``, run.replace('after-original-run', 'invalid.request'), '[报表](beings://work/' + item + ')', '请为报表安排下一轮执行。']) {
    expect(composerGuide(visible, false)).toBe('');
  }
});

it('uses the visible Work object for Work questions and prioritizes an explicit reference', () => {
  const id = 'work_12345678-abcd-4321-9876-123456789abc';
  const visible = 'goal.get id=goal_11223344-abcd-4321-9876-123456789abc';
  const send = (text: string) => composerGuide(text, false, undefined, undefined, 'main', undefined, visible);
  expect(send('/work 这个目标进展如何？')).toContain(visible);
  expect(send('这个目标现在卡在哪？')).toContain(visible);
  expect(composerGuide('你好', false)).toBe('');
  expect(send('/work 看看 ' + workDraftLink('首页', id))).not.toContain(visible);
});

it('scopes Being interaction by task state without dispatching on review or progress checks', () => {
  const item = 'work_12345678-abcd-4321-9876-123456789abc';
  const scenarios: [WorkStage, string[]][] = [
    ['backlog', ['目标、规格和可验证的验收标准', '等我确认后再修改']],
    ['in_progress', [`run.status id=${item}`, '用 run.list 和对应的 run.history']],
    ['review', ['用 delivery.get', 'requirements', 'plan_version、goal_revision', '无法核验', '只做评估']],
    ['blocked', [`run.status id=${item}`, '用 run.list', '等我确认再重试', '用户明确要求处理阻塞并继续执行时']],
    ['done', ['已验收交付 ID', '保持结案状态']],
    ['cancelled', ['用 run.list', '保持已取消状态']],
  ];
  for (const [stage, instructions] of scenarios) {
    const text = `帮我看看 ${workDraftLink('库存看板', item, { kind: 'stage', value: stage })}。`;
    for (const visible of [text, '/work ' + text]) {
      const transport = composerGuide(visible, false);
      expect(transport).not.toContain(visible);
      expect(transport).toContain(`task.get id=${item}`);
      for (const instruction of instructions) expect(transport).toContain(instruction);
      for (const mutation of ['run.start', 'task.update', 'run.send input=', 'task.create', 'work-plan 围栏']) expect(transport).not.toContain(mutation);
      if (stage !== 'blocked') expect(transport).not.toContain('run.send');
    }
  }
});

it('inserts and sends subagent commands without a separate configuration step', () => {
  const draft = insertComposerCommand('核对报告', 'subagent');
  expect(draft).toBe('/subagent 核对报告');
  expect(composerGuide(draft, false)).toContain('subagent 可并行');
});

it('exposes Work and its client operations through slash commands without leaking instruction text into messages', () => {
  const text = '/work 在 Project-A 生成一份测试 HTML';
  expect(parseComposerCommands(text).commands).toEqual(['work']);
  expect(matchingComposerCommands('项目').map(command => command.id)).toEqual(['work']);
  const request = composerGuide(text, false);
  expect(request).toContain('用 portal_work 处理事项');
  expect(request).not.toContain('[客户端');
  expect(request).not.toContain(text);
  const scoped = composerGuide(text, false, undefined, undefined, 'desktop-work-scene');
  expect(scoped).toBe(request);
  expect(scoped).not.toContain(text);
});

it('keeps the actionable /work examples inline and out of ordinary messages', () => {
  const guide = composerGuide('/work 这两项进展如何？', false);
  const portal = portalGuide({
    scene_id: 'room',
    scene_meta: { client: 'desktop', scene_label: 'Room', portal_name: '测'.repeat(128), portal_status: 'running' },
  });
  expect(fitsInlineGuide(portal + '\n' + guide)).toBe(true);
  expect(guide).toContain('latest_run.id');
  for (const operation of ['task.create.help', 'task.create-status', 'run.status', 'run.request-status'])
    expect(guide).toContain(operation);
  const examples = guide.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line));
  expect(examples.map(example => example.operation)).toEqual([
    'task.list', 'task.get', 'goal.create', 'task.create', 'run.start', 'run.send',
  ]);
  expect(examples.find(e=>e.operation==='goal.create').input).toEqual({title: expect.stringMatching(/\S/), request_id: expect.any(String)});
  expect(guide).toContain('goal.create.help');
  expect(composerGuide('这两项进展如何？', false)).not.toContain('task.create.help');
});

it('leaves room for the confirmed plan references without generic /work examples', () => {
  const message = '/work 我已确认以下目标方案，请按此创建：河岸手册\n【纳入的步骤】\n制作日程\n【执行方式】\n仅登记';
  const guide = composerGuide(message, false);
  expect(guide).toContain('portal_work');
  expect(guide).not.toContain('task.create.help');
  expect(guide).not.toContain('run.send');
});

it('offers feedback only with desktop form support and does not reinterpret historical tokens', () => {
  expect(fitsInlineGuide(feedbackGuide)).toBe(true);
  expect(matchingComposerCommands('feed')).toEqual([]);
  expect(matchingComposerCommands('feed', false, true)).toEqual([]);
  for (const name of ['fee', 'feed', '反馈', '问题反馈']) {
    expect(matchingComposerCommands(name, true, true).map(command => command.id)).toEqual(['feed']);
  }
  expect(availableComposerCommands(true, true).map(command => command.id)).toContain('feed');
  expect(availableComposerCommands(true).map(command => command.id)).not.toContain('feed');
  expect(insertComposerCommand('/fee', 'feed')).toBe('/feed ');
  expect(insertComposerCommand('图标缺失', 'feed')).toBe('/feed 图标缺失');
  expect(insertComposerCommand('/feed 图标缺失', 'feed')).toBe('/feed 图标缺失');
  expect(feedbackCommandDraft('/feed')).toBe('');
  expect(feedbackCommandDraft('  /FEED  第一行\n第二行')).toBe('第一行\n第二行');
  expect(feedbackCommandDraft('/反馈 /image 原样保留')).toBe('/image 原样保留');
  expect(feedbackCommandDraft('/问题反馈 描述')).toBe('描述');
  expect(parseComposerCommands('/feed /work 示例').commands).toEqual([]);
  for (const text of ['/feed/path', '/feed.txt', '/feedback', '/work /feed', '聊聊 /feed', '/fee 描述']) {
    expect(feedbackCommandDraft(text)).toBeUndefined();
  }
});

it('restores only a matching completed feedback reply, without treating a follow-up question as draft text', () => {
  const message = (id: string, role: Message['role'], text: string, fields: Partial<Message> = {}): Message => ({
    kind: 'message', sceneId: 'main', id, role, text, streaming: false, timestamp: '', label: '', consecutive: false, ...fields,
  });
  const rows = [
    message('a', 'user', '/feed icon'),
    message('b', 'being', 'update', { proactive: true }),
    message('c', 'being', 'other', { sceneId: 'other' }),
    message('d', 'being', 'working', { interim: true }),
    message('e', 'being', 'draft'),
    message('f', 'being', 'unrelated'),
    message('g', 'user', '/feed'),
    message('h', 'system', 'stopped', { notice: 'stop' }),
    message('i', 'being', 'after stop'),
    message('j', 'user', '/feed'),
    message('k', 'being', 'partial', { persistedFrom: 'partial' }),
    message('l', 'user', '/feed'),
    message('m', 'user', 'ordinary question'),
    message('n', 'being', 'ordinary answer'),
    message('o', 'user', '/反馈'),
    message('p', 'being', 'second draft'),
  ];
  expect([...feedbackReplies(rows, 'main')]).toEqual([
    ['e', { notes: 'icon', legacy: 'draft' }], ['p', { notes: '', legacy: 'second draft' }],
  ]);
  const draft = {type:'being.feedback',version:1,description:'图标缺失',category:'bug'};
  const result = feedbackReplies([message('receipt','being',JSON.stringify(draft))], 'main');
  expect(result.get('receipt')?.draft).toEqual(draft);
  for (const text of ['你想反馈什么问题或建议？直接描述就好。','要反馈刚才的问题吗？','{"type":"being.feedback"']) {
    const items=[message('cmd','user','/feed'), message('reply','being',text)];
    expect(feedbackReplies(items, 'main').get('reply')?.legacy).toBeUndefined();
  }
});

it('accepts only the documented v1 feedback fields and rejects actions or account data', () => {
  const draft={type:'being.feedback',version:1,category:'feature_request',description:'建议支持快捷键'};
  const json=JSON.stringify(draft);
  expect(parseFeedbackDraft(json)).toEqual(draft);
  expect(parseFeedbackDraft('```json\n'+json+'\n```')).toEqual(draft);
  for(const patch of [{version:2},{type:'other'},{description:1},{category:'unknown'},{email:'test@example.com'},{submit:true},{description:'x'.repeat(65536)}])
    expect(parseFeedbackDraft(JSON.stringify({...draft,...patch}))).toBeUndefined();
  for(const value of [json.slice(0,-1),json+' comment','example '+json])expect(parseFeedbackDraft(value)).toBeUndefined();
  expect(feedbackGuide).toContain('being.feedback');
  expect(stripClientMessageContext('/feed 图标异常\n\n'+feedbackFormat)).toBe('/feed 图标异常');
  for (const edited of ['/feed', '/反馈 图标异常', '/FEED\n更新']) {
    expect(stripClientMessageContext(edited+'\n\n'+feedbackFormat)).toBe(edited);
  }
  expect(stripClientMessageContext('保留原文\n\n'+feedbackFormat)).toBe('保留原文\n\n'+feedbackFormat);
});

it('recognizes only explicit leading slash commands, including aliases and combinations', () => {
  expect(parseComposerCommands('/image /ui /subagent 做一张图').commands).toEqual(['image', 'ui', 'subagent']);
  expect(parseComposerCommands('/出图 /智能UI /子代理 需求').commands).toEqual(['image', 'ui', 'subagent']);
  expect(parseComposerCommands('/image /image 描述').commands).toEqual(['image']);
  for (const name of ['doc', '文档', 'html', 'md', 'markdown']) expect(parseComposerCommands('/' + name + ' 生成报告').commands).toEqual(['doc']);
  for (const text of ['解释 /image', '`/ui`', '```\n/ui\n```', '/image/example.png', '/help', '/unknown', 'https://test/ui']) {
    expect(parseComposerCommands(text).commands).toEqual([]);
    expect(composerGuide(text, false)).toBe('');
  }
});
it('routes /scene to the Desktop scene capability while keeping the visible message intact', () => {
  const text = '/scene 把项目讨论改名为交付讨论';
  expect(parseComposerCommands(text).commands).toEqual(['scene']);
  expect(matchingComposerCommands('对话').map(command => command.label)).toEqual(['对话']);
  expect(parseComposerCommands('/对话 列出对话').commands).toEqual(['scene']);
  expect(parseComposerCommands('/场景 列出对话').commands).toEqual(['scene']);
  expect(matchingComposerCommands('对话场景').map(command => command.id)).toEqual(['scene']);
  const request = composerGuide(text, false);
  expect(request).toContain('capability="scene"');
  for (const action of ['list', 'get', 'create', 'select', 'update', 'delete']) expect(request).toContain(`scene.${action}`);
  expect(request).toContain('"activate":true');
  expect(request).toContain('客户端主对话');
  expect(request).not.toContain(text);
  expect(request).not.toContain('[客户端');
});
it('filters and inserts without losing a draft or duplicating a selected function', () => {
  expect(composerCommandQuery('/')).toBe('');
  expect(composerCommandQuery('/image /智')).toBe('智');
  expect(composerCommandQuery('正文 /ui')).toBeNull();
  expect(composerCommandQuery('/ui ')).toBeNull();
  expect(matchingComposerCommands('出图').map(command => command.id)).toEqual(['image']);
  expect(insertComposerCommand('/image /智', 'ui')).toBe('/image /ui ');
  expect(insertComposerCommand('画一只猫', 'image')).toBe('/image 画一只猫');
  expect(insertComposerCommand('/image 画一只猫', 'image')).toBe('/image 画一只猫 ');
});
it('includes the document guide only in the request and preserves the visible command', () => {
  const text = '/doc 生成 HTML 报告';
  const request = composerGuide(text, false);
  expect(request).toContain('https://beings.town/seeds/izFYd7gqLYeHwKFXQVSX3');
  expect(request).not.toContain('Intelligent UI Beta');
  expect(request).not.toContain('[客户端');
  expect(request).not.toContain(text);
  expect(matchingComposerCommands('markdown').map(command => command.id)).toEqual(['doc']);
});

it('resolves cloud computer aliases and adds its guide only to the request', () => {
  for (const name of ['computer', '云电脑', '电脑', 'cloud']) {
    expect(parseComposerCommands(`/${name} 生成表格`).commands).toEqual(['computer']);
  }
  expect(matchingComposerCommands('云电脑').map(command => command.id)).toEqual(['computer']);
  const text = insertComposerCommand('生成表格', 'computer');
  const request = composerGuide(text, false);
  expect(request).toContain('https://beings.town/seeds/8U2i97peLWZSSLJf-QqDg');
  expect(request).not.toContain('Intelligent UI Beta');
  expect(request).not.toContain('[客户端');
  expect(request).not.toContain('/computer 生成表格');
  const combined = composerGuide('/doc /computer 生成报告', false);
  expect(combined).toContain('文档指南');
  expect(combined).toContain('云电脑指南');
});

it('combines guides separately from the original command text', () => {
  const text = '/image /ui /subagent 设计';
  const request = composerGuide(text, false, '{"title":"当前界面"}');
  expect(request).toContain('出图指南');
  expect(request).toContain('subagent 可并行');
  expect(request).toContain('智能 UI 协议');
  expect(request).toContain('当前界面');
  expect(request).not.toContain('[客户端');
  expect(request).not.toContain(text);
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('location', new URL('https://fixture.test/chat.html?scene_id=a'));
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => setTimeout(fn, 16));
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  vi.spyOn(HistoryCache.prototype, 'read').mockResolvedValue(null);
  vi.spyOn(HistoryCache.prototype, 'write').mockResolvedValue();
  vi.spyOn(SceneQueueStore.prototype, 'read').mockResolvedValue([]);
  vi.spyOn(SceneQueueStore.prototype, 'write').mockResolvedValue();
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it.each(['work', 'sub', 'goal', 'agent_codex'])('does not infer Work intent from a recent %s ID', async prefix => {
  vi.stubGlobal('location', new URL('beings://chat/?scene_id=a'));
  vi.stubGlobal('parent', {});
  const received: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const route = new URL(url).pathname;
    if (route === '/api/history') return Response.json({ messages: [
      { seq: 1, role: 'assistant', scene_id: 'a', content: `已派发 [报名页](beings://work/${prefix}_5f99bc14-a1c8-41dc-89db-6c9e80df4371)` },
      { seq: 2, role: 'user', scene_id: 'a', content: '网页可以打开了吗？' },
      { seq: 3, role: 'assistant', scene_id: 'a', content: '可以了，[报名页.html](file:///tmp/报名页.html)。' },
    ] });
    if (route === '/api/stream/active') return new Response(null, { status: 204 });
    if (route === '/api/chat/stream') {
      received.push(JSON.parse(String(init?.body)).message);
      return new Response('event: content_block_delta\ndata: {"delta":{"text":"查到了"}}\n\nevent: message_stop\ndata: {}\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
    }
    return Response.json({ sbs_enabled: false });
  }));
  const state = new ChatState(), runtime = createChatRuntime(state);
  const question = '帮我审阅这篇飞书文章';
  try {
    await runtime.start();
    await runtime.send(question);
    await vi.advanceTimersByTimeAsync(20);
    expect(received).toHaveLength(1);
    expect(received[0]).not.toMatch(/portal_work|@work|客户端斜杠功能上下文/);
    expect(stripClientMessageContext(received[0]).endsWith(question)).toBe(true);
    expect(state.items.some(item => item.kind === 'message' && item.role === 'user' && item.text === question)).toBe(true);
  } finally { runtime.dispose(); }
});

it.each([true, false])('expands direct, interrupted and queued sends and freezes context (has snapshot: %s)', async hasSnapshot => {
  const sends: string[] = [], guides: string[] = [], history: any[] = [];
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const route = new URL(input).pathname;
    if (route === '/api/history') return Response.json({ messages: history });
    if (route === '/api/stream/active') return new Response(null, { status: 204 });
    if (route === '/health') return new Response('OK fixture');
    if (route === '/api/chat/stream') {
      const body = JSON.parse(String(init?.body));
      sends.push(body.message);
      guides.push(body.scene_meta.guide);
      if (sends.length === 1) return new Response(new ReadableStream({ start(controller) { stream = controller; } }));
      if (sends.length === 2) return Response.json({ queued: true }, { status: 202 });
      return new Response('event: content_block_delta\ndata: {"delta":{"text":"完成"}}\n\nevent: message_stop\ndata: {}\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
    }
    return Response.json({ sbs_enabled: false });
  }));
  const state = new ChatState(), runtime = createChatRuntime(state);
  try {
    await runtime.start();
    await runtime.send('/image 猫');
    await vi.advanceTimersByTimeAsync(20);
    await runtime.send('/subagent 调研', [], { mode: 'interrupt' });
    await vi.advanceTimersByTimeAsync(20);
    expect(guides[0]).toContain('出图指南');
    expect(guides[1]).toContain('subagent 可并行');
    if (hasSnapshot) state.intelligentUISnapshots.a = '{"title":"发送时的界面"}';
    await runtime.send('/ui 预算');
    expect(state.items.some(item => item.kind === 'message' && item.queued && item.text === '/ui 预算')).toBe(true);
    state.intelligentUISnapshots.a = '{"title":"后来切换的界面"}';
    stream?.enqueue(new TextEncoder().encode('event: content_block_delta\ndata: {"delta":{"text":"完成"}}\n\nevent: message_stop\ndata: {}\n\n'));
    stream?.close(); stream = undefined;
    await vi.advanceTimersByTimeAsync(2500);
    expect(sends).toEqual(['/image 猫','/subagent 调研','/ui 预算']);
    expect(guides[2]).toContain('智能 UI 协议');
    if (hasSnapshot) expect(guides[2]).toContain('发送时的界面');
    else expect(guides[2]).not.toContain('当前选择');
    expect(guides[2]).not.toContain('后来切换的界面');
    history.push(...sends.map((content, i) => ({ seq: i + 1, role: 'user', scene_id: 'a', content })));
    history.push({ seq: 4, role: 'assistant', scene_id: 'a', content: '完成' });
    await runtime.refreshHistory();
    const users = state.items.filter(item => item.kind === 'message' && item.role === 'user');
    expect(users.map(item => item.kind === 'message' && item.text)).toEqual(['/image 猫', '/subagent 调研', '/ui 预算']);
    await runtime.send('普通消息');
    await vi.advanceTimersByTimeAsync(2500);
    expect(sends.at(-1)).toBe('普通消息');
  } finally { runtime.dispose(); try { stream?.close(); } catch {} }
});

it('validates slash UI snapshots before clearing the draft or staging a queue entry', async () => {
  const state = new ChatState(), runtime = createChatRuntime(state);
  state.draft = '/ui 修改';
  state.intelligentUISnapshots.a = JSON.stringify({values:{notes:'x'.repeat(100001)}});
  try {
    await runtime.send(state.draft);
    expect(state.draft).toBe('/ui 修改');
    expect(state.items.some(item => item.kind === 'message' && item.role === 'system' && item.text.includes('过长'))).toBe(true);
    expect(state.items.some(item => item.kind === 'message' && item.role === 'user')).toBe(false);
  } finally { runtime.dispose(); }
});
