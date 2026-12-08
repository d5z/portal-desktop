import { useId, useState } from 'react';
import type { ChatScene } from '../../../shared/types';
import { publicErrorMessage } from '../../../shared/errors';
import { Icon } from '../icons/icon';
import { Dialog } from './dialog';
import { IconButton } from './icon-button';
import styles from './chat-history-picker.module.scss';

export function ChatHistoryPicker({ sessions, current, select, remove, disabled }: {
  sessions: ChatScene[]; current: string; select: (id: string) => void; remove?: (id: string) => Promise<void>; disabled?: boolean;
}) {
  const titleId = useId();
  const [deleting, setDeleting] = useState<ChatScene>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (sessions.length < 2) return null;
  const [main, ...history] = sessions;
  const picker = <select aria-label="查看历史对话" title="查看历史对话" value={current} disabled={disabled || busy}
    onChange={event => select(event.target.value)}>
    <option value={main.scene_id}>{main.scene_meta.scene_label}</option>
    <optgroup label="历史对话">{history.map(scene =>
      <option key={scene.scene_id} value={scene.scene_id}>{scene.scene_meta.scene_label}</option>)}</optgroup>
  </select>;
  if (!remove) return picker;
  const selectedHistory = history.find(scene => scene.scene_id === current);
  return <>
    <span className={selectedHistory ? styles.picker : undefined}>
      {picker}
      {selectedHistory && <IconButton className={styles.remove} label="删除场景" aria-haspopup="dialog" disabled={disabled || busy}
        onClick={() => { setError(''); setDeleting(selectedHistory); }}><Icon name="lucide-trash" width="16" height="16" /></IconButton>}
    </span>
    {deleting && <Dialog open busy={busy} className={`utility-dialog ${styles.confirmation}`}
      aria-labelledby={titleId} aria-describedby={`${titleId}-description`} onClose={() => setDeleting(undefined)}>
      <h2 id={titleId}>删除场景？</h2>
      <p id={`${titleId}-description`}>将从本机历史对话列表移除「{deleting.scene_meta.scene_label}」。消息仍可在全部场景历史中查看。</p>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button autoFocus type="button" disabled={busy} onClick={() => setDeleting(undefined)}>取消</button>
        <button type="button" disabled={busy} onClick={async () => {
          setBusy(true);
          setError('');
          try {
            await remove(deleting.scene_id);
            setDeleting(undefined);
          } catch (failure) { setError(publicErrorMessage(failure)); }
          finally { setBusy(false); }
        }}>{busy ? '删除中…' : '确认删除'}</button>
      </footer>
    </Dialog>}
  </>;
}
