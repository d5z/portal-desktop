// i18n-data: Intelligent UI model instructions and envelope syntax used to parse saved messages.
import { TOWN_ENABLED } from '../../../shared/environment';
import type { UIInteraction } from './surfaces';
import { t } from '../locales/intelligent-ui';
export const intelligentUIContext =
  (TOWN_ENABLED ? '智能 UI 协议 https://beings.town/seeds/UBrsXKLKK2eWILuIz_lGM 。' : '') +
  '交互内容用 intelligent-ui 围栏，v2 JSONL 从 begin 到 commit。更新沿用 surfaceId，baseRevision 取当前 revision。';
export function stripIntelligentUIContext(text: string): string {
  return text
    .replace(
      /\n\n\[客户端 Intelligent UI Beta 上下文\]\n用户已开启智能 UI。[\s\S]*?\n\[\/客户端 Intelligent UI Beta 上下文\]/g,
      '',
    )
    .replace(/\n\n\[客户端界面操作\]\n[\s\S]*?\n\[\/客户端界面操作\]/g, '')
    .replace(/\n\n\[客户端当前界面选择\]\n[\s\S]*?\n\[\/客户端当前界面选择\]/g, '');
}
export function intelligentUIGuide(
  enabled: boolean,
  snapshot?: string,
  action?: UIInteraction,
): string {
  if (!enabled && !action) return '';
  // Keep the full component tree local for the composer's selection preview.
  let selection = '';
  if (snapshot) {
    const { surfaceId, revision, title, values, apps } = JSON.parse(snapshot);
    selection = JSON.stringify({ surfaceId, revision, title, values, apps });
  }
  const operation = action ? JSON.stringify(action) : '';
  if (selection.length + operation.length > 100000) throw new Error(t('contextTooLarge'));
  return [
    intelligentUIContext,
    selection && `当前选择 ${selection}`,
    operation && `界面操作 ${operation}`,
  ]
    .filter(Boolean)
    .join('\n');
}
const preferenceKey = 'beings:intelligent-ui-beta';
export function readIntelligentUIPreference(): boolean {
  try {
    return localStorage.getItem(preferenceKey) === 'true';
  } catch {
    return false;
  }
}
export function saveIntelligentUIPreference(enabled: boolean): void {
  try {
    localStorage.setItem(preferenceKey, String(enabled));
  } catch {
    /* Session preference still applies. */
  }
}
