// S7c 真窗口脚本用的 Codex 替身：一个只会说 `codex app-server` 那几句 JSON-RPC 的进程，从标准输入读、往标准输出写。
// 它不跑模型，不联网，不读任何凭据。客户端那头是真的：真的 CodexAdapter 经真的 JsonRpcProcess 把它当 Codex 起起来。
//
// 它会的事：
//   - 握手、列项目、列会话、建项目、开会话、读会话。
//   - turn/start：收下一轮，约一秒半以后交回结果。指令里有「订单库」的那一轮交回失败，报错是
//     `连不上数据库：connect ETIMEDOUT 10.0.3.12:5432`（和样例任务「给订单库加每晚自动备份」的报错同一句）；
//     别的都交回完成，并在工作目录里真的写一个 hello.txt。
//   - S7d 加的三种演法，也按指令里的词分（scripts/s7c-real-window.mjs 派的任务里没有这些词，它看到的替身和原来一样）：
//       「访问日志」：turn/start 收到了，一个字不回。客户端等到时限，自己停下（S7d 第 9 条「一直没回话」）。
//       「发布说明」：这一轮交回失败，和真的 Codex 没登录时一样：报错原话里有 401，并且在协议字段里写明
//                     `codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } }`（S7d 第 4 条，适配层按这个字段打标记）。
//       「鉴权」    ：这一轮交回失败，原话里也有 401 字样，但那是它干的活里的事，协议字段里什么都没写（S7d 第 4 条的反例）。
//   - 状态存在 S7C_CODEX_DIR/state.json 里，进程重起以后还在。
//   - S7C_CODEX_DIR 里有一个叫 down 的文件时：起来就退（退出码 1），在跑的也马上退。脚本用它演「执行器起不来」。
//
// 用法：由 scripts/s7c-real-window.mjs、scripts/s7d-real-window.mjs 和 tests/work-s7d.test.ts 起，不单独跑。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';

const directory = process.env.S7C_CODEX_DIR;
if (!directory) { console.error('S7C_CODEX_DIR 没有设：这个替身只由真窗口脚本和测试起。'); process.exit(2); }
mkdirSync(directory, { recursive: true });
const down = path.join(directory, 'down'), file = path.join(directory, 'state.json');
if (existsSync(down)) process.exit(1);
setInterval(() => { if (existsSync(down)) process.exit(1); }, 150);

