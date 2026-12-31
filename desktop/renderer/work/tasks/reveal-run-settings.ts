import type { WorkBlocker } from '../../../shared/work/domain';
import type { WorkModel } from '../models/work';

export function revealRunSettings(work: WorkModel, rule?: WorkBlocker['rule']) {
  const view = work.viewKey;
  work.setTaskDetailSection('task-workflow', true, rule);
  requestAnimationFrame(() => {
    if (work.viewKey !== view) return;
    const region = document.querySelector<HTMLElement>(
      '#work-item-details [data-task-section="task-workflow"]',
    );
    const history = region?.closest<HTMLDetailsElement>('[data-task-history]');
    if (history) history.open = true;
    const target = region?.querySelector<HTMLElement>(
      rule ? `[data-work-rule="${rule}"] textarea` : 'h3 button',
    );
    (target ?? region)?.scrollIntoView({ block: 'nearest' });
    target?.focus({ preventScroll: true });
  });
}
