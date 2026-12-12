import { useId, useRef, useState } from 'react';
import { CHAT_SCENE_ACTIVITY_LABELS, type ChatSceneActivity } from '../../../shared/chat-activity';
import type { ChatScene } from '../../../shared/types';
import { publicErrorMessage } from '../../../shared/errors';
import { Icon } from '../icons/icon';
import { Dialog } from './dialog';
import { IconButton } from './icon-button';
import { dropdownMenuPopover } from './animate-ui/dropdown-menu-motion';
import styles from './chat-history-picker.module.scss';

export function ChatHistoryPicker({ sessions, current, activity, select, remove, onCreate, disabled }: {
  sessions: ChatScene[]; current: string; select: (id: string) => void; remove?: (id: string) => Promise<void>;
  activity?: Partial<Record<string, ChatSceneActivity>>;
  onCreate?: () => void; disabled?: boolean;
}) {
  const titleId = useId();
  const popupId = `${titleId}-picker`;
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState<ChatScene>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [main, ...history] = sessions;
  if (!main || (!history.length && !onCreate)) return null;
  const activityLabel = (sceneId: string) => {
    const status = activity?.[sceneId];
    return status && status !== 'done' ? CHAT_SCENE_ACTIVITY_LABELS[status] : undefined;
  };
  const renderOption = (scene: ChatScene) => {
    const status = activityLabel(scene.scene_id);
    return <option key={scene.scene_id} value={scene.scene_id}>{scene.scene_meta.scene_label}{status ? ` · ${status}` : ''}</option>;
  };
  if (!remove) return <select aria-label="查看历史对话" title="查看历史对话" value={current} disabled={disabled}
    onChange={event => {
      const id = event.target.value;
      if (id === '') onCreate?.();
      else select(id);
    }}>
    {renderOption(main)}
    {(history.length > 0 || onCreate) && <optgroup label="历史对话">
      {onCreate && <option value="">新建对话</option>}
      {history.map(renderOption)}
    </optgroup>}
  </select>;
  const selected = sessions.find(scene => scene.scene_id === current) ?? main;
  const dismiss = () => {
    popup.current?.hidePopover();
    trigger.current?.focus({ preventScroll: true });
  };
  const choose = (id: string) => {
    dismiss();
    if (id !== current) select(id);
  };
  const renderChoice = (scene: ChatScene) => {
    const status = activityLabel(scene.scene_id);
    return <button type="button" className={styles.choice} data-scene-id={scene.scene_id} aria-current={scene.scene_id === current || undefined}
      title={scene.scene_meta.scene_label} onClick={() => choose(scene.scene_id)}>
      <span className={styles.name}>{scene.scene_meta.scene_label}</span>
      {status && <span className={styles.status}>{status}</span>}
      {scene.scene_id === current && <Icon name="check-16" width="16" height="16" />}
    </button>;
  };
  return <>
    <button ref={trigger} type="button" className={styles.trigger} aria-label="查看历史对话" aria-expanded={open} aria-describedby={`${titleId}-current`}
      aria-controls={popupId} popoverTarget={popupId} disabled={disabled || busy} onKeyDown={event => {
        if (event.key !== 'ArrowDown') return;
        event.preventDefault();
        if (!popup.current?.matches(':popover-open')) event.currentTarget.click();
        popup.current?.querySelector('button')?.focus();
      }}>
      <span id={`${titleId}-current`} className={styles.name}>{selected.scene_meta.scene_label}</span><Icon name="chevron-down-20" width="16" height="16" />
    </button>
    <div ref={popup} id={popupId} popover="auto" role="group" aria-label="对话列表" title="" className={styles.popup}
      {...dropdownMenuPopover} onToggle={event => setOpen(event.newState === 'open')} onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          dismiss();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const actions = Array.from(event.currentTarget.querySelectorAll('button'));
          const index = actions.indexOf(event.target as HTMLButtonElement);
          const step = event.key === 'ArrowDown' ? 1 : -1;
          actions[(index + step + actions.length) % actions.length]?.focus();
        }
      }}>
      {renderChoice(main)}
      {(history.length > 0 || onCreate) && <div role="group" aria-label="历史对话" className={styles.history}>
        {history.length > 0 && <div className={styles.heading}>历史对话</div>}
        {onCreate && <button type="button" className={`${styles.choice} ${styles.create}`} aria-haspopup="dialog"
          onClick={() => { dismiss(); onCreate(); }}><Icon name="chat-plus" width="16" height="16" />新建对话</button>}
        {history.map(scene => <div key={scene.scene_id} className={styles.row}>
          {renderChoice(scene)}
          <IconButton className={styles.remove} label={`删除对话：${scene.scene_meta.scene_label}`} title="删除对话" aria-haspopup="dialog"
            onClick={() => { dismiss(); setError(''); setDeleting(scene); }}><Icon name="lucide-trash" width="16" height="16" /></IconButton>
        </div>)}
      </div>}
    </div>
    {deleting && <Dialog open busy={busy} className={`utility-dialog ${styles.confirmation}`}
      aria-labelledby={titleId} aria-describedby={`${titleId}-description`} onClose={() => setDeleting(undefined)}>
      <h2 id={titleId}>删除对话？</h2>
      <p id={`${titleId}-description`}>将从本机历史对话列表移除「{deleting.scene_meta.scene_label}」。消息仍可在全部对话的历史记录中查看。</p>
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
