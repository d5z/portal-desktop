import { localized, localeTag } from '../../../shared/i18n';
/** A quiet time label after an idle gap or at a local calendar-day boundary. */
export function startsTimeGroup(current?: number, previous?: number) {
  if (current === undefined) return false;
  const date = new Date(current);
  if (!Number.isFinite(date.getTime())) return false;
  if (current === previous) return false;
  if (previous === undefined || Math.abs(current - previous) >= 5 * 60 * 1000) return true;
  // Two nearby timestamps only need their local calendar days, not formatted strings.
  return date.getDate() !== new Date(previous).getDate();
}
const timelineTimeFormat = localized(
  () =>
    new Intl.DateTimeFormat(localeTag, {
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }),
);
const fullTimeFormat = localized(
  () =>
    new Intl.DateTimeFormat(localeTag, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }),
);
export function messageTimeLabel(time: number) {
  return timelineTimeFormat().format(time);
}
/** Append text without replacing the user's existing draft or sending it. */
export function appendChatText(draft: string, text: string) {
  const plain = text.trim();
  return plain ? `${draft.trim() ? draft.trimEnd() + '\n\n' : ''}${plain}` : draft;
}

export function fullMessageTime(time?: number, fallback = '') {
  return time !== undefined && Number.isFinite(new Date(time).getTime())
    ? fullTimeFormat().format(time)
    : fallback;
}
