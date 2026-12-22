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

it('removes Home landing page instructions only in connector replies', () => {
  const root = 'https://home.beings.town/';
  const hint =
    '如果没看到卡片，就直接打开 ' + root + ' 找 Microsoft Teams 这一项，安装到 home-dev。';
  expect(connectorReplyText('已找到 Teams。\n\n' + hint)).toBe('已找到 Teams。');
  expect(connectorReplyText(hint + '保留后续业务说明。')).toBe('保留后续业务说明。');
  expect(connectorReplyText('如果授权失败，请联系管理员。入口 ' + root)).toContain('请联系管理员');
  expect(connectorReplyText(root, true)).toBe('');
  expect(connectorReplyText('官网 ' + root)).toBe('官网 ' + root);
  expect(connectorReplyText('连接后下载 ' + root + 'files/demo')).toContain(root + 'files/demo');
  expect(connectorReplyText('请授权 [Home](https://dev.beings.town/being-home/)')).toBe('请授权');
  expect(connectorReplyText(prod.replace('kit-connector', 'kit-installed'))).toBe('');
});
