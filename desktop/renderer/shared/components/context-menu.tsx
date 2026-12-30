import { copyLocalFilePath } from '../services/copy-local-file-path';
import { t } from '../locales/common';
import { hideMenuPopover, dropdownMenuPopover } from './animate-ui/dropdown-menu-motion';
import styles from './context-menu.module.scss';
import clsx from 'clsx';
import useEventListener from 'ahooks/es/useEventListener';
import { useMenuDismiss } from '../hooks/use-menu-dismiss';
import { LocalFileAction } from './local-file-link';
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ChatEditCommand } from '../../../shared/host/window';

type TextField = HTMLInputElement | HTMLTextAreaElement;
type Context = {
  file: HTMLButtonElement | null;
  copyPath?: string;
  x: number;
  y: number;
  editable: boolean;
  selected: boolean;
  canSelect: boolean;
  field: TextField | null;
  container: HTMLElement;
  portal: HTMLElement;
  target: Element;
  restore(): void;
};

export function EditContextMenu({
  edit,
  onOpenChange,
  allowCopyPath = false,
  appearance = 'shell',
  rootSelector = '.chat-root',
  selectionSelector = '.content, .reading-text, .panel pre',
  ownerDocument = document,
}: {
  edit(command: ChatEditCommand): Promise<boolean>;
  onOpenChange?(open: boolean): void;
  allowCopyPath?: boolean;
  appearance?: 'shell' | 'chat';
  rootSelector?: string;
  selectionSelector?: string;
  ownerDocument?: Document;
}) {
  const view = ownerDocument.defaultView ?? window;
  const previewLocalFile = useContext(LocalFileAction);
  const [context, setContext] = useState<Context | null>(null);
  const [closing, setClosing] = useState(false);
  const [error, setError] = useState<{ message: string; portal: HTMLElement } | null>(null);
  const menu = useRef<HTMLDivElement>(null);
  const notice = useRef<HTMLDivElement>(null);
  const modifier = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';

  const close = useCallback(() => {
    const node = menu.current;
    if (!node || !node.matches(':popover-open')) return;
    const exit = hideMenuPopover(node);
    if (!exit) {
      setContext(null);
      return;
    }
    setClosing(true);
    void exit.finished.then(
      () => {
        if (!node.matches(':popover-open')) {
          setClosing(false);
          setContext(null);
        }
      },
      () => {},
    );
  }, []);

  useEventListener(
    'contextmenu',
    (event: MouseEvent) => {
      // A component-specific menu owns events it has already handled.
      if (event.defaultPrevented) return;
      const target = event.target as Element | null;
      if (!target?.closest?.(rootSelector)) return;
      if (appearance === 'shell' && target.closest('.chat-root')) return;
      if (menu.current?.contains(target)) return;
      const fileTarget = target.closest<HTMLElement>('[data-local-file], [data-copy-local-path]');
      const copyPath =
        allowCopyPath && previewLocalFile ? fileTarget?.dataset.copyLocalPath : undefined;
      const file = target.closest<HTMLButtonElement>('button[data-local-file]');
      const element = target.closest<HTMLElement>('input, textarea, [contenteditable=true]');
      const field =
        element?.matches('textarea, input') && (element as TextField).selectionStart !== null
          ? (element as TextField)
          : null;
      if (element && !field && !element.isContentEditable) return;
      if (field?.disabled) return;
      const editable = field ? !field.readOnly && !field.disabled : !!element?.isContentEditable;
      const selection = view.getSelection();
      const range = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
      const reading = target.closest<HTMLElement>(selectionSelector);
      const selectedText =
        !!selection?.toString().trim() &&
        !!range &&
        !!reading &&
        reading.contains(range.commonAncestorContainer) &&
        !target.closest('button, a, summary, select, [role="button"]') &&
        [...range.getClientRects()].some(
          (rect) =>
            event.clientX >= rect.left &&
            event.clientX <= rect.right &&
            event.clientY >= rect.top &&
            event.clientY <= rect.bottom,
        );
      // One delegated listener serves dynamic fields and dialogs; blank space is never a menu target.
      if (!element && !copyPath && !(file && previewLocalFile) && !selectedText) {
        close();
        return;
      }
      event.preventDefault();
      const start = field?.selectionStart ?? 0,
        end = field?.selectionEnd ?? 0;
      const direction = field?.selectionDirection ?? 'none';
      const active = ownerDocument.activeElement as HTMLElement | null;
      const container = field || element || reading || (target as HTMLElement);
      const portal = target.closest<HTMLElement>('dialog[open]') || ownerDocument.body;
      const restore = () => {
        const focus = field || element || file || active;
        if (focus?.isConnected) focus.focus({ preventScroll: true });
        if (field?.isConnected) field.setSelectionRange(start, end, direction);
        else if (range?.commonAncestorContainer.isConnected) {
          const current = view.getSelection();
          current?.removeAllRanges();
          current?.addRange(range);
        }
      };
      setError(null);
      setClosing(false);
      setContext({
        target,
        file,
        copyPath,
        x: event.clientX,
        y: event.clientY,
        editable,
        selected: field
          ? end > start
          : element
            ? !!range && element.contains(range.commonAncestorContainer) && !!selection?.toString()
            : selectedText,
        canSelect: !!(field ? field.value : container.textContent),
        field,
        container,
        portal,
        restore,
      });
    },
    { target: ownerDocument },
  );

  useEventListener(
    'focusin',
    (event) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !context?.container.contains(target)) close();
    },
    { target: ownerDocument, enable: !!context && !closing },
  );

  useMenuDismiss(
    !!context && !closing,
    menu,
    close,
    (event) => {
      // Editor/other-panel scrolling must not dismiss a stationary menu.
      const target = event.target as Node | null;
      if (context && target !== context.target && target?.contains?.(context.target)) close();
    },
    undefined,
    ownerDocument,
  );

  useLayoutEffect(() => {
    onOpenChange?.(!!context && !closing);
  }, [context, closing, onOpenChange]);

  useLayoutEffect(() => {
    if (!context || !menu.current) return;
    // A popover inside the originating modal stays above it and escapes clipping.
    if (!menu.current.matches(':popover-open')) menu.current.showPopover();
    const node = menu.current;
    const left = Math.max(8, Math.min(context.x, view.innerWidth - node.offsetWidth - 8));
    const top = Math.max(8, Math.min(context.y, view.innerHeight - node.offsetHeight - 8));
    node.style.left = `${left}px`;
    node.style.top = `${top}px`;
    node.style.transformOrigin = `${context.x - left}px ${context.y - top}px`;
    // Keep Escape/arrow keys available without highlighting an item on right-click.
    node.focus({ preventScroll: true });
    return () => {
      if (node.matches(':popover-open')) node.hidePopover();
    };
  }, [context, view]);

  useEffect(() => {
    if (!error) return;
    notice.current?.showPopover();
    const timer = setTimeout(() => setError(null), 4000);
    return () => clearTimeout(timer);
  }, [error]);

  const run = async (command: ChatEditCommand | 'selectAll') => {
    if (!context) return;
    context.restore();
    close();
    if (command === 'selectAll') {
      if (context.field) context.field.select();
      else {
        const range = ownerDocument.createRange();
        range.selectNodeContents(context.container);
        const selection = view.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
      return;
    }
    try {
      if (await edit(command)) return;
    } catch {
      /* Surface failures without discarding the draft or selection. */
    }
    setError({
      message: t('shortcutRetry', {
        modifier,
        value: { cut: 'X', copy: 'C', paste: 'V' }[command],
      }),
      portal: context.portal,
    });
  };

  return (
    <>
      {context &&
        createPortal(
          <div
            ref={menu}
            popover="manual"
            {...dropdownMenuPopover}
            className={clsx(styles.menu, appearance === 'chat' && styles.chat)}
            role="menu"
            aria-label={t('editMenu')}
            tabIndex={-1}
            style={{ left: context.x, top: context.y }}
            onMouseDown={(event) => event.preventDefault()}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === 'Escape' || event.key === 'Tab') {
                event.preventDefault();
                context.restore();
                close();
                return;
              }
              if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
                event.preventDefault();
                const items = [
                  ...menu.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
                ];
                const current = items.indexOf(ownerDocument.activeElement as HTMLButtonElement);
                const next =
                  event.key === 'Home'
                    ? 0
                    : event.key === 'End'
                      ? items.length - 1
                      : current < 0
                        ? event.key === 'ArrowDown'
                          ? 0
                          : items.length - 1
                        : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) %
                          items.length;
                items[next]?.focus();
              }
            }}
          >
            {context.file && previewLocalFile && (
              <button
                role="menuitem"
                type="button"
                onClick={() => {
                  context.restore();
                  // Use the same delivery version and fallback as the file's primary action.
                  context.file?.click();
                  close();
                }}
              >
                {t('previewFile')}
              </button>
            )}
            {context.copyPath && (
              <button
                role="menuitem"
                type="button"
                onClick={async () => {
                  context.restore();
                  close();
                  const message = await copyLocalFilePath(context.copyPath!);
                  setError({ message, portal: context.portal });
                }}
              >
                {t('copyFilePath')}
              </button>
            )}
            {context.editable && (
              <button
                role="menuitem"
                type="button"
                disabled={!context.selected}
                onClick={() => void run('cut')}
              >
                <span>{t('cut')}</span>
                <kbd>{modifier}X</kbd>
              </button>
            )}
            {(context.field || context.editable || context.selected) && (
              <button
                role="menuitem"
                type="button"
                disabled={!context.selected}
                onClick={() => void run('copy')}
              >
                <span>{t('copy')}</span>
                <kbd>{modifier}C</kbd>
              </button>
            )}
            {context.editable && (
              <button role="menuitem" type="button" onClick={() => void run('paste')}>
                <span>{t('paste')}</span>
                <kbd>{modifier}V</kbd>
              </button>
            )}
            {(context.field || context.editable) && (
              <>
                <div role="separator" />
                <button
                  role="menuitem"
                  type="button"
                  disabled={!context.canSelect}
                  onClick={() => void run('selectAll')}
                >
                  <span>{t('selectAll')}</span>
                  <kbd>{modifier}A</kbd>
                </button>
              </>
            )}
          </div>,
          context.portal,
        )}
      {error &&
        createPortal(
          <div
            ref={notice}
            popover="manual"
            className={clsx(styles.notice, appearance === 'chat' && styles.chat)}
            role="status"
          >
            {error.message}
          </div>,
          error.portal,
        )}
    </>
  );
}
