import type { ChatScene, PortalPhase } from './types';
import { HOME_DEV } from './home';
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
  const home = HOME_DEV ? 'being-home-dev' : 'being-home';
  const connector = `用户请你操作第三方应用时，先在 ${home} 用 kit_search_tools 查找 Connector 工具。有具体工具时用不带应用前缀的 export 精确检索；创建、更新或删除时传 effect=write。搜索没有可调用结果时，检查 diagnostics.enablement；也可用 kit_list_installed 定位工具后，将 installation_id、component_id、connection_id 和 export 交给 Home 原生 kit_prepare_tool_enablement。收到 confirmation_required 后在聊天等待用户确认。用户要求继续时重新发现可调用工具；之前的写入结果若未确认，先核对是否已经完成，再决定是否执行。`;
  const notice = `【客户端场景与 Portal：${label(meta.scene_label)}；场景 ID：${label(scene.scene_id)}；本机 Portal：${portal}；状态：${status}；${connector}某一步需要第三方连接器时，Being 先在自己的工具目录查找所需操作，并直接调用已授权的工具。找不到时向用户说明当前缺少的具体操作，不要让子代理通过搜索本机文件、凭据、端口或操作桌面来替代该操作。内置子代理可处理 Being 已读取的数据，也可执行其工具支持的本地步骤。本次有相应的 Being Home 网页工具时，可将公开网页研究交给内置子代理。派发内置子代理时，portal_subagent_spawn 的 scene_id 使用本条场景 ID，对用户称“内置子代理”。${workDispatchReply}用户委托需要分步交付的工作时，用 @work plan 了解如何在对话里规划并确认。查询任务、审核或结果时可用 @work progress。用 @work help 查看命令列表，用 @work help run 查看派发参数】`;
  return `${notice}\n\n${stripScenePortalNotice(text).replace(transitionPattern, '')}`;
}
