import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { WorkModel } from '../models/work';
import styles from './item-details.module.scss';

export function WorkDescription({ work, label, limit, children }: {
  work: WorkModel; label: string; limit: number; children: ReactNode;
}) {
  const id = useId();
  const reading = useRef<HTMLDivElement>(null);
  const disclosure = work.collapsible(label);
  const [expanded, setExpanded] = useState(disclosure.defaultOpen);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const content = reading.current!.firstElementChild!;
    const measure = () => setOverflows(content.getBoundingClientRect().height > limit);
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(content);
    return () => observer.disconnect();
  }, [limit]);
  const toggle = (open: boolean) => {
    setExpanded(open);
    disclosure.onOpenChange(open);
  };
  const collapsed = overflows && !expanded;
  return <>
    <div id={id} ref={reading} className={styles.descriptionReading} data-collapsed={collapsed || undefined}
      style={{ maxBlockSize: collapsed ? limit : undefined }} onFocusCapture={() => { if (collapsed) toggle(true); }}>
      <div>{children}</div>
    </div>
    {overflows && <button type="button" className={styles.textAction} aria-controls={id} aria-expanded={expanded}
      onClick={() => toggle(!expanded)}>{expanded ? '收起' : '展开'}{label}</button>}
  </>;
}
