import { t } from '../../locales/chat';
import { shortcutAria, shortcutLabel } from '../../shared/shortcuts';
import { AnimatePresence } from 'motion/react';
import { DropdownMenuMotion } from '../../shared/components/animate-ui/dropdown-menu-motion';
import { useEffect, useId, useRef, useState } from 'react';
import { ChatActionTooltip } from '../../shared/components/chat-action-tooltip';
import { Icon } from '../../shared/icons/icon';

export function ComposerSend({
  label,
  action,
  stopping,
  reading = false,
  disabled,
  alternate,
  keys,
  mobileWeb,
  arrowIcon,
  onSubmit,
}: {
  label: string;
  action: 'send' | 'stop' | 'steer' | 'queue';
  stopping: boolean;
  reading?: boolean;
  disabled: boolean;
  mobileWeb: boolean;
  arrowIcon?: boolean;
  keys: readonly string[];
  alternate?: { label: string; keys: readonly string[]; run(): void };
  onSubmit(): void;
}) {
  const [openedBy, setOpenedBy] = useState<'mouse' | 'keyboard' | 'touch'>();
  const surface = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pointerType = useRef('');
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const popupId = useId();
  const hasChoices = !!alternate && !disabled;
  const visible = hasChoices && !!openedBy;
  const busy = stopping || (reading && action !== 'stop');
  const submitIcon =
    action === 'queue' ? 'chat-clock' : mobileWeb || arrowIcon ? 'chat-arrow-up' : 'chat-send';
  if (!hasChoices && openedBy) setOpenedBy(undefined);
  useEffect(() => {
    if (hasChoices && matchMedia('(hover: hover)').matches && trigger.current?.matches(':hover')) {
      setOpenedBy('mouse');
    }
  }, [hasChoices]);
  useEffect(() => {
    if (!visible) return;
    const owner = surface.current?.ownerDocument ?? document;
    const closeOutside = (event: PointerEvent) => {
      if (event.target && !surface.current?.contains(event.target as Node)) setOpenedBy(undefined);
    };
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      if (
        event.target !== trigger.current &&
        event.target &&
        surface.current?.contains(event.target as Node)
      ) {
        trigger.current?.focus({ preventScroll: true });
      }
      setOpenedBy(undefined);
    };
    owner.addEventListener('pointerdown', closeOutside);
    owner.addEventListener('keydown', dismiss, true);
    return () => {
      clearTimeout(closeTimer.current);
      owner.removeEventListener('pointerdown', closeOutside);
      owner.removeEventListener('keydown', dismiss, true);
    };
  }, [visible]);

  function act(action: () => void) {
    setOpenedBy(undefined);
    action();
  }

  return (
    <div
      className="composer-submit"
      ref={surface}
      onPointerEnter={() => clearTimeout(closeTimer.current)}
      onPointerLeave={(event) => {
        if (event.pointerType !== 'mouse') return;
        const focused = event.currentTarget.ownerDocument.activeElement;
        if (
          openedBy === 'mouse' &&
          !(event.currentTarget.contains(focused) && focused?.matches(':focus-visible'))
        ) {
          closeTimer.current = setTimeout(() => setOpenedBy(undefined), 180);
        }
      }}
      onFocus={() => clearTimeout(closeTimer.current)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpenedBy(undefined);
      }}
    >
      <ChatActionTooltip
        content={label}
        shortcut={!disabled && action !== 'stop' && keys[0] ? shortcutLabel(keys[0]) : undefined}
        disabled={hasChoices || stopping}
      >
        <button
          ref={trigger}
          className={`btn-icon${action === 'stop' ? ' stop' : ''}`}
          id="send-btn"
          type="button"
          data-action={action}
          aria-label={label}
          aria-busy={busy}
          disabled={disabled}
          aria-expanded={hasChoices ? visible : undefined}
          aria-controls={visible ? popupId : undefined}
          onPointerEnter={(event) => {
            if (hasChoices && event.pointerType === 'mouse')
              setOpenedBy((current) => current ?? 'mouse');
          }}
          onPointerDown={(event) => {
            pointerType.current = event.pointerType;
          }}
          onPointerCancel={() => {
            pointerType.current = '';
          }}
          onFocus={(event) => {
            if (hasChoices && event.currentTarget.matches(':focus-visible'))
              setOpenedBy('keyboard');
          }}
          onKeyDown={(event) => {
            pointerType.current = '';
            if (hasChoices && event.key === 'ArrowUp') {
              event.preventDefault();
              setOpenedBy('keyboard');
            }
          }}
          onClick={() => {
            const wasTouch = pointerType.current === 'touch';
            pointerType.current = '';
            if (wasTouch && hasChoices) setOpenedBy('touch');
            else act(onSubmit);
          }}
        >
          <Icon
            name={busy ? 'chat-busy' : action === 'stop' ? 'chat-composer-stop' : submitIcon}
          />
        </button>
      </ChatActionTooltip>
      <AnimatePresence>
        {visible && alternate && (
          <DropdownMenuMotion
            className="composer-queue-tip"
            id={popupId}
            role="group"
            aria-label={t('sendOptions')}
          >
            <div className="composer-queue-tip-surface">
              <button
                type="button"
                aria-label={label}
                aria-keyshortcuts={shortcutAria(keys)}
                onClick={() => act(onSubmit)}
              >
                {label}
                {keys[0] && <kbd aria-hidden="true">{shortcutLabel(keys[0])}</kbd>}
              </button>
              <button
                type="button"
                aria-label={alternate.label}
                aria-keyshortcuts={shortcutAria(alternate.keys)}
                onClick={() => act(alternate.run)}
              >
                {alternate.label}
                {alternate.keys[0] && (
                  <kbd aria-hidden="true">{shortcutLabel(alternate.keys[0])}</kbd>
                )}
              </button>
            </div>
          </DropdownMenuMotion>
        )}
      </AnimatePresence>
    </div>
  );
}
