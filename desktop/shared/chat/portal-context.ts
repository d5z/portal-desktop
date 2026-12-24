// i18n-data: stable model instructions and markers for reading prior conversation history.
import type { ChatScene } from './scenes';
import type { PortalPhase } from '../host/portal';
import { connectorGuide } from './connectors';

const noticePattern = /^【客户端场景与 Portal：[^\r\n】]*】\r?\n\r?\n/;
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

const transitionPattern = /^【新消息来自 scene「[^」\r\n]{1,256}」】\r?\n\r?\n/;
export function stripSceneHeaders(text: string) {
  return stripScenePortalNotice(text).replace(transitionPattern, '');
}
export function stripScenePortalNotice(text: string): string {
  return text.replace(noticePattern, '');
}

export function portalGuide(scene: ChatScene): string {
  const { portal_name, portal_status } = scene.scene_meta;
  const portal = portal_name ? label(portal_name) : '未确认';
  const status = portal_status ? states[portal_status] : '未确认';
  return `本机 Portal ${portal}（${status}）。工具目录 portal_client {"operation":"/help"}，${connectorGuide}`;
}
