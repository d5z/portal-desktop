import { useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../../locales/common';
import { Icon } from '../../icons/icon';
import { ChatActionTooltip } from '../chat-action-tooltip';
import { CodeClipboard } from '../clipboard';
import { CopyMessage } from '../copy-message';
import { ConfirmationDialog } from '../confirmation-dialog';
import { MessageActionSlot } from '../message-action-slot';
import { ChatFeedback, ChatOverlayRoot } from '../chat-host';
import { Dialog } from '../dialog';

export function MarkdownTableScroll({ children, text }: { children: ReactNode; text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const expand = useRef<HTMLButtonElement>(null);
  const copy = useContext(CodeClipboard);
  const overlay = useContext(ChatOverlayRoot);
  const generated = useContext(MessageActionSlot)?.sent === false;
  const { accountId } = useContext(ChatFeedback);
  const preference = 'beings:skip-table-copy:v1:' + (accountId ?? 'local');
  const [pending, setPending] = useState<() => Promise<void>>();
  function requestCopy(performCopy: () => Promise<void>) {
    try {
      if (localStorage.getItem(preference) === '1') {
        void performCopy();
        return;
      }
    } catch {
      // Keep asking when preferences are unavailable.
    }
    setPending(() => performCopy);
  }
  const [overflow, setOverflow] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const viewport = ref.current!;
    const measure = () =>
      setOverflow(viewport.firstElementChild!.scrollWidth > viewport.clientWidth + 1);
    const resize = new ResizeObserver(measure);
    resize.observe(viewport);
    resize.observe(viewport.firstElementChild!);
    measure();
    return () => resize.disconnect();
  }, []);
  function closePreview() {
    setOpen(false);
    requestAnimationFrame(() => expand.current?.focus({ preventScroll: true }));
  }
  const scroller = (
    <div
      ref={ref}
      className="table-wrap"
      tabIndex={overflow ? 0 : undefined}
      role="region"
      aria-label={overflow ? t('horizontallyScrollableTable') : t('table')}
    >
      {children}
    </div>
  );
  if (
    typeof document === 'undefined' ||
    (document.documentElement.dataset.chatHost !== 'desktop' && !window.beings)
  )
    return scroller;
  return (
    <div className="markdown-table" data-copy-group>
      <div className="markdown-table-actions" data-markdown-copy="exclude">
        <CopyMessage
          appearance="chat"
          text={text}
          copy={copy}
          requestCopy={generated ? requestCopy : undefined}
          label={t('copyTable')}
        />
        {overflow && (
          <ChatActionTooltip content={t('expandTable')}>
            <button
              ref={expand}
              type="button"
              aria-label={t('expandTable')}
              aria-haspopup="dialog"
              aria-expanded={open}
              onClick={() => setOpen(true)}
            >
              <Icon name="lucide-maximize-2" />
            </button>
          </ChatActionTooltip>
        )}
      </div>
      {scroller}
      {pending &&
        createPortal(
          <ConfirmationDialog
            prompt={{
              title: t('confirmTableCopy'),
              message: t('tableCopyRisk'),
              detail: t('tableCopyResponsibility'),
              checkboxLabel: t('skipTableCopyPrompt'),
              buttons: [t('cancel'), t('copyTable')],
            }}
            onAnswer={({ response, checkboxChecked }) => {
              setPending(undefined);
              if (response !== 1) return;
              if (checkboxChecked) {
                try {
                  localStorage.setItem(preference, '1');
                } catch {
                  // A failed preference write must not prevent this confirmed copy.
                }
              }
              void pending();
            }}
          />,
          overlay ?? document.body,
        )}
      {open && (
        <Dialog
          className="markdown-table-preview"
          open
          onClose={closePreview}
          aria-label={t('tablePreview')}
        >
          <header>
            <strong>{t('tablePreview')}</strong>
            <button type="button" aria-label={t('closeTablePreview')} onClick={closePreview}>
              <Icon name="chat-close" />
            </button>
          </header>
          <div
            className="table-wrap"
            role="region"
            aria-label={t('horizontallyScrollableTable')}
            tabIndex={0}
          >
            {children}
          </div>
        </Dialog>
      )}
    </div>
  );
}
