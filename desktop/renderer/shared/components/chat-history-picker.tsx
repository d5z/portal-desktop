import type { ChatScene } from '../../../shared/types';

export function ChatHistoryPicker({ sessions, current, select, disabled }: {
  sessions: ChatScene[]; current: string; select: (id: string) => void; disabled?: boolean;
}) {
  if (sessions.length < 2) return null;
  const [main, ...history] = sessions;
  return <select aria-label="查看历史对话" title="查看历史对话" value={current} disabled={disabled}
    onChange={event => select(event.target.value)}>
    <option value={main.scene_id}>{main.scene_meta.scene_label}</option>
    <optgroup label="历史对话">{history.map(scene =>
      <option key={scene.scene_id} value={scene.scene_id}>{scene.scene_meta.scene_label}</option>)}</optgroup>
  </select>;
}
