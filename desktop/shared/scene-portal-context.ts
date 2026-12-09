import type { ChatScene, PortalPhase } from './types';
import { workDispatchReply } from './work';

const noticePattern = /^【客户端场景与 Portal：[^\r\n】]*】\r?\n\r?\n/;
const transitionPattern = /^【新消息来自 scene「[^」\r\n]{1,256}」】\r?\n\r?\n/;
const states: Record<PortalPhase, string> = {
  connected: '已连接', starting: '启动中', running: '本地运行，云端连接未确认',
  reconnecting: '重连中', stopping: '停止中', stopped: '已停止', external: '外部实例，未确认', error: '异常',
};
const label = (text: string) => text.replace(/[\r\n\x00-\x1f\x7f【】「」]/g, ' ').trim().slice(0, 128);

export function stripScenePortalNotice(text: string): string {
  return text.replace(noticePattern, '');
}

export function withScenePortalNotice(text: string, scene: ChatScene): string {
  const meta = scene.scene_meta;
  const portal = meta.portal_name ? label(meta.portal_name) : '未确认';
  const status = meta.portal_status ? states[meta.portal_status] : '未确认本机场景对应的实例';
  const notice = `【客户端场景与 Portal：${label(meta.scene_label)}；场景 ID：${label(scene.scene_id)}；本机 Portal：${portal}；状态：${status}；` +
    '某一步需要第三方连接器时，Being 先在自己的工具目录查找所需操作，并直接调用已授权的工具。找不到时向用户说明当前缺少的具体操作，不要让子代理通过搜索本机文件、凭据、端口或操作桌面来替代该操作。' +
    '内置子代理可处理 Being 已读取的数据，也可执行其工具支持的本地步骤。本次有相应的 Being Home 网页工具时，可将公开网页研究交给内置子代理。' +
    `派发内置子代理时，portal_subagent_spawn 的 scene_id 使用本条场景 ID，对用户称“内置子代理”。${workDispatchReply}用户委托需要分步交付的工作时，用 @work plan 了解如何在对话里规划并确认。查询任务、审核或结果时可用 @work progress。用 @work help 查看命令列表，用 @work help run 查看派发参数】`;
  return `${notice}\n\n${stripScenePortalNotice(text).replace(transitionPattern, '')}`;
}
