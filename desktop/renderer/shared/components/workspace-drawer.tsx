import {
  createContext,
  useContext,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
  type RefObject,
} from 'react';
import './workspace-drawer.scss';

export const SidePanelContext = createContext<((dismiss: () => void) => () => void) | null>(null);
const visible = { open: true };
const DrawerContext = createContext<{ open: boolean; onExited?: () => void }>(visible);
const duration = 340;

/** Retain one root drawer and its contents until the actual exit completes. */
export function DrawerPresence({
  open: requestedOpen,
  children,
}: {
  open: boolean;
  children: ReactNode;
}) {
  const inherited = useContext(DrawerContext);
  const open = requestedOpen && inherited.open;
  const [retained, setRetained] = useState(open);
  const onExited = useCallback(() => setRetained(false), []);
  const context = useMemo(() => ({ open, onExited }), [open, onExited]);
  const last = useRef(children);
  useLayoutEffect(() => {
    if (open) {
      last.current = children;
      setRetained(true);
    }
  }, [open, children]);
  return (
    <DrawerContext.Provider value={context}>
      {open ? children : retained ? last.current : null}
    </DrawerContext.Provider>
  );
}

type DrawerRecord = {
  node: HTMLElement;
  open: boolean;
  size: number;
  crossSize: number;
  gap: number;
  vertical: boolean;
  overlay: boolean;
  motion?: Animation;
  finish: () => void;
  edge: 'left' | 'right';
};
function measureDrawer(item: DrawerRecord, keepAxis = false) {
  const { node, edge } = item;
  const css = getComputedStyle(node);
  if (item.open) item.overlay = css.position === 'absolute' || css.position === 'fixed';
  if (!keepAxis)
    item.vertical =
      !item.overlay && getComputedStyle(node.parentElement!).flexDirection.startsWith('column');
  const box = node.getBoundingClientRect();
  const margin = item.vertical
    ? edge === 'left'
      ? 'marginBottom'
      : 'marginTop'
    : edge === 'left'
      ? 'marginRight'
      : 'marginLeft';
  return {
    size: item.vertical ? box.height : box.width,
    crossSize: item.vertical ? box.width : box.height,
    gap: item.open ? parseFloat(css[margin]) : 0,
  };
}

const drawers = new Set<DrawerRecord>();
const pending = new Set<DrawerRecord>();
// Measure all destination widths before starting any animation. Sibling drawers
// then trade the same space on the same clock, instead of jumping independently.
function schedule(record: DrawerRecord) {
  const queued = pending.size > 0;
  pending.add(record);
  if (queued) return;
  queueMicrotask(() => {
    if (!pending.size) return;
    const changed = new Set(pending);
    const parents = new Map<HTMLElement, boolean>();
    for (const item of changed) {
      const parent = item.node.parentElement!;
      parents.set(parent, item.open || !!parents.get(parent));
    }
    for (const item of drawers) {
      if (!item.size && !item.open && !item.motion) continue;
      const parent = item.node.parentElement!;
      if (
        parents.has(parent) ||
        (!parent.closest('[data-workspace-drawer]') &&
          [...parents.keys()].some((root) => root.contains(parent)))
      )
        pending.add(item);
    }
    const moving = [...pending];
    pending.clear();
    const starts = moving.map((item) => {
      const css = getComputedStyle(item.node),
        animated = Boolean(item.motion);
      const size =
        item.motion && item.node.dataset.drawerMotion !== 'overlay'
          ? parseFloat(css.getPropertyValue('--drawer-size'))
          : item.size;
      const gap =
        item.motion && item.node.dataset.drawerMotion !== 'overlay'
          ? parseFloat(css.getPropertyValue('--drawer-gap'))
          : item.gap;
      const transform = item.motion ? css.transform : undefined;
      const fullSize = item.node.hasAttribute('data-drawer-surface')
        ? parseFloat(css.getPropertyValue('--drawer-full-size'))
        : size;
      return { size, fullSize, gap, transform, animated, vertical: item.vertical };
    });
    // Finish every read before changing layout. A reversal must sample all
    // siblings at the same instant, before cancelling any of their animations.
    for (const item of moving) {
      item.motion?.cancel();
      item.motion = undefined;
      delete item.node.dataset.drawerMotion;
      delete item.node.dataset.drawerSurface;
      delete item.node.dataset.drawerTargetWidth;
      item.node.hidden = !item.open;
    }
    // Keep the outgoing split axis if an outer panel crosses its breakpoint.
    // A returning split starts from the last measured size on its new axis.
    const targets = moving.map((item) =>
      measureDrawer(item, !parents.get(item.node.parentElement!)),
    );
    moving.forEach((item, index) => {
      const node = item.node,
        start = starts[index],
        target = targets[index];
      if (start.vertical !== item.vertical) {
        start.size = item.crossSize;
        start.gap = 0;
      }
      node.hidden = false;
      if (
        matchMedia('(prefers-reduced-motion: reduce)').matches ||
        (!start.size && !target.size) ||
        (!start.animated && start.size === target.size && start.gap === target.gap)
      ) {
        item.finish();
        return;
      }
      node.dataset.drawerMotion = item.overlay
        ? 'overlay'
        : item.vertical
          ? 'vertical'
          : 'horizontal';
      node.dataset.animating = 'true';
      // A visible sibling resizes in place. Only entering or exiting drawers
      // need a full-size surface translated through a clipped slot.
      if (!changed.has(item) && item.open && !item.overlay && !item.vertical) {
        node.dataset.drawerTargetWidth = String(target.size);
      }
      if (!item.overlay && (changed.has(item) || !item.open)) {
        node.dataset.drawerSurface = 'true';
        node.style.setProperty(
          '--drawer-full-size',
          `${item.open ? target.size : start.fullSize}px`,
        );
      }
      const frames = item.overlay
        ? [
            {
              transform:
                start.transform ||
                (item.open
                  ? `translateX(${item.edge === 'left' ? '-' : ''}100%)`
                  : 'translateX(0)'),
            },
            {
              transform: item.open
                ? 'translateX(0)'
                : `translateX(${item.edge === 'left' ? '-' : ''}100%)`,
            },
          ]
        : [
            { '--drawer-size': `${start.size}px`, '--drawer-gap': `${start.gap}px` },
            { '--drawer-size': `${target.size}px`, '--drawer-gap': `${target.gap}px` },
          ];
      item.motion = node.animate(frames, {
        duration,
        easing: 'cubic-bezier(.22, .75, .2, 1)',
        fill: 'both',
      });
      item.motion.onfinish = item.finish;
    });
    window.dispatchEvent(new Event('beings:drawer-motion'));
  });
}

