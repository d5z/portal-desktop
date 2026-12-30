import { t } from '../locales/common';
import { useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { CHAT_SCENE_ACTIVITY_LABELS, type ChatSceneActivity } from '../../../shared/chat/activity';
import type { ChatScene } from '../../../shared/chat/scenes';
import { publicErrorMessage } from '../../../shared/errors';
import { useDisclosurePresence } from '../hooks/use-disclosure-presence';
import { Icon } from '../icons/icon';
import { Dialog } from './dialog';
import { IconButton } from './icon-button';
import { dropdownMenuPopover } from './animate-ui/dropdown-menu-motion';
import styles from './chat-history-picker.module.scss';

export function ChatHistoryPicker({
  sessions,
  mainTitle,
  current,
  activity,
  failedTasks,
  openFailures,
  select,
  remove,
  onCreate,
  disabled,
}: {
  sessions: ChatScene[];
  mainTitle?: string;
  current: string;
  select: (id: string) => void;
  remove?: (id: string) => Promise<void>;
  activity?: Partial<Record<string, ChatSceneActivity>>;
  failedTasks?: ReadonlyMap<string, string[]>;
  openFailures?: (ids: string[]) => void;
  onCreate?: () => void;
  disabled?: boolean;
}) {
  const titleId = useId();
  const popupId = `${titleId}-picker`;
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const present = useDisclosurePresence(open, 220);
  const [deleting, setDeleting] = useState<ChatScene>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const first = sessions[0];
  if (!first || (sessions.length === 1 && !onCreate && !failedTasks?.get(current)?.length))
    return null;
  const history = !remove || present ? sessions.slice(1) : [];
  const main = mainTitle
    ? { ...first, scene_meta: { ...first.scene_meta, scene_label: mainTitle } }
    : first;
  const activityLabel = (sceneId: string) => {
    const status = activity?.[sceneId];
    return status && status !== 'done' ? CHAT_SCENE_ACTIVITY_LABELS[status] : undefined;
  };
  const renderOption = (scene: ChatScene) => {
    const status = activityLabel(scene.scene_id);
    return (
      <option key={scene.scene_id} value={scene.scene_id}>
        {scene.scene_meta.scene_label}
        {status ? ` · ${status}` : ''}
      </option>
    );
  };
  if (!remove)
    return (
      <select
        aria-label={t('viewConversationHistory')}
        title={t('viewConversationHistory')}
        value={current}
        disabled={disabled}
        onChange={(event) => {
          const id = event.target.value;
          if (id === '') onCreate?.();
          else select(id);
        }}
      >
        {renderOption(main)}
        {(history.length > 0 || onCreate) && (
          <optgroup label={t('conversationHistory')}>
            {onCreate && <option value="">{t('newConversation')}</option>}
            {history.map(renderOption)}
          </optgroup>
        )}
      </select>
    );
  const selected =
    current === first.scene_id
      ? main
      : (sessions.find((scene) => scene.scene_id === current) ?? main);
  const dismiss = () => {
    popup.current?.hidePopover();
    trigger.current?.focus({ preventScroll: true });
  };
  const choose = (id: string) => {
    dismiss();
    if (id !== current) select(id);
  };
  const failureAction = (id: string) => {
    const ids = failedTasks?.get(id);
    if (!ids?.length || !openFailures) return null;
    return (
      <button
        type="button"
        className={styles.failure}
        onClick={() => {
          dismiss();
          openFailures(ids);
        }}
      >
        {activityLabel(id)} ({ids.length})
      </button>
    );
  };
  if (sessions.length === 1 && !onCreate)
    return (
      <span className={styles.entry}>
        <span className={styles.name}>{main.scene_meta.scene_label}</span>
        {failureAction(current)}
      </span>
    );
  const renderChoice = (scene: ChatScene) => {
    const action = failureAction(scene.scene_id);
    const status = !action && activityLabel(scene.scene_id);
    return (
      <div className={styles.entry}>
        <button
          type="button"
          className={styles.choice}
          data-scene-id={scene.scene_id}
          aria-current={scene.scene_id === current || undefined}
          title={scene.scene_meta.scene_label}
          onClick={() => choose(scene.scene_id)}
        >
          <span className={styles.name}>{scene.scene_meta.scene_label}</span>
          {status && <span className={styles.status}>{status}</span>}
          {scene.scene_id === current && <Icon name="check-16" width="16" height="16" />}
        </button>
        {action}
      </div>
    );
  };
  return (
    <>
      <span className={styles.entry}>
        <button
          ref={trigger}
          type="button"
          className={styles.trigger}
          aria-label={t('viewConversationHistory')}
          aria-expanded={open}
          aria-describedby={`${titleId}-current`}
          aria-controls={popupId}
          popoverTarget={popupId}
          disabled={disabled || busy}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowDown') return;
            event.preventDefault();
            if (!popup.current?.matches(':popover-open')) event.currentTarget.click();
            popup.current?.querySelector('button')?.focus();
          }}
        >
          <span id={`${titleId}-current`} className={styles.name}>
            {selected.scene_meta.scene_label}
          </span>
          <Icon name="chevron-down-20" width="16" height="16" />
        </button>
        {failureAction(current)}
      </span>
      <div
        ref={popup}
        id={popupId}
        popover="auto"
        role="group"
        aria-label={t('conversations')}
        title=""
        className={styles.popup}
        {...dropdownMenuPopover}
        onBeforeToggle={(event) => {
          // Mount choices before the browser places the popover and ArrowDown moves focus.
          if (event.newState === 'open') flushSync(() => setOpen(true));
          else setOpen(false);
          dropdownMenuPopover.onBeforeToggle(event);
        }}
        onKeyDown={(event) => {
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
        }}
      >
        {present && renderChoice(main)}
        {present && (
          <div role="group" aria-label={t('conversationHistory')} className={styles.history}>
            {history.length > 0 && <div className={styles.heading}>{t('conversationHistory')}</div>}
            {onCreate && (
              <button
                type="button"
                className={`${styles.choice} ${styles.create}`}
                aria-haspopup="dialog"
                onClick={() => {
                  dismiss();
                  onCreate();
                }}
              >
                <Icon name="chat-plus" width="16" height="16" />
                {t('newConversation')}
              </button>
            )}
            {history.map((scene) => (
              <div key={scene.scene_id} className={styles.row}>
                {renderChoice(scene)}
                <IconButton
                  className={styles.remove}
                  label={t('deleteConversationSceneLabel', {
                    scene_label: scene.scene_meta.scene_label,
                  })}
                  title={t('deleteConversation')}
                  aria-haspopup="dialog"
                  onClick={() => {
                    dismiss();
                    setError('');
                    setDeleting(scene);
                  }}
                >
                  <Icon name="lucide-trash" width="16" height="16" />
                </IconButton>
              </div>
            ))}
          </div>
        )}
      </div>
      {deleting && (
        <Dialog
          open
          busy={busy}
          className={`utility-dialog ${styles.confirmation}`}
          aria-labelledby={titleId}
          aria-describedby={`${titleId}-description`}
          onClose={() => setDeleting(undefined)}
        >
          <h2 id={titleId}>{t('deleteConversationHeading')}</h2>
          <p id={`${titleId}-description`}>
            {t('removeLocalHistory', { name: deleting.scene_meta.scene_label })}
          </p>
          {error && <p role="alert">{error}</p>}
          <footer>
            <button autoFocus type="button" disabled={busy} onClick={() => setDeleting(undefined)}>
              {t('cancel')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError('');
                try {
                  await remove(deleting.scene_id);
                  setDeleting(undefined);
                } catch (failure) {
                  setError(publicErrorMessage(failure));
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? t('deleting') : t('confirmDeletion')}
            </button>
          </footer>
        </Dialog>
      )}
    </>
  );
}
