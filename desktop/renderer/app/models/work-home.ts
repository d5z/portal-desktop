import {
  workAllPassed, workChecks, workEventWords, workViewTasks,
  type WorkBoardData, type WorkLens, type WorkTaskView,
} from './work-board';
import { workNamed, type WorkGoal } from './work-view';

/**
 * Every word the home says of its own, in one place (SPEC-UX3 5). What a row says about its task is not here: that is
 * the task contract's sentence, and the row shows it as given.
 */
const nothingWaiting = '现在没有等你的事';
export const workHomeWords = {
  lens: { progress: '按进度', goals: '按目标' } satisfies Record<WorkLens, string>,
  lensLabel: '看法',
  waiting: '等你',
  doing: '正在做',
  unclaimed: '待认领',
  done: '刚做完',
  loose: '没归到目标',
  doneGoals: '做完的目标',
  otherGoals: (count: number) => `另有 ${count} 个做完或归档的目标`,
  nothingWaiting,
  noTask: '还没有任务',
  allOver: '下面的事都结束了，写个结论就能标记完成',
  add: '在这件事下加一项',
  confirm: '确认完成',
  all: '全部任务',
  openDetail: '打开详情',
  noReport: '还没有执行回报',
  /** What opens the one place a task or a goal is made in, and the two things it makes (SPEC-UX4 1, 1b). */
  create: '+ 新建',
  kinds: { task: '一件事', goal: '一个目标' },
  kindLabel: '新建什么',
  /** The goal half of that row (SPEC-UX4 1b). Every word of it is here, so the row itself writes none. */
  goalDraft: {
    label: '新建一个目标',
    title: '标题',
    outcome: '要做到什么',
    criteria: '验收条件（可选）',
    criterion: (index: number) => `验收条件 ${index}`,
    /** 0 条时「加一条」，已经有一条以后才是「再加一条」（SPEC-UX7 3）. */
    another: (count: number) => count > 0 ? '再加一条' : '加一条',
    who: '谁来推进',
    mine: '我',
    being: 'Being',
    later: '先放着',
    reader: '你',
    cancel: '不建了',
    save: '保存',
  },
  /** The home before anything was made: what it is for, in a paragraph, over the one button. */
  welcome: '这里放你和 Being 手上的事。可以在对话里交代给 Being，也可以自己新建一件事或一个目标。不管谁做，Being 都看得到进度。',
  /** The sentence in the box before anything was sent, to copy from. */
  example: '把发票邮件换成中文模板，Codex 来做，标题正文都是中文就算完',
  takenApart: '这句话会被拆成三样：谁来做、怎么算做完、在哪个目录里做。缺的可以之后补。',
  /** The things that are worth knowing and stop nothing, behind one small word after the sentence: that the tasks are sample ones, that 动态 could not be read. */
  notes: (count: number) => `${count} 条提醒`,
  gotIt: '知道了',
  /** By progress, the goals that are being worked on and have no task yet: they are in no group of tasks, so the list names them (SPEC-UX4 12b 3). */
  bare: '还没有任务的目标：',
  sep: '、',
  /** Who the task is with, on the second line of a row, when it is not the reader (SPEC-UX4 6). A Chinese name sits against 交给; a Latin name keeps the space (SPEC-UX6 2). */
  with: (owner: string) => workNamed('交给', owner),
  list: '任务列表',
  /**
   * What is on the reader, and what is under way, in one sentence. A part that counts nothing is left out.
   * With both at nothing the title is `nothingWaiting`, so the list under it does not say the same thing again (SPEC-UX7 4).
   */
  status: (waiting: number, doing: number, unclaimed = 0) => [waiting && `${waiting} 件在等你`, doing && `${doing} 件在做`, unclaimed && `${unclaimed} 件待认领`].filter(Boolean).join(' · ') || nothingWaiting,
  /** How many tasks a group has. It counts tasks, never rows: a task that is listed under the one it is below is counted too (SPEC-UX4 12b 1). */
  count: (tasks: number) => `${tasks} 件`,
  more: (rows: number) => `还有 ${rows} 件`,
  below: (tasks: number) => `含 ${tasks} 件子任务`,
  /** Beside the name of a goal: how many of its tasks wait for the reader, and how far along it is. */
  goal: (waiting: number, done: number, total: number) => [waiting && `${waiting} 件等你`, total && `做完 ${done}/${total}`].filter(Boolean).join(' · '),
  checks: (passed: number, total: number) => total ? `检查 ${passed}/${total} 通过` : '没有检查项',
  // What the controls that are a mark and no word are called, for whoever does not see the mark.
  unfold: (title: string) => `「${title}」的子任务`,
  fold: (title: string) => `「${title}」这一组`,
  peek: (title: string) => `「${title}」的预览`,
};

