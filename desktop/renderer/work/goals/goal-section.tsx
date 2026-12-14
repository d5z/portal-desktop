import * as Collapsible from '@radix-ui/react-collapsible';
import type { ReactNode } from 'react';
import { WorkIcon, type WorkIconName } from '../../shared/icons/work-icon';
import type { WorkModel } from '../models/work';
import detail from './goal-details.module.scss';

export function GoalSection({
  work,
  title,
  summary,
  icon,
  defaultOpen,
  children,
}: {
  work: WorkModel;
  title: string;
  summary?: string;
  icon: WorkIconName;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  return (
    <Collapsible.Root asChild {...work.collapsible(title, defaultOpen)}>
      <section aria-label={title} className={detail.section}>
        <h3>
          <Collapsible.Trigger className={detail.trigger} type="button">
            <WorkIcon name={icon} width="16" height="16" />
            <span>{title}</span>
            {summary && <small>{summary}</small>}
            <WorkIcon name="chevron-right" width="14" height="14" />
          </Collapsible.Trigger>
        </h3>
        <Collapsible.Content className={detail.body}>{children}</Collapsible.Content>
      </section>
    </Collapsible.Root>
  );
}
