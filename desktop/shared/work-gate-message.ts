import { stripScenePortalNotice } from './scene-portal-context';
import { stripWorkHere } from './work-here-block';

/**
 * The message the turn-end gate puts into a chat when a turn left a task without saying where it goes. It reaches the
 * Being the way a person's message does, so its fixed opening is how every reader tells it from what a person said.
 */

/** How many gate messages may follow one message from the person in one chat. The sender never goes past it, whatever the gate asks for. */
export const gateMessageCap = 2;

export function gateMessage(title: string, itemId: string, n: number) {
  return `【回合结束闸】你手上有「${title}」（${itemId}）在进行，这一轮还没交代去向。请用 @work end 交代：done 做完（附可复查证据）/ waiting 在等（附执行编号、决定编号或时间）/ ask 要问（附问题和至少两个选项）/ putback 放回（附理由）。这是第 ${n} 次提醒，再没有交代会转成决定卡交给人。`;
}

/** The task and the count a gate message names, or nothing when the text is not one. The client's scene notice and 我在哪 in front of it are skipped. */
export function parseGateMessage(text: string) {
  const match = /^【回合结束闸】你手上有「([\s\S]+)」（(work_[0-9a-f-]+)）在进行，[\s\S]*这是第 (\d+) 次提醒/.exec(stripScenePortalNotice(stripWorkHere(text)));
  return match ? { title: match[1], itemId: match[2], n: Number(match[3]) } : undefined;
}
