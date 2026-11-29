import { stripScenePortalNotice } from './scene-portal-context';
import { stripWorkHere } from './work-here-block';

/**
 * `@task`: everything a Being is told about tasks. Seven verbs, and this one manual. `@work` stays for the page and for
 * the client itself, and no text a Being reads explains it.
 */

/** What each verb takes. A field that is not listed is refused, so a misspelt one is never dropped in silence. */
export const taskVerbs = {
  note: ['title', 'goal', 'checks', 'origin', 'parent', 'blockedBy', 'priority', 'dueDate', 'projectId', 'executor', 'item_id', 'touches', 'touches_reason'],
  plan: ['item_id', 'children'],
  dispatch: ['item_id', 'executor', 'instruction', 'touches', 'touches_reason'],
  end: ['item_id', 'outcome', 'reason', 'handoff', 'detail', 'run_id', 'decision_id', 'at', 'human_check', 'question', 'options', 'recommendation'],
  verify: ['item_id', 'check', 'result', 'evidence'],
  here: [],
  board: ['view'],
} as const satisfies Record<string, readonly string[]>;
export type TaskVerb = keyof typeof taskVerbs;

/** What a child of `@task plan` takes. */
export const taskChildFields = ['title', 'goal', 'checks', 'touches', 'touches_reason'] as const;

/**
 * The four places `@task end` sends a task. `drop` is what the store records as `putback`: the Being stops for now and
 * keeps the task. `drop` with `handoff:"any"` gives the task up for someone else to take, and it goes to 待认领.
 */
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
export const taskManual = `只用 @task 加 JSON。被拒照 next_action 做。
醒来先 @task here。一轮结束前用 @task end 交代。状态照抄 label。
入账、拆、派可带 touches:[…] 申报碰什么：irreversible 撤不回的、outward 会被外面看到的、spend 要花钱的、others 会动到别人东西的、ambiguous 歧义；不碰写 touches:[] 带 touches_reason；漏报被拒，补报或带理由。被拦等人拍板。
入账，答应的事也记（checks 只收数组，没有不能开工）：
@task note {"title":"做报名页","checks":["能填完"]}
拆（默认手上那件）：
@task plan {"children":[{"title":"写表单","checks":["有校验"]}]}
派（self 自己做）：
@task dispatch {"item_id":"…","executor":"self"}
判（pass、return、not_run、undeterminable；pass 要退出码、sha256 或回执编号）：
@task verify {"item_id":"…","check":1,"result":"pass","evidence":"npm test，exit 0"}
交代：done；waiting 带 run_id、decision_id、at 或 human_check:true；ask 带 question 和至少两个 options:[{label,consequence}]；drop 放回还归你，handoff:"any" 给别人接：
@task end {"item_id":"…","outcome":"drop","reason":"先做急的"}
@task board`;


/**
 * What the person said in a chat message, without what the client put around it for the Being: the scene notice, 我在哪
 * and the scene line in front, and every `[客户端…]` context behind. A task taken down in the turn after it keeps these words.
 */
export const taskSaid = (message: string) => stripScenePortalNotice(stripWorkHere(message))
  .replace(/^【新消息来自 scene「[^」\r\n]{1,256}」】\r?\n\r?\n/, '').split('\n\n[客户端')[0].trim();
