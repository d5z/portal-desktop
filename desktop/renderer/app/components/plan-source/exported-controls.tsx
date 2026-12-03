import { type ComponentProps, type ReactNode } from 'react';
import { Icon } from '../../../shared/icons/icon';

// Structure from the supplied Pencil HTML exports. Styles inherit the Desktop design tokens.
// Kanban Board → Problems → Password reset emails failing
export function SourceIssueRow({ children, ...props }: ComponentProps<'button'>) {
  return <button {...props} type="button" data-plan-source="issue-row" data-pencil-name="button">
    <span data-pencil-name="task-title">{children}</span>
  </button>;
}

// Arc Kanban → card → Backend
export function SourceTaskTag({ children, leading, title }: { children: ReactNode; leading?: ReactNode; title?: string }) {
  return <span title={title} data-plan-source="task-tag" data-pencil-name="span">
    <span data-pencil-name="span">
      {leading}
      <span data-pencil-name="property-value">{children}</span>
    </span>
  </span>;
}

// Arc Inbox triage → Tags → Add tag
export function SourceAddTag({ className, ...props }: ComponentProps<'button'>) {
  return <button {...props} type="button" data-plan-source="add-tag" data-pencil-name="button"
    className={className}>
    <Icon name="lucide-plus" width="16" height="16" strokeWidth="1.6" />
    <span data-pencil-name="Add tag">添加属性</span>
    <Icon name="lucide-chevron-down" width="15" height="15" strokeWidth="1.6" />
  </button>;
}

// Kanban Board → Filter
export function SourceFilter({ className, children, ...props }: ComponentProps<'button'>) {
  return <button {...props} type="button" data-plan-source="filter" data-pencil-name="button"
    className={className}>
    <Icon name="lucide-list-filter" width="15" height="15" strokeWidth="1.6" />
    <span data-pencil-name="Filter">筛选</span>
    {children}
  </button>;
}

// Kanban Board → New task
export function SourceNewTask({ className, ...props }: ComponentProps<'button'>) {
  return <button {...props} type="button" data-plan-source="new-task" data-pencil-name="button"
    title={navigator.platform.startsWith('Mac') ? '新建任务 · ⌘⇧N' : '新建任务 · Ctrl+Shift+N'} aria-keyshortcuts="Meta+Shift+N Control+Shift+N"
    className={className}>
    <Icon name="lucide-plus" width="14" height="14" strokeWidth="1.6" />
    <span data-pencil-name="New task">新建任务</span>
  </button>;
}
