import { t } from '../../locales/chat';
import { dropdownMenuPopover } from '../../shared/components/animate-ui/dropdown-menu-motion';
import { ChatActionTooltip } from '../../shared/components/chat-action-tooltip';
import { Icon } from '../../shared/icons/icon';
import { clearMenuGlide, menuGlide } from '../../shared/components/react-bits/GlideSelectMotion';
import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { availableComposerCommands, insertComposerCommand } from '../models/composer-commands';
import { ComposerMenuIcon } from '../../shared/icons/composer-menu';
import type { ChatState } from '../models/chat';

export function ComposerAddMenu({
  state,
  onUpload,
  onSelect,
  floating,
  onReturnFocus,
  uploadUnavailable,
  computerUse = state.desktop && !state.params.has('home_session'),
}: {
  state: ChatState;
  onUpload?: () => void;
  onSelect: () => void;
  uploadUnavailable?: string;
  floating?: boolean;
  onReturnFocus?: () => void;
  computerUse?: boolean;
}) {
  const webHint =
    !onUpload && uploadUnavailable && !state.desktop ? t('webUploadsUnavailable') : undefined;
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const close = () => {
    if (menu.current?.matches(':popover-open')) menu.current.hidePopover();
  };
  const position = useCallback(() => {
    const element = menu.current!,
      anchor = trigger.current!.getBoundingClientRect(),
      composer = trigger.current!.closest('#input-area')?.getBoundingClientRect();
    const view = element.ownerDocument.defaultView!;
    const above = floating
      ? element.ownerDocument.body.dataset.floatingGrowUp === 'true'
      : (composer?.top ?? anchor.top) - element.offsetHeight - 10 >= 8;
    if (floating && composer) {
      const screen = view.screen as Screen & { availTop: number };
      const room = above
        ? view.screenY + composer.top - screen.availTop
        : screen.availTop + screen.availHeight - view.screenY - composer.bottom;
      element.style.maxHeight = `${Math.min(240, room - 18)}px`;
    }
    const left = Math.max(
      8,
      Math.min(composer?.left ?? anchor.left, view.innerWidth - element.offsetWidth - 8),
    );
    element.style.left = `${left}px`;
    const top = above
      ? (composer?.top ?? anchor.top) - element.offsetHeight - 10
      : floating
        ? (composer?.bottom ?? anchor.bottom) + 8
        : Math.max(8, Math.min(anchor.bottom + 8, view.innerHeight - element.offsetHeight - 8));
    element.style.top = `${top}px`;
    if (floating && top >= 0 && top + element.offsetHeight <= view.innerHeight)
      element.dataset.floatingReady = '';
    element.style.transformOrigin = `${anchor.left + anchor.width / 2 - left}px ${above ? 'bottom' : 'top'}`;
  }, [floating]);
  const toggle = () => {
    const element = menu.current!;
    if (element.matches(':popover-open')) {
      close();
      return;
    }
    // Position in the opening event, before the browser paints the top layer.
    delete element.dataset.floatingReady;
    element.showPopover();
    position();
    setOpen(true);
    element.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    if (!open) return;
    const element = menu.current!;
    position();
    const observer = new ResizeObserver(position);
    observer.observe(element);
    const view = element.ownerDocument.defaultView!;
    const onResize = view === window ? close : position;
    view.addEventListener('resize', onResize);
    view.addEventListener('blur', close);
    return () => {
      observer.disconnect();
      view.removeEventListener('resize', onResize);
      view.removeEventListener('blur', close);
    };
  }, [open, position]);
  return (
    <div className="composer-add">
      <ChatActionTooltip
        content={state.intelligentUIForMessage ? t('addToolsWithUI') : t('addAttachmentsAndTools')}
        disabled={open}
      >
        <button
          ref={trigger}
          type="button"
          className="btn-icon composer-add-trigger"
          aria-label={t('addAttachmentsAndTools')}
          popoverTarget={id}
          onClick={(event) => {
            event.preventDefault();
            toggle();
          }}
          aria-haspopup="menu"
          aria-expanded={open}
          data-active={state.intelligentUIForMessage}
        >
          <Icon name="chat-plus" width="18" height="18" />
          {state.intelligentUIForMessage && (
            <span className="composer-add-dot" aria-hidden="true" />
          )}
        </button>
      </ChatActionTooltip>
      <div
        id={id}
        ref={menu}
        popover="auto"
        role="menu"
        aria-label={t('addAttachmentsAndTools')}
        className="composer-add-menu"
        {...menuGlide}
        {...(floating ? {} : dropdownMenuPopover)}
        onToggle={(event) => {
          if (event.newState !== 'open') {
            clearMenuGlide(event.currentTarget);
            const doc = event.currentTarget.ownerDocument;
            if (doc.hasFocus() && doc.activeElement === trigger.current) onReturnFocus?.();
          }
          setOpen(event.newState === 'open');
        }}
        onKeyDown={(event) => {
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const items = [
            ...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
          ];
          const index = items.indexOf(
            event.currentTarget.ownerDocument.activeElement as HTMLButtonElement,
          );
          const next =
            event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? items.length - 1
                : (index + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
          items[next]?.focus();
        }}
      >
        <span className="glide-select__pill" aria-hidden="true" />
        {(onUpload || uploadUnavailable) && (
          <>
            <button
              type="button"
              role="menuitem"
              disabled={!onUpload && !webHint}
              title={webHint || uploadUnavailable || t('imagesDocumentsAndOtherFiles')}
              onClick={() => {
                close();
                if (webHint) {
                  window.open(
                    'https://www.meetbeing.cn/?view=download',
                    '_blank',
                    'noopener,noreferrer',
                  );
                } else onUpload?.();
              }}
            >
              <ComposerMenuIcon chat kind="file" />
              <span className="composer-menu-copy">
                <strong>{webHint || t('uploadAttachment')}</strong>
              </span>
            </button>
            <div role="separator" />
          </>
        )}
        {availableComposerCommands(state.desktop, state.canRequestFeedback, computerUse).map(
          (command) => (
            <button
              key={command.id}
              className="composer-command-main"
              type="button"
              role="menuitem"
              title={command.description}
              onClick={() => {
                close();
                state.draft = insertComposerCommand(state.draft, command.id);
                state.changed();
                onSelect();
              }}
            >
              <ComposerMenuIcon chat kind={command.id} />
              <span className="composer-menu-copy">
                <strong>{command.label}</strong>
              </span>
            </button>
          ),
        )}
      </div>
    </div>
  );
}
