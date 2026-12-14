import { memo, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { t } from '../locales/intelligent-ui';
import { t as commonText } from '../locales/common';
import { dropdownMenuPopover } from '../components/animate-ui/dropdown-menu-motion';
import { Icon } from '../icons/icon';
import { ErrorIndicator } from '../components/error-indicator';
import type { UIDocument } from './runtime';
import { UIStream } from './stream';
import { UIRuntime } from './document';
import type { UIActions } from './use-document-state';

export { UIRuntime };
export type { UIActions };

export const IntelligentUI = memo(function IntelligentUI({
  source,
  streaming = false,
  ...actions
}: UIActions & { source: string; streaming?: boolean }) {
  const parser = useRef(new UIStream());
  const [accepted, setAccepted] = useState<UIDocument | null>(null),
    [error, setError] = useState('');
  const [showSource, setShowSource] = useState(false),
    [expanded, setExpanded] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  // Coalesce token bursts without remounting the currently interactive tree.
  useEffect(() => {
    const update = () => {
      const result = parser.current.update(source, streaming);
      if (result.doc) setAccepted(result.doc);
      setError(result.error);
    };
    if (!streaming) {
      update();
      return;
    }
    const frame = requestAnimationFrame(update);
    return () => cancelAnimationFrame(frame);
  }, [source, streaming]);
  // Initial static rendering supports previews and non-browser tests.
  const initial = useRef<{ source: string; result: ReturnType<UIStream['update']> } | null>(null);
  if (!initial.current)
    initial.current = { source, result: parser.current.update(source, streaming) };
  const doc = accepted || initial.current.result.doc;
  const notice = error || (!accepted ? initial.current.result.error : '');
  const repair = actions.onRepair || actions.onContinue;
  useLayoutEffect(() => {
    const panel = dialog.current!;
    if (menu.current?.matches(':popover-open')) menu.current.hidePopover();
    if (expanded) {
      panel.showModal();
      panel.focus({ preventScroll: true });
    } else if (panel.open) panel.close();
  }, [expanded]);
  useEffect(() => {
    if (!menuOpen) return;
    const dismiss = () => {
      if (menu.current?.matches(':popover-open')) menu.current.hidePopover();
    };
    window.addEventListener('resize', dismiss);
    document.addEventListener('scroll', dismiss, true);
    return () => {
      window.removeEventListener('resize', dismiss);
      document.removeEventListener('scroll', dismiss, true);
    };
  }, [menuOpen]);
  return (
    <dialog
      ref={dialog}
      closedby="any"
      onPointerDownCapture={actions.onActivate}
      onFocusCapture={actions.onActivate}
      role={expanded ? 'dialog' : 'region'}
      className={`intelligent-ui${expanded ? ' iui-expanded' : ''}`}
      aria-label={expanded ? doc?.title || t('interactiveInterface') : 'Intelligent UI'}
      onClose={(event) => {
        if (event.target === event.currentTarget) setExpanded(false);
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        if (menu.current?.matches(':popover-open')) {
          event.preventDefault();
          event.stopPropagation();
          menu.current.hidePopover();
          more.current?.focus({ preventScroll: true });
        } else if (expanded) {
          event.stopPropagation();
        }
      }}
    >
      <header className="iui-toolbar">
        <span className="iui-status" role="status">
          {streaming && (
            <>
              <span className="iui-status-dot" />
              {t('generating')}
            </>
          )}
        </span>
        <div className="iui-toolbar-actions">
          {!showSource && actions.onEdit && (
            <button
              type="button"
              disabled={streaming || actions.submitDisabled}
              title={t('selectionHint')}
              onClick={() => {
                setExpanded(false);
                actions.onEdit?.();
              }}
            >
              {t('edit')}
            </button>
          )}
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-label={expanded ? t('collapseInterface') : t('expandInterface')}
          >
            {expanded ? commonText('collapse') : t('expand')}
          </button>
          <button
            ref={more}
            className="iui-menu-trigger"
            type="button"
            aria-label={t('moreInterfaceOptions')}
            popoverTarget={menuId}
            aria-expanded={menuOpen}
            onClick={(event) => {
              const popup = menu.current!;
              if (popup.matches(':popover-open')) return;
              event.preventDefault();
              popup.showPopover();
              const anchor = event.currentTarget.getBoundingClientRect();
              const gap = 4,
                edge = 8;
              const { offsetWidth: width, offsetHeight: height } = popup;
              const below = anchor.bottom + gap;
              const opensBelow = below + height <= innerHeight - edge;
              popup.style.left = `${Math.max(edge, Math.min(anchor.right - width, innerWidth - width - edge))}px`;
              popup.style.top = `${Math.max(edge, opensBelow ? below : anchor.top - gap - height)}px`;
              popup.style.transformOrigin = opensBelow ? 'top right' : 'bottom right';
              popup.querySelector('button')?.focus({ preventScroll: true });
            }}
          >
            <Icon name="chat-more" width="16" height="16" />
          </button>
          <div
            id={menuId}
            ref={menu}
            className="iui-menu-surface"
            popover="auto"
            {...dropdownMenuPopover}
            onToggle={(event) => {
              if (event.target === event.currentTarget) setMenuOpen(event.newState === 'open');
            }}
          >
            <button
              type="button"
              onClick={() => {
                menu.current?.hidePopover();
                setShowSource((value) => !value);
                more.current?.focus({ preventScroll: true });
              }}
            >
              {showSource ? t('backToPreview') : commonText('source')}
            </button>
          </div>
        </div>
      </header>
      <div className="iui-preview" hidden={showSource}>
        {!doc && streaming && (
          <p className="iui-notice" role="status">
            {t('receivingInterfaceDescription')}
          </p>
        )}
        {doc && (
          <UIRuntime
            doc={doc}
            {...actions}
            onEdit={
              actions.onEdit
                ? () => {
                    setExpanded(false);
                    actions.onEdit?.();
                  }
                : undefined
            }
            onContinue={
              actions.onContinue
                ? (text) => {
                    setExpanded(false);
                    actions.onContinue?.(text);
                  }
                : undefined
            }
            submitDisabled={streaming || actions.submitDisabled}
          />
        )}
      </div>
      {showSource && (
        <pre className="iui-source">
          <code>{source}</code>
        </pre>
      )}
      {notice && !streaming && (
        <div className="iui-feedback">
          <ErrorIndicator
            description={t('updateNotice', {
              notice,
              value: doc ? t('availableContentPreserved') : '',
            })}
            retry={
              repair && {
                label: t('askBeingToFix'),
                run: () => {
                  setExpanded(false);
                  repair(
                    t('repairInterface', {
                      value: doc?.title || t('interactiveInterface'),
                      notice,
                    }),
                  );
                },
              }
            }
          />
        </div>
      )}
    </dialog>
  );
});
