import { stripScenePortalNotice } from './scene-portal-context';
import { stripWorkHere } from './work-here-block';

/**
 * `@task`: everything a Being is told about tasks. Seven verbs, and this one manual. `@work` stays for the page and for
 * the client itself, and no text a Being reads explains it.
 */

/** What each verb takes. A field that is not listed is refused, so a misspelt one is never dropped in silence. */
export const taskVerbs = {
  note: ['title', 'goal', 'checks', 'origin', 'parent', 'blockedBy', 'priority', 'dueDate', 'projectId', 'executor', 'item_id'],
  plan: ['item_id', 'children'],
  dispatch: ['item_id', 'executor', 'instruction'],
  end: ['item_id', 'outcome', 'reason', 'detail', 'run_id', 'decision_id', 'at', 'human_check', 'question', 'options', 'recommendation'],
  verify: ['item_id', 'check', 'result', 'evidence'],
  here: [],
  board: ['view'],
} as const satisfies Record<string, readonly string[]>;
export type TaskVerb = keyof typeof taskVerbs;

/** What a child of `@task plan` takes. */
export const taskChildFields = ['title', 'goal', 'checks'] as const;

/** The four places `@task end` sends a task. `drop` is what the store records as `putback`. */
export const taskEndOutcomes = ['done', 'waiting', 'ask', 'drop'] as const;

/** What a Being reads when `checks` is not an array: acceptance text in one piece gives nothing to judge one by one. */
export const taskChecksNextAction = '把验收文字拆成一条条，按数组传：checks:["…","…"]';
/** The most checks a task has, counting the ones added later. */
export const taskChecksCap = 20;
/** The command that adds checks to a task that exists: `@task note` with its `item_id`. Every refusal for want of a check names it. */
export const taskAddChecks = (itemId: string) => `@task note {"item_id":"${itemId}","checks":["…"]}`;
/** The command that gives a task to the Being itself. On a task nobody owns it is also how the Being takes it. */
export const taskDispatchSelf = (itemId: string) => `@task dispatch {"item_id":"${itemId}","executor":"self"}`;
/** The longest the evidence of the first check a Being judges on what it did itself may be, in bytes: it is what the delivery says was done. */
export const taskSelfEvidenceBytes = 400;

/** The longest the manual may be, in characters. */
export const taskManualCap = 800;

/** The manual: what `@task` and `@task help` answer. Every verb has one line that can be copied and changed. */
export const taskManual = `只用 @task 加 JSON。被拒照 next_action 做，retryable:true 才重试。
醒来先 @task here。一轮结束前用 @task end 交代手上那件。状态照抄 label，不自己措辞。不可逆、对外发出、花钱、动别人的东西、有两种读法，先 ask 问。
入账，答应的事也记（checks 只收数组，没有不能开工；带 item_id 是补 checks）：
@task note {"title":"做报名页","goal":"周五能报名","checks":["手机能填完","收到邮件"]}
拆（不写 item_id 是手上那件）：
@task plan {"children":[{"title":"写表单","checks":["必填项有校验"]}]}
派（self 是自己做）：
@task dispatch {"item_id":"…","executor":"self"}
判（check 填序号；result：pass、return、not_run 没跑成、undeterminable 判不了；pass 要有退出码、sha256 或回执编号）：
@task verify {"item_id":"…","check":1,"result":"pass","evidence":"npm test，exit 0"}
交代：done（检查全过）；waiting 带 run_id、decision_id、at 毫秒或 human_check:true；ask 带 question 和至少两个 options:[{label,consequence}]；drop 是放回，带 reason：
@task end {"item_id":"…","outcome":"drop","reason":"先做急的"}
看板：@task board`;


/**
 * What the person said in a chat message, without what the client put around it for the Being: the scene notice, 我在哪
 * and the scene line in front, and every `[客户端…]` context behind. A task taken down in the turn after it keeps these words.
 */
export const taskSaid = (message: string) => stripScenePortalNotice(stripWorkHere(message))
  .replace(/^【新消息来自 scene「[^」\r\n]{1,256}」】\r?\n\r?\n/, '').split('\n\n[客户端')[0].trim();
