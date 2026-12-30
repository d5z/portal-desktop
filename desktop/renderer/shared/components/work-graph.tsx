import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import styles from './work-graph.module.scss';

const columnWidth = 220,
  columnGap = 72,
  horizontalGutter = 20;
// Two columns, plus an outside lane for a same-rank dependency.
const verticalBreakpoint = 2 * columnWidth + columnGap + 3 * horizontalGutter;

export function WorkGraph<K extends string | number>({
  columns,
  edges,
  label,
  relation,
  selected,
  directed,
  edgeEnabled,
  renderNode,
}: {
  columns: K[][];
  edges: [K, K][];
  label: string;
  relation: string;
  selected?: K;
  directed?: boolean;
  edgeEnabled?: (from: K, to: K) => boolean;
  renderNode: (id: K) => ReactNode;
}) {
  const container = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number }>(null);
  const [availableWidth, setAvailableWidth] = useState(0);
  const [hovered, setHovered] = useState<K>();
  const [focused, setFocused] = useState<K>();
  const highlighted = hovered ?? focused ?? selected;
  useLayoutEffect(() => {
    const element = container.current! as HTMLDivElement & {
      startViewTransition?: Document['startViewTransition'];
    };
    let width = element.clientWidth;
    setAvailableWidth(width);
    const observer = new ResizeObserver(([entry]) => {
      const next = Math.floor(entry.contentRect.width);
      if (width === next) return;
      const rotate =
        width > 0 && next > 0 && width < verticalBreakpoint !== next < verticalBreakpoint;
      width = next;
      if (
        rotate &&
        element.startViewTransition &&
        !matchMedia('(prefers-reduced-motion: reduce)').matches
      ) {
        // Crossfade the two complete drawings. Interpolating a port from the side
        // to the bottom of a node would take it through the middle of the card.
        element.startViewTransition(() => flushSync(() => setAvailableWidth(width)));
      } else {
        setAvailableWidth(next);
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const marker = useId().replace(/:/g, '');
  const vertical = availableWidth < verticalBreakpoint;
  const breadth = Math.max(...columns.map((column) => column.length));
  const gutter = vertical ? 12 : horizontalGutter;
  const width = vertical
    ? Math.max(130, Math.min(204, Math.floor((availableWidth - gutter) / breadth) - gutter))
    : columnWidth;
  const height = 104,
    gap = vertical ? 44 : columnGap;
  const crossSize = vertical ? width : height;
  const positions = new Map(
    columns.flatMap((column, rank) =>
      column.map((id, index) => {
        const across = gutter + ((breadth - column.length) / 2 + index) * (crossSize + gutter);
        const along = gutter + rank * ((vertical ? height : width) + gap);
        return [id, vertical ? { x: across, y: along } : { x: along, y: across }] as const;
      }),
    ),
  );
  const length = gutter * 2 + columns.length * ((vertical ? height : width) + gap) - gap;
  const cross = gutter + breadth * (crossSize + gutter);
  const point = selected !== undefined ? positions.get(selected) : undefined;
  const x = point?.x;
  const y = point?.y;
  useLayoutEffect(() => {
    const view = container.current;
    if (!view || x === undefined || y === undefined) return;
    // The node may still be animating from its previous position. Reveal its destination.
    if (x < view.scrollLeft || x + width > view.scrollLeft + view.clientWidth)
      view.scrollLeft = x + (width - view.clientWidth) / 2;
    if (y < view.scrollTop || y + height > view.scrollTop + view.clientHeight)
      view.scrollTop = y + (height - view.clientHeight) / 2;
  }, [x, y, width, height, availableWidth]);
  const hasLoop = edges.some(([from, to]) => {
    const a = positions.get(from)!,
      b = positions.get(to)!;
    return vertical ? a.y === b.y : a.x === b.x;
  });
  const related = new Set(
    edges.filter(([from, to]) => from === highlighted || to === highlighted).flat(),
  );
  return (
    <div
      ref={container}
      className={styles.viewport}
      tabIndex={0}
      aria-label={label}
      data-direction={vertical ? 'vertical' : 'horizontal'}
      onPointerDown={(event) => {
        const view = event.currentTarget;
        if (
          event.pointerType !== 'mouse' ||
          event.button !== 0 ||
          (event.target as Element).closest('button') ||
          (view.scrollWidth <= view.clientWidth && view.scrollHeight <= view.clientHeight)
        )
          return;
        drag.current = {
          x: event.clientX,
          y: event.clientY,
          left: view.scrollLeft,
          top: view.scrollTop,
        };
        view.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (!drag.current) return;
        event.currentTarget.scrollTo(
          drag.current.left + drag.current.x - event.clientX,
          drag.current.top + drag.current.y - event.clientY,
        );
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
    >
      {availableWidth > 0 && (
        <div
          className={styles.graph}
          style={{
            width: (vertical ? cross : length) + (hasLoop ? gutter : 0),
            height: vertical ? length : cross,
          }}
        >
          <svg aria-hidden="true" width="100%" style={{ height: '100%' }}>
            <defs>
              <marker
                id={marker}
                viewBox="0 0 8 8"
                refX="4"
                refY="4"
                markerWidth="7"
                markerHeight="7"
                markerUnits="userSpaceOnUse"
              >
                <circle
                  cx="4"
                  cy="4"
                  r="2.7"
                  fill="var(--bg)"
                  stroke="context-stroke"
                  strokeWidth="1.4"
                />
              </marker>
              {directed && (
                <marker
                  id={marker + '-arrow'}
                  viewBox="0 0 9 10"
                  refX="9"
                  refY="5"
                  markerWidth="9"
                  markerHeight="10"
                  markerUnits="userSpaceOnUse"
                  orient="auto"
                >
                  <path d="M0 1 L8 5 L0 9 Z" fill="context-stroke" />
                </marker>
              )}
            </defs>
            {edges.map(([id, target]) => {
              const a = positions.get(id)!,
                b = positions.get(target)!;
              let path: string;
              if (vertical ? a.y === b.y : a.x === b.x) {
                const side = Math.max(a.x, b.x) + width + gutter;
                path = `M${a.x + width} ${a.y + 32} C${side} ${a.y + 32},${side} ${b.y + height - 32},${b.x + width + 2} ${b.y + height - 32}`;
              } else {
                // Route through the gutter between ranks, leaving both ports at a right angle.
                const start = vertical ? a.y + height : a.x + width;
                const end = vertical ? b.y : b.x;
                const from = vertical ? a.x + width / 2 : a.y + height / 2;
                const to = vertical ? b.x + width / 2 : b.y + height / 2;
                const point = (along: number, across: number) =>
                  vertical ? across + ' ' + along : along + ' ' + across;
                if (end - start > gap) {
                  // Skip intermediate ranks in the outside gutter, clear of their cards.
                  const lane = from < cross / 2 ? gutter / 2 : cross - gutter / 2;
                  const exit = start + gap / 3,
                    entry = end - gap / 3;
                  path = `M${point(start, from)} L${point(exit, from)} L${point(exit, lane)} L${point(entry, lane)} L${point(entry, to)} L${point(end, to)}`;
                } else {
                  const mid = (start + end) / 2;
                  const radius = Math.min(9, Math.abs(to - from) / 2, (end - start) / 2);
                  const bend = Math.sign(to - from) * radius;
                  path = `M${point(start, from)} L${point(mid - radius, from)} Q${point(mid, from)} ${point(mid, from + bend)} L${point(mid, to - bend)} Q${point(mid, to)} ${point(mid + radius, to)} L${point(end, to)}`;
                }
              }
              return (
                <path
                  key={id + '/' + target}
                  data-relation={relation}
                  data-enabled={edgeEnabled?.(id, target)}
                  data-active={highlighted === id || highlighted === target}
                  d={path}
                  fill="none"
                  strokeWidth="1.5"
                  markerStart={'url(#' + marker + ')'}
                  markerEnd={'url(#' + marker + (directed ? '-arrow' : '') + ')'}
                />
              );
            })}
          </svg>
          {columns.flat().map((id) => {
            const point = positions.get(id)!;
            return (
              <div
                key={id}
                className={styles.node}
                data-related={related.has(id) || id === highlighted}
                onPointerEnter={() => setHovered(id)}
                onPointerLeave={() => setHovered(undefined)}
                onFocus={() => setFocused(id)}
                onBlur={() => setFocused(undefined)}
                style={{ transform: `translate(${point.x}px, ${point.y}px)`, width, height }}
              >
                {renderNode(id)}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