/**
 * What the task page says about a delivery the reader is looking at (SPEC-UX8). Long sentences live here, not in the
 * components. A Being is named Being in the two sentences the spec writes that way; a person is 你.
 */
export const workDetailWords = {
  accept: '验收',
  noConclusion: '没写结论',
  versionLine: (version: number, by = '', time = '') => [`第 ${version} 版`, by, time].filter(Boolean).join(' · '),
  oldVersion: (version: number, latest: number) => `这是第 ${version} 版，只能对最新的第 ${latest} 版下结论`,
  backTo: (latest: number) => `回到第 ${latest} 版`,
  wrong: '不对',
  undo: '撤回',
  /** Written so a return can be taken back. The row does not show it: the line is 没看 again, and 没看 has no evidence. */
  undoNote: '撤回了这条退回',
  whereWrong: '哪里不对？Being 会照这句改',
  returnThis: '退回这一条',
  neverMind: '算了',
  allFine: '都没问题，完成',
  seen: (version: number) => `看过第 ${version} 版，没问题`,
  handBack: (count: number) => `退回去改（${count} 条）`,
  handedBack: (count: number) => `已退回 ${count} 条，Being 会收到`,
  cautionPart: (index: number, kind: '没跑成' | '判不了') => `第 ${index} 条执行的人说${kind}`,
  caution: (parts: readonly string[]) => `${parts.join('，')}。点完成就算你看过、认它通过。`,
  files: (count: number) => `改了哪些文件（${count}）`,
  earlier: (count: number) => `之前（${count}）`,
  full: '全文',
  shorter: '收起',
  doneBy: '怎么算做完',
  seeAbove: (count: number) => `${count} 条，见上面的验收`,
  addCriterion: '加一条标准',
  criteriaFrozen: '只能加，不能改：改了，之前的检查就对不上了。',
  more: (parts: readonly string[]) => `更多要求（${parts.join(' · ')}）`,
  nonGoals: (count: number) => `非目标 ${count} 条`,
  specification: '补充说明',
  workdir: '工作目录',
  process: (events: number, rounds: number, unread: number) =>
    ['过程', `${events} 条动态`, `${rounds} 轮执行`, unread ? `${unread} 条你还没读` : ''].filter(Boolean).join(' · '),
  confirmedAt: (time: string) => `你在 ${time} 确认完成`,
  split: (below: { total: number; open: number; done: number; cancelled: number }) => below.open
    ? `拆成 ${below.total} 件，还有 ${below.open} 件没完。`
    : below.cancelled ? `拆成 ${below.total} 件，做完 ${below.done} 件，取消 ${below.cancelled} 件。` : `拆成 ${below.total} 件，全部做完。`,
  waiting: (kind: string, on?: string, detail?: string) => [kind, [on, detail].filter(Boolean).join('，')].filter(Boolean).join('：'),
};
/**
 * Whether the reason already says who has the task (SPEC-UX6 1). It looks for the display name, not for one sentence:
 * 「阿青负责，还没有开始」 names 阿青, and so does a reason that only happens to mention them.
 */
export const workReasonNamesOwner = (reason: string, name: string) => name.length > 0 && reason.includes(name);

/** The colour of the rail of a row: the reader has to move, somebody else does, nobody has claimed it, nobody any more. */
export type WorkRail = 'waiting' | 'doing' | 'unclaimed' | 'done';
/**
 * One row of the home: a task. `ready` says that the row waits for the reader and that every check of its newest result
 * passed, so that the one thing left is the reader's word. `below` are the tasks under it that were not cancelled,
 * however deep, in the order they are kept: they open in place under the row.
 */
export interface WorkHomeRow { task: WorkTaskView; rail: WorkRail; ready: boolean; below: WorkHomeRow[] }
/**
 * The rows of one group in the order they are listed: what waits for the reader, what is under way, what was done lately.
 * `moving` is how many tasks are under way. It is not the number of rows in `doing`: a task below one that is under way
 * too has no row of its own there, and is a task all the same (SPEC-UX4 12b 1). Every task in `waiting` and in `done`
 * is a row, so those two are counted by their rows.
 */
export interface WorkHomeRows { waiting: WorkHomeRow[]; doing: WorkHomeRow[]; unclaimed: WorkHomeRow[]; done: WorkHomeRow[]; moving: number; parked: number }
/** How many tasks the rows of a group stand for. */
export const workHomeCount = (rows: WorkHomeRows) => rows.waiting.length + rows.moving + rows.parked + rows.done.length;

