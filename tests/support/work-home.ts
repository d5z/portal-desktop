import type { WorkBoardInitial } from '../../desktop/renderer/app/components/work-board';
import type { WorkBoardModel, WorkBoardViewId } from '../../desktop/renderer/app/models/work-board';
import type { WorkUiState } from '../../desktop/renderer/app/models/work-view';

/**
 * Where the board lists the tasks of one pick, since the menu of four views went (SPEC-UX2). The picks are still the
 * ones `workViewTasks` makes; what changed is where each is read:
 *
 * - `mine`, the tasks that wait for the reader: the block 等你 of the home;
 * - `doing` and `unclaimed`, the tasks under way and the ones nobody took: the block 在进行 of the home;
 * - `all`: the page 全部, behind its filters.
 *
 * This puts the board on that page and answers what to render it with: every goal of 在进行, and every task with tasks
 * below it, is opened, so that a task under a goal is on the page and not only counted on the row of its goal.
 */
export function workPlace(board: WorkBoardModel, view: WorkBoardViewId, state: 'open' | WorkUiState = 'open'): WorkBoardInitial {
  board.filter = { state, owner: '', project: '', goal: '' };
  board.show(view === 'all' ? 'all' : 'home');
  return { expanded: [...board.data.goals, ...board.data.items].map(row => row.id) };
}

/** One block of the home as it was rendered: 等你 (`waiting`), 在进行 (`flight`) or 最近做完 (`done`). Empty when the home has no such block. */
export const workBlock = (html: string, block: 'waiting' | 'flight' | 'done') =>
  new RegExp(`<section[^>]*data-block="${block}".*?</section>`, 's').exec(html)?.[0] ?? '';

/** The part of the page that lists the tasks of a pick: its block of the home, or the whole of 全部. */
export const workListed = (html: string, view: WorkBoardViewId) => view === 'all' ? html : workBlock(html, view === 'mine' ? 'waiting' : 'flight');
