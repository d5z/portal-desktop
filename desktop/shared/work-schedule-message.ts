import { stripScenePortalNotice } from './scene-portal-context';
import { parseGateMessage } from './work-gate-message';
import { stripWorkHere } from './work-here-block';

/**
 * The message the scheduler puts into a chat: the next task when the Being accounted for the one in its hands, or a
 * task whose wait ran out. It reaches the Being the way a person's message does, in front of it 我在哪 of that task,
 * so its fixed opening is how every reader tells it from what a person said.
 */

/** How many schedule messages may go out between two messages from the person in one chat. The sender never goes past it, whatever the counts say. */
export const scheduleMessageCap = (autoRunLimit: number) => autoRunLimit + 1;

const openings = { next: '下一件', due: '到点了' } as const;
export type ScheduleMessageKind = keyof typeof openings;

export function scheduleMessage(kind: ScheduleMessageKind, title: string) {
  return `【排程】${openings[kind]}：『${title}』。`;
}

/** What a schedule message says, or nothing when the text is not one. The client's scene notice and 我在哪 in front of it are skipped. */
export function parseScheduleMessage(text: string) {
  const match = /^【排程】(下一件|到点了)：『([\s\S]+)』。$/.exec(stripScenePortalNotice(stripWorkHere(text)));
  return match ? { label: `排程 · ${match[1]}`, title: match[2] } : undefined;
}

/** Whether the client itself put this message into the chat: a gate message or a schedule message. Heart keeps both as user rows; the person said neither. */
export const isClientMessage = (text: string) => !!(parseGateMessage(text) || parseScheduleMessage(text));
