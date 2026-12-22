type Point = { x: number; y: number };

// Measure only the active message and its neighbours, never the entire history.
export function messageOverlayPosition(
  trigger: HTMLElement,
  width: number,
  height: number,
  context?: { point: Point; selection?: DOMRect },
) {
  const row = trigger.closest('.message-bubble-row, .composer-queue-item');
  const bubble = row?.querySelector('.message-bubble-body, .composer-queue-copy');
  if (!row || !bubble) return;
  const view = trigger.ownerDocument.defaultView!;
  const body = bubble.getBoundingClientRect();
  const anchor = context
    ? new DOMRect(context.point.x, context.point.y, 0, 0)
    : trigger.getBoundingClientRect();
  const x = anchor.left + anchor.width / 2;
  const y = anchor.top + anchor.height / 2;
  const message = row.closest('.chat-virtual-row') ?? row.closest('.message') ?? row;
  // A run summary can occupy its own virtual row between two bubbles.
  const previous = message.previousElementSibling;
  const next = message.nextElementSibling;
  const nearby: DOMRect[] = [];
  const summaries: DOMRect[] = [];
  const rows = [
    message,
    previous,
    next,
    previous?.previousElementSibling,
    next?.nextElementSibling,
  ];
  const labels = '.run-activity > summary, .run-summary, .message-time-divider';
  for (const item of rows) {
    if (!item) continue;
    if (item !== message) {
      const neighbour = item.querySelector('.message-bubble-body, .composer-queue-copy');
      if (neighbour) nearby.push(neighbour.getBoundingClientRect());
    }
    for (const label of item.querySelectorAll(labels)) {
      const rect = label.getBoundingClientRect();
      if (rect.height && rect.bottom > 0 && rect.top < view.innerHeight) summaries.push(rect);
    }
  }
  const actions = row
    .querySelector('.message-hover-actions, .composer-queue-row-actions')
    ?.getBoundingClientRect();
  const composer = trigger.ownerDocument.getElementById('input-area')?.getBoundingClientRect();
  const gap = 8;
  const candidates: Point[] = [];
  function around(rect: DOMRect) {
    candidates.push(
      { x: x - width / 2, y: rect.top - height - gap },
      { x: x - width / 2, y: rect.bottom + gap },
      { x: rect.left - width - gap, y: y - height / 2 },
      { x: rect.right + gap, y: y - height / 2 },
    );
  }
  around(anchor);
  if (context?.selection) around(context.selection);
  around(body);
  if (actions) around(actions);
  for (const summary of summaries) around(summary);
  if (composer) candidates.push({ x: x - width / 2, y: composer.top - height - gap });

  nearby.push(...summaries);
  let best: Point | undefined;
  let minimum = Infinity;
  for (const candidate of candidates) {
    const left = Math.max(gap, Math.min(candidate.x, view.innerWidth - width - gap));
    const top = Math.max(gap, Math.min(candidate.y, view.innerHeight - height - gap));
    const overlap = (rect?: DOMRect) =>
      rect
        ? Math.max(0, Math.min(left + width, rect.right) - Math.max(left, rect.left)) *
          Math.max(0, Math.min(top + height, rect.bottom) - Math.max(top, rect.top))
        : 0;
    // Keep the pointer and selection clear even when a bubble fills the viewport.
    const coversPointer = left <= x && x <= left + width && top <= y && y <= top + height;
    const penalty =
      (coversPointer ? 100 : 0) +
      (overlap(context?.selection) ? 50 : 0) +
      (overlap(anchor) ? 20 : 0) +
      (overlap(actions) ? 8 : 0) +
      (overlap(composer) ? 3 : 0) +
      (4 * overlap(body) + nearby.reduce((sum, rect) => sum + overlap(rect), 0)) /
        Math.max(1, width * height);
    if (penalty < minimum) {
      best = { x: left, y: top };
      minimum = penalty;
      if (!penalty) break;
    }
  }
  return best;
}
