import { t } from '../../locales/preview';
import { t as commonText } from '../../shared/locales/common';
import { FileName } from '../../shared/components/file-name';
import { FileTypeIcon } from '../../shared/components/file-type-icon';
import { SegmentedTabs } from '../../shared/components/segmented-tabs';
import { WorkspaceDrawer } from '../../shared/components/workspace-drawer';
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { IconButton } from '../../shared/components/icon-button';
import { Icon } from '../../shared/icons/icon';
import { PanelResizeHandle, usePanelWidth } from '../../shared/components/panel-resize';

/** One right-hand preview surface for local files, attachments and Home files. */
export function FilePreviewPanel({
  name,
  path,
  onClose,
  actions,
  children,
  portal = false,
  openerPort,
  openerElement,
}: {
  name: string;
  path?: string;
  onClose: () => void;
  actions?: ReactNode;
  children: ReactNode;
  portal?: boolean | HTMLDialogElement;
  openerPort?: MessagePort;
  openerElement?: HTMLElement | null;
}) {
  const dialog = typeof portal === 'boolean' ? null : portal;
  const panel = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [width, setWidth] = usePanelWidth('file-preview', 640);
  const [maximized, setMaximized] = useState(false);
  useLayoutEffect(() => {
    const opener = openerElement ?? (document.activeElement as HTMLElement | null);
    const current = panel.current;
    if (dialog || openerPort || openerElement || opener?.matches('iframe#chat-frame'))
      current?.focus({ preventScroll: true });
    const keyboard = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (
        dialog ? !dialog.contains(document.activeElement) : document.querySelector('dialog[open]')
      )
        return;
      if (dialog) event.preventDefault();
      event.stopImmediatePropagation();
      close.current();
    };
    window.addEventListener('keydown', keyboard, true);
    return () => {
      window.removeEventListener('keydown', keyboard, true);
      requestAnimationFrame(() => {
        const active = document.activeElement;
        if (
          !document.querySelector('.client-file-viewer[data-open="true"]') &&
          (active === document.body || active === opener)
        ) {
          if (openerPort) openerPort.postMessage(null);
          else if (opener?.isConnected) opener.focus({ preventScroll: true });
        }
        openerPort?.close();
      });
    };
  }, [dialog, openerElement, openerPort]);
  const content = (
    <WorkspaceDrawer
      data-chat-preview=""
      ref={panel}
      onReplace={onClose}
      tabIndex={-1}
      style={{ '--file-preview-width': `${width}px` } as CSSProperties}
      className={`client-file-viewer file-preview-panel${maximized ? ' maximized' : ''}`}
      aria-label={t('filePreviewName', { name })}
    >
      <PanelResizeHandle
        panel={panel}
        label={t('resizeAttachmentPreview')}
        width={width}
        onResize={setWidth}
        initial={640}
        min={280}
        max={1200}
        reserve={280}
        disabled={maximized}
      />
      <header className="file-preview-toolbar">
        <FileTypeIcon path={name} compact />
        <FileName name={name} title={path || name} />
        {actions}
        <IconButton
          className="file-preview-layout-toggle"
          label={maximized ? t('restoreChat') : t('expandAll')}
          aria-pressed={maximized}
          onClick={() => setMaximized((value) => !value)}
        >
          <Icon
            name={maximized ? 'panel-expand' : 'expand'}
            width="18"
            height="18"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
          />
        </IconButton>
        <IconButton className="file-preview-icon" label={t('closeFilePreview')} onClick={onClose}>
          <Icon
            name="close"
            width="18"
            height="18"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          />
        </IconButton>
      </header>
      {children}
    </WorkspaceDrawer>
  );
  return portal
    ? createPortal(content, dialog || document.querySelector('.workspace-body') || document.body)
    : content;
}

export function FilePreviewModes({
  extension,
  source,
  onChange,
}: {
  extension: string;
  source: boolean;
  onChange: (source: boolean) => void;
}) {
  if (!['html', 'htm', 'md', 'markdown', 'csv', 'json'].includes(extension)) return null;
  return (
    <SegmentedTabs
      choice
      className="file-preview-modes"
      label={t('fileView')}
      value={source ? 'source' : 'preview'}
      options={[
        { value: 'preview', label: commonText('preview') },
        { value: 'source', label: commonText('source') },
      ]}
      onChange={(value) => onChange(value === 'source')}
    />
  );
}
