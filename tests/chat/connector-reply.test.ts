import { expect, it } from 'vitest';
import {
  connectorInstallReply,
  connectorReplyText,
  CHAT_HOME_PLACE,
} from '../../desktop/shared/chat/connectors';

const id = '24430fb4-4330-4f2a-b539-04151ed4e59d';
const dev = 'https://dev.beings.town/being-home/#kit-connector/' + id;
const prod = 'https://home.beings.town/#kit-connector/' + id;

it('hides Home links in Being prose and keeps other links', () => {
  const text = '请确认授权。链接：\n`' + dev + '`\n\n完成后告诉我。';
  expect(connectorReplyText(text)).toBe('请确认授权。\n\n完成后告诉我。');
  expect(connectorReplyText('查看 [管理](' + prod + '/' + id + ')\nhttps://github.com')).toBe(
    '查看 \nhttps://github.com',
  );
  expect(connectorReplyText('<' + dev + '>')).toBe('');
  const other = 'https://example.org/#kit-connector/' + id;
  expect(connectorReplyText(other)).toBe(other);
});

it('keeps the original install reply available for trusted card detection', () => {
  const url = CHAT_HOME_PLACE === 'being-home-dev' ? dev : prod;
  expect(connectorReplyText(url)).toBe('');
  expect(connectorInstallReply(url)).toEqual({ kind: 'connect', releaseId: id });
  expect(connectorInstallReply('点击 ' + url)).toBeUndefined();
});
