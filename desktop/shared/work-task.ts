import { stripScenePortalNotice } from './scene-portal-context';
import { stripWorkHere } from './work-here-block';

/**
 * `@task`: everything a Being is told about tasks. The verbs and their manual, and beside them the commands about
 * goals with a manual of their own. `@work` stays for the page and for the client itself, and no text a Being reads explains it.
 */

/** What each verb takes. A field that is not listed is refused, so a misspelt one is never dropped in silence. */
export const taskVerbs = {
  note: ['title', 'goal', 'checks', 'origin', 'parent', 'blockedBy', 'priority', 'dueDate', 'projectId', 'goal_id', 'workdir', 'executor', 'item_id', 'touches', 'touches_reason'],
  plan: ['item_id', 'children'],
  dispatch: ['item_id', 'executor', 'instruction', 'touches', 'touches_reason'],
  end: ['item_id', 'outcome', 'reason', 'handoff', 'detail', 'run_id', 'decision_id', 'at', 'human_check', 'external', 'question', 'options', 'recommendation'],
  verify: ['item_id', 'check', 'result', 'evidence'],
  show: ['item_id'],
  'notify-external': ['ref'],
  here: [],
  board: ['view'],
} as const satisfies Record<string, readonly string[]>;
export type TaskVerb = keyof typeof taskVerbs;

/**
 * The commands about goals that `@task` takes beside its verbs. Each is the `@work` command of the same name:
 * `goals` and `goal <id>` read, the others take a JSON object. `create` and `update` are here because they say which
 * goal a task is under (`goal_id`).
 */
export const taskGoalCommands = ['create-goal', 'update-goal', 'archive', 'unarchive', 'delete', 'create', 'update'] as const;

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
/** The command that marks a goal done. It takes the conclusion with it: what was achieved, or what was found out. */
export const taskCloseGoal = (goalId: string) => `@task update-goal {"goal_id":"${goalId}","status":"done","conclusion":"成了什么，或者查明了什么"}`;
/** The longest the evidence of the first check a Being judges on what it did itself may be, in bytes: it is what the delivery says was done. */
export const taskSelfEvidenceBytes = 400;

/** The longest the manual may be, in characters. */
export const taskManualCap = 800;

/** The manual: what `@task` and `@task help` answer. Every verb has one line that can be copied and changed. */
export const taskManual = `被拒照 next_action 做。目标看 @task help goal。
醒来先 @task here。一轮结束前用 @task end 交代。状态照抄 label。
入账、拆、派可带 touches:[…] 申报碰什么：irreversible 撤不回的、outward 会被外面看到的、spend 要花钱的、others 会动到别人东西的、ambiguous 歧义；不碰写 touches:[] 带 touches_reason；漏报被拒，补报或带理由。被拦等人拍板。
入账（checks 只收数组）：
@task note {"title":"做报名页","checks":["可用"]}
拆：
@task plan {"children":[{"title":"写表单","checks":["校验"]}]}
派需项目；无则 @work add-project {"directory":"<绝对路径>"}。接回任务原来的对话。
派：
@task dispatch {"item_id":"…","executor":"self"}
判：
@task verify {"item_id":"…","check":1,"result":"pass","evidence":"exit 0"}
交代 done/waiting/ask/drop。waiting 可带 external:{"kind":"external","ref":"codex:…"}。drop 带 handoff:"any" 交给别人。
@task end {"item_id":"…","outcome":"drop","reason":"先做急的"}
@task show {"item_id":"…"}
@task notify-external {"ref":"codex:…"}
@task board`;

/**
 * The manual of goals: what `@task help goal` answers. A goal says why and what counts as done, a project says where.
 * Its example goes from making a goal (with a project) to writing its conclusion, every line one to copy.
 */
export const taskGoalManual = `目标管「为什么做、什么算成了」，项目管「在哪儿做」。目标和项目互不依赖：任务可以只有目标、只有项目、都有、都没有。建目标时带上项目目录：projectId 填已有项目的 id。这个目标下新建、没写项目的任务默认用它。
调研类目标的任务可以不要项目，workdir 设 none：自己查，自己判，结论写在目标上。
任务用 goal_id 归到目标下，填 "" 是不归任何目标；子任务跟父任务同一个目标，不用带。
例子，从建目标到写结论。先建目标，projectId 换成已有项目的 id；调研、不在目录里做的，去掉 projectId：
@task create-goal {"title":"弄清要不要自建报表","outcome":"有一个能照着办的结论","acceptanceCriteria":["两条路都比过"],"status":"active","projectId":"proj_…"}
在目标下记两件不要项目的任务，goal_id 抄上一步返回的 id：
@task note {"title":"查现成的报表工具","goal_id":"goal_…","workdir":"none","checks":["列出三家的价格和限制"]}
@task note {"title":"估自建要多久","goal_id":"goal_…","workdir":"none","checks":["有一个按周算的估计"]}
两件各自派给自己做、逐条判（证据里写清成果在哪）、交代做完：
@task dispatch {"item_id":"…","executor":"self"}
@task verify {"item_id":"…","check":1,"result":"pass","evidence":"比较表在 notes/tools.md，sha256 …"}
@task end {"item_id":"…","outcome":"done","reason":"查完了"}
关目标要写结论，成了什么或者查明了什么，不写会被拒：
@task update-goal {"goal_id":"goal_…","status":"done","conclusion":"买现成的：自建要六周，买的两天能接上"}
看目标、它的结论和它下面的任务：
@task goal goal_…
已有的任务换目标或移出目标：
@task update {"item_id":"…","goal_id":""}
目标有 owner，说的是谁来推进：你建的归你。人新建、没指定负责人的目标，你可以在对话里问一句要不要接，不要自己开工。人说让你接，再记到自己名下：
@task update-goal {"goal_id":"goal_…","owner":{"kind":"being"}}
归档、取消归档、删除没有任务的目标：
@task archive {"goal_id":"goal_…"}；@task unarchive {"goal_id":"goal_…"}；@task delete {"goal_id":"goal_…"}
全部目标：
@task goals`;


/**
 * What the person said in a chat message, without what the client put around it for the Being: the scene notice, 我在哪
 * and the scene line in front, and every `[客户端…]` context behind. A task taken down in the turn after it keeps these words.
 */
export const taskSaid = (message: string) => stripScenePortalNotice(stripWorkHere(message))
  .replace(/^【新消息来自 scene「[^」\r\n]{1,256}」】\r?\n\r?\n/, '').split('\n\n[客户端')[0].trim();