const state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { projects: [], threads: [], next: 0 };
const save = () => writeFileSync(file, JSON.stringify(state, null, 2));
const now = () => Math.floor(Date.now() / 1000);
const id = prefix => `${prefix}-${++state.next}`;
const send = frame => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`);
const thread = threadId => {
  const found = state.threads.find(row => row.id === threadId);
  if (!found) throw new Error(`没有这个会话：${threadId}`);
  return found;
};
/** 会话交给客户端时不带轮次：轮次另有接口。 */
const bare = ({ turns, ...rest }) => ({ ...rest, turns: [] });
/** 这一轮交回的话。失败的那一句是执行器自己的报告：它干活时连不上一个数据库，它本身是被客户端连上了的。 */
const backupError = '连不上数据库：connect ETIMEDOUT 10.0.3.12:5432';
/** 指令里有哪个词，这一轮就交回哪一种失败。第二种带着 Codex 协议里说「没登录」的字段，第三种只是话里有 401。 */
const failures = [
  ['订单库', { message: backupError }],
  ['发布说明', { message: 'unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: https://api.openai.com/v1/responses', codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } } }],
  ['鉴权', { message: '登录接口返回 401 Unauthorized：测试账号的令牌过期了。其余 12 个接口都过了，报告在 report.md 里。' }],
];
/** 指令里有这个词的那一轮：turn/start 收到了，不回。 */
const silent = '访问日志';

/** 上次进程退出时还没交回的轮次，这次起来以后接着交回。 */
const finish = (owner, turn, text) => setTimeout(() => {
  if (turn.status !== 'inProgress') return;
  const error = failures.find(([word]) => text.includes(word))?.[1];
  if (!error) {
    try { writeFileSync(path.join(owner.cwd, 'hello.txt'), 'hello\n'); } catch { /* 目录没了就只交回话。 */ }
    turn.items.push({ id: id('item'), type: 'agentMessage', text: '写好了：hello.txt 里只有 hello 这一个词。' });
  }
  Object.assign(turn, { status: error ? 'failed' : 'completed', completedAt: now(), ...(error ? { error } : {}) });
  Object.assign(owner, { status: { type: 'idle' }, updatedAt: now() });
  save();
  send({ method: 'turn/completed', params: { threadId: owner.id, turn: { id: turn.id, status: turn.status } } });
}, 1500);
for (const owner of state.threads) for (const turn of owner.turns) if (turn.status === 'inProgress') finish(owner, turn, turn.items[0]?.content?.[0]?.text || '');

const methods = {
  initialize: () => ({ userAgent: 's7c-codex-stand-in' }),
  'model/list': () => ({ data: [], nextCursor: null }),
  'project/list': () => ({ data: state.projects, nextCursor: null }),
  'project/create': ({ name, roots }) => {
    const project = { id: id('project'), name, roots, createdAt: now() };
    state.projects.push(project);
    return { project };
  },
  'thread/list': () => ({ data: [...state.threads].sort((a, b) => b.updatedAt - a.updatedAt).map(bare), nextCursor: null }),
  'thread/start': ({ cwd, projectId }) => {
    const made = { id: id('thread'), name: null, preview: '', cwd, projectId: projectId || null, createdAt: now(), updatedAt: now(), status: { type: 'idle' }, turns: [] };
    state.threads.push(made);
    return { thread: bare(made) };
  },
  'thread/read': ({ threadId }) => ({ thread: bare(thread(threadId)) }),
  'thread/resume': ({ threadId }) => ({ thread: bare(thread(threadId)) }),
  'thread/unsubscribe': () => ({}),
  'thread/backgroundTerminals/clean': () => ({}),
  'thread/turns/list': ({ threadId, limit = 100, sortDirection = 'asc', itemsView }) => {
    const turns = [...thread(threadId).turns];
    if (sortDirection === 'desc') turns.reverse();
    return { data: turns.slice(0, limit).map(turn => itemsView === 'notLoaded' ? { ...turn, items: [] } : turn), nextCursor: null };
  },
  'turn/start': ({ threadId, input }) => {
    const owner = thread(threadId), text = (input || []).filter(part => part.type === 'text').map(part => part.text).join('\n');
    const turn = { id: id('turn'), status: 'inProgress', startedAt: now(), completedAt: null, items: [{ id: id('item'), type: 'userMessage', content: [{ type: 'text', text }] }] };
    owner.turns.push(turn);
    Object.assign(owner, { status: { type: 'active' }, updatedAt: now(), preview: owner.preview || text.slice(0, 80) });
    finish(owner, turn, text);
    return { turn };
  },
  'turn/interrupt': ({ threadId, turnId }) => {
    const owner = thread(threadId), turn = owner.turns.find(row => row.id === turnId);
    if (turn?.status === 'inProgress') {
      Object.assign(turn, { status: 'interrupted', completedAt: now() });
      Object.assign(owner, { status: { type: 'idle' }, updatedAt: now() });
      send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'interrupted' } } });
    }
    return {};
  },
};

createInterface({ input: process.stdin }).on('line', line => {
  let frame;
  try { frame = JSON.parse(line); } catch { return; }
  // 通知（没有 id）不用回。
  if (frame.id === undefined || !frame.method) return;
  const method = methods[frame.method];
  if (!method) return send({ id: frame.id, error: { code: -32601, message: `替身不会这一句：${frame.method}` } });
  // 收到了，不回：客户端那头这一句一直等不到回话。
  if (frame.method === 'turn/start' && JSON.stringify(frame.params?.input || '').includes(silent)) return;
  try {
    const result = method(frame.params || {});
    save();
    send({ id: frame.id, result });
  } catch (error) { send({ id: frame.id, error: { code: -32603, message: error.message } }); }
});
process.stdin.on('end', () => process.exit(0));
