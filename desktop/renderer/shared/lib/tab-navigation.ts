import type { KeyboardEvent } from 'react';

/** Roving tabs share one keyboard contract across settings and Town. */
export function navigateTabs(event: KeyboardEvent<HTMLElement>) {
  const group = event.currentTarget;
  const role = group.getAttribute('role') === 'radiogroup' ? 'radio' : 'tab';
  if (!(event.target instanceof HTMLButtonElement) || event.target.getAttribute('role') !== role)
    return;
  const tabs = [
    ...group.querySelectorAll<HTMLButtonElement>(`button[role="${role}"]:not(:disabled)`),
  ].filter((button) => button.closest('[role="tablist"], [role="radiogroup"]') === group);
  const current = tabs.indexOf(event.target);
  if (current < 0 || !tabs.length) return;
  const vertical = group.getAttribute('aria-orientation') === 'vertical';
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? tabs.length - 1
        : event.key === (vertical ? 'ArrowDown' : 'ArrowRight')
          ? (current + 1) % tabs.length
          : event.key === (vertical ? 'ArrowUp' : 'ArrowLeft')
            ? (current + tabs.length - 1) % tabs.length
            : -1;
  if (next < 0) return;
  event.preventDefault();
  tabs[next].click();
  tabs[next].focus();
}
