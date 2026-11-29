import { stripScenePortalNotice } from './scene-portal-context';

/**
 * 我在哪, as it rides on a message to the Being, whether the person sent it or the client did: the client puts it in
 * front of the message, between two fixed lines, so the Being reads where it stands before it reads the message. Only
 * the Being is meant to see it: every reader that shows the message to a person takes the block out again by these two lines.
 *
 * The text between them never holds a line break followed by the closing line: 我在哪 writes every free text on one line.
 */
const block = /^【我在哪】\n[\s\S]*?\n【\/我在哪】\n\n/;

/** The client's scene notice stays first, as the Being expects it; the block follows it. */
export function withWorkHere(message: string, here: string): string {
  const said = stripScenePortalNotice(message);
  return `${message.slice(0, message.length - said.length)}【我在哪】\n${here}\n【/我在哪】\n\n${said}`;
}

export function stripWorkHere(message: string): string {
  const said = stripScenePortalNotice(message);
  return message.slice(0, message.length - said.length) + said.replace(block, '');
}
