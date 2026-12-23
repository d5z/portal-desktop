// i18n-data: stable model instructions and markers for reading prior conversation history.
import type { ChatScene } from './scenes';
import type { PortalPhase } from '../host/portal';
import { HOME_DEV } from '../home/api';

const noticePattern = /^【客户端场景与 Portal：[^\r\n】]*】\r?\n\r?\n/;
const transitionPattern = /^【新消息来自 scene「[^」\r\n]{1,256}」】\r?\n\r?\n/;
const states: Record<PortalPhase, string> = {
  connected: '已连接',
  starting: '启动中',
  running: '本地运行，云端连接未确认',
  reconnecting: '重连中',
  stopping: '停止中',
  stopped: '已停止',
  external: '外部实例，未确认',
  error: '异常',
};
const label = (text: string) =>
  text
    .replace(/[\r\n\x00-\x1f\x7f【】「」]/g, ' ')
    .trim()
    .slice(0, 128);

export function stripSceneHeaders(text: string): string {
  return stripScenePortalNotice(text).replace(transitionPattern, '');
}

export function stripScenePortalNotice(text: string): string {
  return text.replace(noticePattern, '');
}

export function withScenePortalNotice(text: string, scene: ChatScene): string {
  const meta = scene.scene_meta;
  const portal = meta.portal_name ? label(meta.portal_name) : '未确认';
  const status = meta.portal_status ? states[meta.portal_status] : '未确认本机场景对应的实例';
  const home = HOME_DEV ? 'being-home-dev' : 'being-home';
  const discovery = `客户端支持对话管理、历史查询、插件和本机工具。可通过 portal_client {"operation":"/help"} 查询服务入口及当前可用的内置工具，通过 ${home} 的 kit_search_tools 查询第三方应用工具。`;
  const runtime =
    meta.portal_status === 'connected'
      ? '可用 portal_status 查看执行权限和任务环境。允许执行时，portal_exec 优先使用项目环境，其次是内置 python3、node 和 pnpm。处理表格、文档或图片可先用内置 pandas、openpyxl、docx、pptx、pypdf 和 PIL，无需安装。'
      : '';
  const notice = `【客户端场景与 Portal：${label(meta.scene_label)}；场景 ID：${label(scene.scene_id)}；本机 Portal：${portal}；状态：${status}；${discovery}${runtime}】`;
  return `${notice}\n\n${stripSceneHeaders(text)}`;
}
