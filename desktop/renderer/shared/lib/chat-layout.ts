export type ChatLayout = 'bubble' | 'flow';

export function readChatLayout(key: string): ChatLayout {
  try {
    return localStorage.getItem(key) === 'flow' ? 'flow' : 'bubble';
  } catch {
    return 'bubble';
  }
}