/**
 * Not dispatched, nobody claimed it, and nothing was delivered. The state word is 待认领. It is not 在做.
 * A task somebody owns, a run that is out, a delivery, or a returned check stays where it was.
 */
export function workParked(task: WorkTaskView) {
  const owner = task.item.owner;
  return task.state === 'queued' && !task.active && !task.version && (!owner || owner.kind === 'unclaimed');
}
/**
 * The group of a goal that is being worked on. `finished` of `total` counts every task under the goal but the
 * cancelled ones, also the ones that were done too long ago to be a row, and `under` counts the cancelled ones too.
 * `lastActionAt` is the last action on any task under it, or, with no task under it, when the goal was written last.
 */
export interface WorkGoalGroup extends WorkHomeRows { goal: WorkGoal; finished: number; total: number; under: number; lastActionAt: number }
/**
 * The home, read both ways. The rows are the same tasks either way: every task that is not over, and the ten that were
 * done last. `waiting`, `doing` and `done` are all of them by who has to move. `goals`, `loose` and `doneGoals` are the
 * same ones by what they are for: under a goal that is being worked on, under no goal, under a goal that is done.
 */
export interface WorkHome extends WorkHomeRows {
  goals: WorkGoalGroup[];
  loose: WorkHomeRows;
  /** The goals that were marked done and have no task left, newest first. `done` are the rows of the home that are under each. */
  doneGoals: { goal: WorkGoal; done: WorkHomeRow[] }[];
  /**
   * The goals that are being worked on and have no task that was not cancelled, newest first. By goal each is a group
   * with nothing in it. By progress no row would say they are there, so the list names them after 正在做 (SPEC-UX4 12b 3).
   */
  bare: WorkGoal[];
  /** Goals not shown as groups on 按目标: done or archived. */
  otherGoals: number;
}

/**
 * What the home shows. 等你 is every task that waits for the reader, wherever it is kept: under a goal, below another
 * task. 待认领 is a task nobody took that was never dispatched and has no delivery. 正在做 is what is not over and in neither
 * of those, newest action first; a task below one that is in the same list is not
 * a row of its own, it is under the row of that one. A cancelled task is no row and has none under it, so a task below
 * one is a row of its own. 刚做完 is the ten tasks that were done last.
 *
 * By goal, a goal that is not marked done is a group whatever is under it: with no task yet it is where the first one
 * is added. One that is marked done stays a group while a task under it is not over. The groups that have something
 * waiting for the reader come first, the one with the most of it at the top, and the rest by their last action.
 */