/** Shared docked/overlay drawer: presence, coordinated space, reversal and resize. */
export function WorkspaceDrawer({
  open: requestedOpen,
  as: Element = 'aside',
  ref: providedRef,
  animateOnMount = true,
  onReplace,
  edge = 'right',
  children,
  onPointerDownCapture,
  onKeyDownCapture,
  ...props
}: Omit<ComponentPropsWithoutRef<'aside'>, 'hidden' | 'ref'> & {
  open?: boolean;
  as?: 'aside' | 'section' | 'div';
  ref?: RefObject<HTMLElement | null>;
  animateOnMount?: boolean;
  onReplace?: () => void;
  edge?: 'left' | 'right';
}) {
  const { open: parentOpen, onExited } = useContext(DrawerContext);
  const open = (requestedOpen ?? true) && parentOpen;
  const ownRef = useRef<HTMLElement>(null),
    ref = providedRef || ownRef;
  const attach = useCallback(
    (node: HTMLElement | null) => {
      ref.current = node;
    },
    [ref],
  );
  const occupy = useContext(SidePanelContext);
  const replace = useRef(onReplace);
  replace.current = onReplace;
  const exclusive = !!onReplace;
  useLayoutEffect(() => {
    if (!open || !exclusive) return;
    const dismiss = () => replace.current?.();
    window.dispatchEvent(new Event('beings:side-panel-open'));
    window.addEventListener('beings:side-panel-open', dismiss);
    const release = occupy?.(dismiss);
    return () => {
      window.removeEventListener('beings:side-panel-open', dismiss);
      release?.();
    };
  }, [open, exclusive, occupy]);
  const [retained, setRetained] = useState(open);
  const initial = useRef({ open, animateOnMount });
  const record = useRef<DrawerRecord | null>(null);
  useLayoutEffect(() => {
    const node = ref.current!;
    const item: DrawerRecord = {
      node,
      open: initial.current.open,
      size: 0,
      crossSize: 0,
      gap: 0,
      vertical: false,
      overlay: false,
      edge,
      finish: () => {
        if (!item.open) {
          node.hidden = true;
          item.size = item.crossSize = item.gap = 0;
          setRetained(false);
          return;
        }
        item.motion?.cancel();
        item.motion = undefined;
        delete node.dataset.drawerMotion;
        delete node.dataset.drawerSurface;
        delete node.dataset.drawerTargetWidth;
        delete node.dataset.animating;
        node.style.removeProperty('--drawer-full-size');
        measure();
        window.dispatchEvent(new Event('beings:drawer-motion'));
      },
    };
    record.current = item;
    drawers.add(item);
    const measure = () => {
      if (!item.motion) Object.assign(item, measureDrawer(item));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    // Idle drawers are already measured by ResizeObserver. Resize events only
    // need to interrupt a running transition, not remeasure every panel.
    const settle = () => {
      if (item.motion) item.finish();
    };
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    window.addEventListener('resize', settle);
    reduced.addEventListener('change', settle);
    return () => {
      drawers.delete(item);
      pending.delete(item);
      observer.disconnect();
      item.motion?.cancel();
      window.removeEventListener('resize', settle);
      reduced.removeEventListener('change', settle);
    };
  }, [ref, edge]);
  useLayoutEffect(() => {
    const item = record.current!;
    // A stationary pane gets its first size from ResizeObserver without
    // forcing a layout and scheduling a transition during shell startup.
    if (!initial.current.animateOnMount && item.open === open) return;
    item.open = open;
    if (open) setRetained(true);
    if (open || !item.node.hidden) {
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
        item.node.dataset.animating = 'true';
      schedule(item);
    }
  }, [open]);
  useLayoutEffect(() => {
    if (open || retained) return;
    const item = record.current!;
    item.motion?.cancel();
    item.motion = undefined;
    delete item.node.dataset.drawerMotion;
    delete item.node.dataset.drawerSurface;
    delete item.node.dataset.animating;
    item.node.style.removeProperty('--drawer-full-size');
    window.dispatchEvent(new Event('beings:drawer-motion'));
    onExited?.();
  }, [open, retained, onExited]);
  return (
    <Element
      {...props}
      ref={attach}
      hidden={!open && !retained}
      inert={!open || props.inert}
      aria-hidden={!open || props['aria-hidden']}
      data-workspace-drawer=""
      data-drawer-edge={edge}
      data-open={open}
      onPointerDownCapture={(event) => {
        if ((event.target as Element).closest('[role="separator"]')) record.current?.finish();
        onPointerDownCapture?.(event);
      }}
      onKeyDownCapture={(event) => {
        if ((event.target as Element).closest('[role="separator"]')) record.current?.finish();
        onKeyDownCapture?.(event);
      }}
    >
      <DrawerContext.Provider value={visible}>{children}</DrawerContext.Provider>
    </Element>
  );
}
