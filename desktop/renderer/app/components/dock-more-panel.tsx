import { t } from '../../locales/app';
import { useLayoutEffect, type ReactNode, type RefObject } from 'react';
import { useIsPresent } from 'motion/react';
import { DropdownMenuMotion } from '../../shared/components/animate-ui/dropdown-menu-motion';
import { useOutsideDismiss } from '../../shared/hooks/use-menu-dismiss';
import { useKeyboard } from '../../shared/shortcuts';

export function DockMorePanel({
  panel,
  onClose,
  children,
}: {
  panel: RefObject<HTMLDivElement | null>;
  onClose(restoreFocus?: boolean): void;
  children: ReactNode;
}) {
  const present = useIsPresent();
  const anchor = document.getElementById('rail-more-trigger') ?? undefined;
  useOutsideDismiss(present, panel, () => onClose(), anchor);
  useKeyboard((event) => {
    if (
      present &&
      event.key === 'Escape' &&
      !event.isComposing &&
      !document.querySelector('dialog[open]')
    ) {
      event.preventDefault();
      onClose(true);
    }
  });
  useLayoutEffect(() => {
    const surface = panel.current;
    if (!surface || !anchor) return;
    const positionOrigin = () => {
      const { top, height } = anchor.getBoundingClientRect();
      // Use the panel's layout position even while its visual bounds are moving.
      const y = Math.max(0, Math.min(surface.offsetHeight, top + height / 2 - surface.offsetTop));
      surface.style.transformOrigin = `left ${y}px`;
    };
    positionOrigin();
    surface.querySelector<HTMLButtonElement>('button')?.focus();
    window.addEventListener('resize', positionOrigin);
    return () => window.removeEventListener('resize', positionOrigin);
  }, [anchor, panel]);

  return (
    <DropdownMenuMotion
      ref={panel}
      className="rail-more-panel"
      role="dialog"
      aria-label={t('moreFeatures')}
    >
      {children}
    </DropdownMenuMotion>
  );
}