export function workHome(tasks: readonly WorkTaskView[], data: Pick<WorkBoardData, 'goals' | 'verdicts' | 'archivedGoals'>): WorkHome {
  const kept = tasks.filter(task => task.state !== 'cancelled');
  const byId = new Map(kept.map(task => [task.item.id, task]));
  const children = new Map<string, WorkTaskView[]>();
  for (const task of kept) children.set(task.item.parentId, [...(children.get(task.item.parentId) || []), task]);
  const under = (id: string): WorkTaskView[] => (children.get(id) || []).flatMap(task => [task, ...under(task.item.id)]);
  const parkedTask = (task: WorkTaskView) => workParked(task);
  const row = (task: WorkTaskView, below: WorkTaskView[]): WorkHomeRow => {
    const rail = task.state === 'done' ? 'done' : parkedTask(task) ? 'unclaimed' : task.nextActor === 'you' ? 'waiting' : 'doing';
    return { task, rail, below: below.map(child => row(child, [])),
      ready: rail === 'waiting' && !!task.version && workAllPassed(workChecks(data, task.item, task.version)) };
  };
  const top = (task: WorkTaskView) => row(task, under(task.item.id));
  const open = kept.filter(task => task.state !== 'done');
  const waiting = workViewTasks(open, 'mine', { state: 'open', owner: '', project: '', goal: '' });
  const moving = open.filter(task => task.nextActor !== 'you' && !parkedTask(task));
  const claimable = open.filter(parkedTask);
  const recent = kept.filter(task => task.state === 'done').sort((a, b) => b.item.closed!.at - a.item.closed!.at).slice(0, 10);
  const last = (row: WorkHomeRow) => Math.max(row.task.lastActionAt, ...row.below.map(child => child.task.lastActionAt));
  const rows = (pick: (task: WorkTaskView) => boolean): WorkHomeRows => {
    const doing = new Set(moving.filter(pick));
    const claim = new Set(claimable.filter(pick));
    const above = (task: WorkTaskView, set: Set<WorkTaskView>): boolean => { const up = byId.get(task.item.parentId); return !!up && (set.has(up) || above(up, set)); };
    return {
      waiting: waiting.filter(pick).map(top),
      doing: [...doing].filter(task => !above(task, doing)).map(top).sort((a, b) => last(b) - last(a)),
      unclaimed: [...claim].filter(task => !above(task, doing) && !above(task, claim)).map(top).sort((a, b) => last(b) - last(a)),
      done: recent.filter(pick).map(top),
      moving: doing.size,
      parked: claim.size,
    };
  };
  const goals = [...data.goals, ...(data.archivedGoals || [])];
  const counted = goals.map(goal => {
    const all = tasks.filter(task => task.goal?.id === goal.id);
    return { goal, all, left: open.some(task => task.goal?.id === goal.id) };
  });
  return {
    ...rows(() => true),
    goals: counted.filter(({ goal }) => goal.status === 'active' && !goal.archivedAt).map(({ goal, all }): WorkGoalGroup => ({
      goal, ...rows(task => task.goal?.id === goal.id), under: all.length,
      finished: all.filter(task => task.state === 'done').length, total: all.filter(task => task.state !== 'cancelled').length,
      lastActionAt: all.length ? Math.max(...all.map(task => task.lastActionAt)) : goal.updatedAt,
    })).sort((a, b) => b.waiting.length - a.waiting.length || b.lastActionAt - a.lastActionAt),
    loose: rows(task => !task.goal),
    doneGoals: counted.filter(({ goal, left }) => goal.status === 'done' && !left).sort((a, b) => b.goal.updatedAt - a.goal.updatedAt)
      .map(({ goal }) => ({ goal, done: recent.filter(task => task.goal?.id === goal.id).map(top) })),
    bare: counted.filter(({ goal, all }) => goal.status === 'active' && !goal.archivedAt && all.every(task => task.state === 'cancelled')).map(({ goal }) => goal).sort((a, b) => b.updatedAt - a.updatedAt),
    otherGoals: counted.filter(({ goal }) => goal.status === 'done' || !!goal.archivedAt).length,
  };
}

/**
 * Where the keyboard goes from a row of the home (SPEC-UX4 12). `keys` are the rows in the order they are on the page,
 * `at` the one it is on. ↓ and j go one down, ↑ and k one up, Home and End to the ends; at an end it stays. Any other
 * key, and a list with no row, answer nothing. With no row to start from, down is the first and up the last.
 */
export function workRove(keys: readonly string[], at: string, key: string): string | undefined {
  const step = key === 'ArrowDown' || key === 'j' ? 1 : key === 'ArrowUp' || key === 'k' ? -1 : undefined;
  if (!keys.length || (step === undefined && key !== 'Home' && key !== 'End')) return undefined;
  if (key === 'Home') return keys[0];
  if (key === 'End') return keys.at(-1);
  const index = keys.indexOf(at);
  return index < 0 ? keys.at(step! > 0 ? 0 : -1) : keys[Math.min(keys.length - 1, Math.max(0, index + step!))];
}
/** The row a Tab stops at: the one the keyboard was on last when it is still listed, or else the first. */
export const workRoveStop = (keys: readonly string[], at: string) => keys.includes(at) ? at : keys[0];

/** What the preview of a row says: the first three lines of what the newest execution reported back, and how many checks passed. */
export interface WorkPeek { lines: string[]; passed: number; total: number }
/**
 * The newest report is the last update in which an execution said it ended or handed a result in. A result that was
 * registered with a summary is said by that summary; any other by the update as 动态 words it.
 */
export function workPeek(data: Pick<WorkBoardData, 'events' | 'decisions' | 'items' | 'people' | 'verdicts'>, task: Pick<WorkTaskView, 'item' | 'version'>): WorkPeek {
  const { item } = task;
  const event = data.events.filter(row => row.workId === item.id && (row.type === 'run_finished' || row.type === 'delivery_ready')).at(-1);
  const summary = event?.deliveryVersion && item.deliveries?.find(delivery => delivery.version === event.deliveryVersion)?.summary.trim();
  const words = event && workEventWords(event, data);
  const said = summary || (words ? `${words.who}：${words.title}\n${words.detail || ''}` : '');
  const checks = workChecks(data, item, task.version);
  return {
    lines: said.split('\n').map(line => line.trim()).filter(Boolean).slice(0, 3),
    passed: checks.filter(check => check.verdict?.result === 'pass').length, total: checks.length,
  };
}
