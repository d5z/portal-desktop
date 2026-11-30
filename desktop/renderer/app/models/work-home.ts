import {
  workAllPassed, workChecks, workEventWords, workViewTasks,
  type WorkBoardData, type WorkLens, type WorkTaskView,
} from './work-board';
import type { WorkGoal } from './work-view';

/**
 * Every word the home says of its own, in one place (SPEC-UX3 5). What a row says about its task is not here: that is
 * the task contract's sentence, and the row shows it as given.
 */
export const workHomeWords = {
  lens: { progress: '按进度', goals: '按目标' } satisfies Record<WorkLens, string>,
  lensLabel: '看法',
  waiting: '等你',
  doing: '正在做',
  done: '刚做完',
  loose: '没归到目标',
  doneGoals: '做完的目标',
  nothingWaiting: '现在没有等你的事',
  noTask: '还没有任务',
  allOver: '下面的事都结束了，写个结论就能标记完成',
  add: '在这件事下加一项',
  confirm: '确认完成',
  all: '全部任务',
  sample: '现在是样例任务',
  openDetail: '打开详情',
  noReport: '还没有执行回报',
  /** What is on the reader, and what is under way, in one sentence. A part that counts nothing is left out. */
  status: (waiting: number, doing: number) => [waiting && `${waiting} 件在等你`, doing && `${doing} 件在做`].filter(Boolean).join(' · ') || '现在没有在等你或在做的事',
  count: (rows: number) => `${rows} 件`,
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

/** The colour of the rail of a row: the reader has to move, somebody else does, nobody any more. */
export type WorkRail = 'waiting' | 'doing' | 'done';
/**
 * One row of the home: a task. `ready` says that the row waits for the reader and that every check of its newest result
 * passed, so that the one thing left is the reader's word. `below` are the tasks under it that were not cancelled,
 * however deep, in the order they are kept: they open in place under the row.
 */
export interface WorkHomeRow { task: WorkTaskView; rail: WorkRail; ready: boolean; below: WorkHomeRow[] }
/** The rows of one group in the order they are listed: what waits for the reader, what is under way, what was done lately. */
export interface WorkHomeRows { waiting: WorkHomeRow[]; doing: WorkHomeRow[]; done: WorkHomeRow[] }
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
}

/**
 * What the home shows. 等你 is every task that waits for the reader, wherever it is kept: under a goal, below another
 * task. 正在做 is what is not over and not in 等你, newest action first; a task below one that is in the same list is not
 * a row of its own, it is under the row of that one. A cancelled task is no row and has none under it, so a task below
 * one is a row of its own. 刚做完 is the ten tasks that were done last.
 *
 * By goal, a goal that is not marked done is a group whatever is under it: with no task yet it is where the first one
 * is added. One that is marked done stays a group while a task under it is not over. The groups that have something
 * waiting for the reader come first, the one with the most of it at the top, and the rest by their last action.
 */
export function workHome(tasks: readonly WorkTaskView[], data: Pick<WorkBoardData, 'goals' | 'verdicts'>): WorkHome {
  const kept = tasks.filter(task => task.state !== 'cancelled');
  const byId = new Map(kept.map(task => [task.item.id, task]));
  const children = new Map<string, WorkTaskView[]>();
  for (const task of kept) children.set(task.item.parentId, [...(children.get(task.item.parentId) || []), task]);
  const under = (id: string): WorkTaskView[] => (children.get(id) || []).flatMap(task => [task, ...under(task.item.id)]);
  const row = (task: WorkTaskView, below: WorkTaskView[]): WorkHomeRow => {
    const rail = task.state === 'done' ? 'done' : task.nextActor === 'you' ? 'waiting' : 'doing';
    return { task, rail, below: below.map(child => row(child, [])),
      ready: rail === 'waiting' && !!task.version && workAllPassed(workChecks(data, task.item, task.version)) };
  };
  const top = (task: WorkTaskView) => row(task, under(task.item.id));
  const open = kept.filter(task => task.state !== 'done');
  const waiting = workViewTasks(open, 'mine', { state: 'open', owner: '', project: '', goal: '' });
  const moving = open.filter(task => task.nextActor !== 'you');
  const recent = kept.filter(task => task.state === 'done').sort((a, b) => b.item.closed!.at - a.item.closed!.at).slice(0, 10);
  const last = (row: WorkHomeRow) => Math.max(row.task.lastActionAt, ...row.below.map(child => child.task.lastActionAt));
  const rows = (pick: (task: WorkTaskView) => boolean): WorkHomeRows => {
    const doing = new Set(moving.filter(pick));
    const above = (task: WorkTaskView): boolean => { const up = byId.get(task.item.parentId); return !!up && (doing.has(up) || above(up)); };
    return {
      waiting: waiting.filter(pick).map(top),
      doing: [...doing].filter(task => !above(task)).map(top).sort((a, b) => last(b) - last(a)),
      done: recent.filter(pick).map(top),
    };
  };
  const counted = data.goals.map(goal => {
    const all = tasks.filter(task => task.goal?.id === goal.id);
    return { goal, all, left: open.some(task => task.goal?.id === goal.id) };
  });
  return {
    ...rows(() => true),
    goals: counted.filter(({ goal, left }) => left || goal.status === 'active').map(({ goal, all }): WorkGoalGroup => ({
      goal, ...rows(task => task.goal?.id === goal.id), under: all.length,
      finished: all.filter(task => task.state === 'done').length, total: all.filter(task => task.state !== 'cancelled').length,
      lastActionAt: all.length ? Math.max(...all.map(task => task.lastActionAt)) : goal.updatedAt,
    })).sort((a, b) => b.waiting.length - a.waiting.length || b.lastActionAt - a.lastActionAt),
    loose: rows(task => !task.goal),
    doneGoals: counted.filter(({ goal, left }) => goal.status === 'done' && !left).sort((a, b) => b.goal.updatedAt - a.goal.updatedAt)
      .map(({ goal }) => ({ goal, done: recent.filter(task => task.goal?.id === goal.id).map(top) })),
  };
}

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
