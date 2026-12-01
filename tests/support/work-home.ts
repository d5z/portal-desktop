import type { WorkBoardInitial } from '../../desktop/renderer/app/components/work-board';
import type { WorkBoardModel, WorkBoardViewId } from '../../desktop/renderer/app/models/work-board';
import type { WorkRail } from '../../desktop/renderer/app/models/work-home';
import type { WorkUiState } from '../../desktop/renderer/app/models/work-view';

/**
 * Where the board lists the tasks of one pick, since the menu of four views went (SPEC-UX2) and the home became one
 * list read by progress or by goal (SPEC-UX3). The picks are still the ones `workViewTasks` makes; what changed is
 * where each is read:
 *
 * - `mine`, the tasks that wait for the reader: the group 等你 of the home, by progress;
 * - `doing`, the tasks under way: the group 正在做 of the home, by progress;
 * - `unclaimed`, the tasks nobody took that were never dispatched: the group 待认领 of the home, by progress;
 * - `all`: the page 全部, behind its filters.
 *
 * This puts the board on that page and answers what to render it with: every row with tasks below it is opened, and so
 * is everything that was done lately, so that a task below another is on the page and not only counted on its row.
 */
export function workPlace(board: WorkBoardModel, view: WorkBoardViewId, state: 'open' | WorkUiState = 'open'): WorkBoardInitial {
  board.filter = { state, owner: '', project: '', goal: '' };
  board.show(view === 'all' ? 'all' : 'home');
  return { expanded: [...board.data.goals, ...board.data.items].map(row => row.id), more: true, doneGoals: true };
}

/**
 * One group of the home as it was rendered. By progress: 等你 (`waiting`), 正在做 (`doing`), 刚做完 (`done`). By goal:
 * 没归到目标 (`loose`) and 做完的目标 (`doneGoals`). Empty when the home has no such group.
 */
export const workGroup = (html: string, group: WorkRail | 'loose' | 'doneGoals') =>
  new RegExp(`<section[^>]*data-group="${group}".*?</section>`, 's').exec(html)?.[0] ?? '';

/** The rows of the home in a piece of the page, in the order they are listed: the task of each, its rail, and the row as it was rendered. */
export const workRows = (html: string) => [...html.matchAll(/<li class="[^"]*row[^"]*" data-task="([^"]*)" data-state="([^"]*)" data-rail="([^"]*)"[^>]*>.*?<\/li>/gs)]
  .map(([row, id, state, rail]) => ({ id, state, rail, row, title: /<span class="[^"]*rowTitle[^"]*">([^<]*)</.exec(row)![1] }));

/**
 * The part of the page that lists the tasks of a pick: the rows of its group of the home, or the whole of 全部.
 * A row that is open shows the tasks below it whatever they wait for, so only the rows of the pick are kept.
 */
export const workListed = (html: string, view: WorkBoardViewId) => {
  if (view === 'all') return html;
  const rail = view === 'mine' ? 'waiting' : view === 'unclaimed' ? 'unclaimed' : 'doing';
  return workRows(workGroup(html, rail)).filter(row => row.rail === rail).map(row => row.row).join('');
};
