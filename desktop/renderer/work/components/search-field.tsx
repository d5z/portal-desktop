import { useRef, type ComponentProps, type ReactElement } from 'react';
import { IconButton } from '../../shared/components/icon-button';
import { WorkIcon } from '../../shared/icons/work-icon';
import styles from '../work.module.scss';

export function WorkSearchField({
  className, children, clear, clearLabel, ...props
}: Omit<ComponentProps<'div'>, 'children' | 'ref'> & {
  children: ReactElement<ComponentProps<'input'>>;
  clear?: () => void;
  clearLabel: string;
}) {
  const field = useRef<HTMLDivElement>(null);
  return <div {...props} ref={field} className={className ? styles.searchField + ' ' + className : styles.searchField}>
    <WorkIcon name="search" width="14" height="14" />
    {children}
    <IconButton className={styles.searchClear} label={clearLabel} disabled={!clear} onClick={() => {
      field.current?.querySelector('input')?.focus({ preventScroll: true });
      clear?.();
    }}><WorkIcon name="close" width="12" height="12" /></IconButton>
  </div>;
}
