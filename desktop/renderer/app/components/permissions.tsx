import { dropdownMenuPopover } from '../../shared/components/animate-ui/dropdown-menu-motion';
import styles from './permissions.module.scss';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Dialog } from '../../shared/components/dialog';
import { PermissionIcon } from '../../shared/icons/permission';
import { permissionChoices } from '../../shared/lib/permissions';
import type { AppModel } from '../models/app';
import type { PermissionMode, ToolApprovalView } from '../../../shared/security';

export function PermissionSettings({ app }: { app: AppModel }) {
  const menu = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mode = app.snapshot?.settings.permissionMode ?? 'supervised';
  useLayoutEffect(() => {
    const element = menu.current!;
    if (!app.permissionSettingsOpen) { if (element.matches(':popover-open')) element.hidePopover(); return; }
    setError('');
    element.showPopover();
    const position = () => {
      const anchor = app.permissionAnchor ?? { left: 80, top: innerHeight - 100, bottom: innerHeight - 68 };
      const { offsetWidth: width, offsetHeight: height } = element;
      const left = Math.max(8, Math.min(anchor.left, innerWidth - width - 8));
      const top = anchor.top - height - 8 >= 8 ? anchor.top - height - 8
        : Math.max(8, Math.min(anchor.bottom + 8, innerHeight - height - 8));
      element.style.left = `${left}px`; element.style.top = `${top}px`;
      element.style.transformOrigin = `${anchor.left - left}px ${top < anchor.top ? "bottom" : "top"}`;
    };
    position();
    const observer = new ResizeObserver(position); observer.observe(element);
    element.querySelector<HTMLButtonElement>('[aria-checked=true]')?.focus();
    const resized = () => app.closePermissionSettings();
    window.addEventListener('resize', resized);
    return () => { observer.disconnect(); window.removeEventListener('resize', resized); };
  }, [app, app.permissionSettingsOpen, app.permissionAnchor]);
  const apply = async (nextMode: PermissionMode) => {
    if (!app.snapshot || busy) return;
    if (nextMode === mode) { app.closePermissionSettings(); return; }
    setBusy(true); setError('');
    try { app.applySnapshot(await app.api.save({ ...app.snapshot.settings, permissionMode: nextMode })); app.closePermissionSettings(); }
    catch (e) { setError(e instanceof Error ? e.message : '无法应用权限设置'); }
    finally { setBusy(false); }
  };
  return <div ref={menu} popover="auto" {...dropdownMenuPopover} role="menu" aria-label="电脑操作权限" aria-busy={busy} className={styles.menu}
    onToggle={event => { if (event.newState === 'closed' && app.permissionSettingsOpen) app.closePermissionSettings(); }}
    onKeyDown={event => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
      if (!items.length) return;
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
      items[next].focus();
    }}>
    <div className={styles.heading}>在此电脑上运行</div>
    {permissionChoices.map(choice => <button key={choice.value} type="button" role="menuitemradio" aria-checked={choice.value === mode}
      tabIndex={choice.value === mode ? 0 : -1} data-mode={choice.value} disabled={busy || !app.snapshot?.settings.hasToken} onClick={() => void apply(choice.value)}>
      <PermissionIcon mode={choice.value}/><span className={styles.copy}><strong>{choice.title}</strong><small>{choice.detail}</small></span>
    </button>)}
    <div className={styles.menuNote} role="status">{busy ? '正在切换…' : '切换会重启运行时，中断当前本机任务'}</div>
    {error && <p role="alert" className={styles.menuError}>{error}</p>}
  </div>;
}

export function ToolApprovalDialog({ app }: { app: AppModel }) {
  const [request, setRequest] = useState<ToolApprovalView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const answering = useRef<string | null>(null);
  const requestId = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (request) document.getElementById('tool-approval-dialog')?.focus({ preventScroll: true });
  }, [request?.id]);
  useEffect(() => {
    let active = true, changed = false;
    const off = app.api.onToolApproval?.(value => { changed = true; requestId.current = value?.id ?? null; setRequest(value); setBusy(false); setError(''); });
    void app.api.toolApprovalPending?.().then(value => { if (active && !changed) { requestId.current = value?.id ?? null; setRequest(value); } }).catch(() => {});
    return () => { active = false; off?.(); };
  }, [app]);
  async function answer(allowed: boolean) {
    if (!request || busy || answering.current === request.id) return false;
    const id = request.id;
    answering.current = id;
    setBusy(true);
    try { if (!app.api.answerToolApproval) throw new Error('客户端审批通道不可用'); await app.api.answerToolApproval(id, allowed); setRequest(current => current?.id === id ? null : current); return true; }
    catch (e) { if (requestId.current === id) setError(e instanceof Error ? e.message : '审批失败'); return false; }
    finally { if (answering.current === id) answering.current = null; if (!requestId.current || requestId.current === id) setBusy(false); }
  }
  return <Dialog id="tool-approval-dialog" open={Boolean(request)} busy={busy} onClose={() => void answer(false)} className={styles.dialog} aria-labelledby="tool-approval-title">
    <header className={styles.header}><span className={styles.headerIcon}><PermissionIcon/></span><div><h2 id="tool-approval-title">此操作需要你的允许</h2><p>{request?.title} · {request?.scope === 'turn' ? '授权有效期为当前执行轮次' : '仅对当前这一次调用生效'}</p></div></header>
    <div className={styles.body}><strong className={styles.action}>{request?.message}</strong><pre className={styles.request}>{request?.detail}</pre>
      <p className={styles.note}>关闭即拒绝 · 1 分钟后自动过期 · 不会记住此授权</p>{error && <p role="alert" className="form-error">{error}</p>}</div>
    <footer className={styles.footer}><button type="button" className={styles.manage} disabled={busy} onClick={() => { void answer(false).then(answered => { if (answered) app.openPermissionSettings(); }); }}>调整权限…</button><button type="button" onClick={() => void answer(false)} disabled={busy}>拒绝</button><button type="button" className="primary" onClick={() => void answer(true)} disabled={busy}>{request?.scope === 'turn' ? '允许本轮' : '允许这一次'}</button></footer>
  </Dialog>;
}
