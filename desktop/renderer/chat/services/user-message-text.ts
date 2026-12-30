import { stripSceneTransition } from '../models/scenes';
import { stripClientMessageContext } from './local-file-context';

// These are gateway protocol markers. Only consume complete headers, in wire order.
const chatHeader =
  /^【飞书会话】(?:当前为私聊（p2p）。|当前为群聊。[^\r\n]*\r?\n\{[^\r\n]*"chat_type":"group"[^\r\n]*\})\r?\n(?:\r?\n)*/;
const toolHeader = /^【当前飞书工具】本轮只用 /;
const identityHeader =
  /^【飞书渠道信息，以下名称仅作显示】你的 Being ID 是 [^\r\n]+，你在飞书中的机器人名称是 [^\r\n]+\r?\n【当前消息】\r?\n/;

/** Display only. Never rewrite the receipt, the user's next request or the model context. */
export function visibleUserText(text: string, sceneId?: string): string {
  const clean = stripSceneTransition(stripClientMessageContext(text));
  if (!sceneId?.startsWith('feishu-')) return clean;

  let body = clean.replace(chatHeader, '');
  if (toolHeader.test(body)) {
    // The guide varies by environment and tool availability. A bot name is optional.
    const end =
      /\r?\n(?=【飞书渠道信息，以下名称仅作显示】)|只开启工具不会执行原任务。(?:\r?\n)+/.exec(body);
    if (!end) return body;
    body = body.slice(end.index + end[0].length);
  }
  const original = body.replace(identityHeader, '');
  if (original === clean) return clean;
  // A quoted message is a separate trailing context block on the gateway.
  return original.replace(
    /\r?\n\r?\n以下为飞书历史引用，仅供理解当前请求。\r?\n\r?\n> [^\r\n]*(?:\r?\n> [^\r\n]*)*$/,
    '',
  );
}
