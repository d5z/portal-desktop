import { t } from '../locales/common';
import { useDisclosurePresence } from '../hooks/use-disclosure-presence';
import styles from './sbs-control.module.scss';
import { createPortal } from 'react-dom';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';

export function SbsControl({
  conversation,
  showStatus = false,
  readOnly = false,
  connection,
  known,
  enabled,
  origin,
  phase,
  showContent,
  allScenes,
  visibilityReady = true,
  unavailable = false,
  onVisibility,
  onToggle,
  name,
}: {
  conversation?: { phase: string; label?: string };
  showStatus?: boolean;
  readOnly?: boolean;
  connection?: string;
  name?: string;
  known: boolean;
  enabled: boolean;
  origin?: string;
  phase?: string;
  showContent: boolean;
  allScenes: boolean;
  visibilityReady?: boolean;
  unavailable?: boolean;
  onVisibility: (show: boolean) => void;
  onToggle: () => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null),
    panel = useRef<HTMLDivElement>(null),
    id = useId();
  const [open, setOpen] = useState(false),
    [position, setPosition] = useState({ top: 0, left: 0 });
  const present = useDisclosurePresence(open);
  const idle = known && !origin;
  const status = origin
    ? phase === 'working'
      ? t('runningTool')
      : phase === 'replying'
        ? t('preparingReply')
        : phase === 'thinking'
          ? t('thinking')
          : t('runningCallback')
    : unavailable
      ? t('automaticWakeSettingsUnavailable')
      : !known
        ? t('syncingSbsStatus')
        : enabled
          ? t('sbsOnStandby')
          : t('sbsOff');
  // The disclosure always reports autonomous wake. Its trigger reflects the current conversation.
  const activity = conversation?.phase;
  const current = activity && activity !== 'idle' ? activity : undefined;
  const displayPhase = current ?? (origin ? phase : undefined);
  const caption = current
    ? (conversation?.label ?? connection)
    : origin
      ? status
      : conversation?.label;
  const persistent =
    displayPhase === 'waiting' || displayPhase === 'error' || displayPhase === 'offline';
  const [revealed, setRevealed] = useState(false);
  useEffect(() => {
    setRevealed(showStatus && !!caption);
    if (!showStatus || !caption || persistent) return;
    const timer = window.setTimeout(() => setRevealed(false), 2600);
    return () => window.clearTimeout(timer);
  }, [showStatus, caption, persistent]);
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(320, window.innerWidth - 24);
      const height = panel.current?.offsetHeight || 280;
      setPosition({
        left: Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12)),
        top: Math.max(12, Math.min(rect.bottom + 10, window.innerHeight - height - 12)),
      });
    };
    place();
    panel.current?.focus();
    const observer = new ResizeObserver(place);
    if (panel.current) observer.observe(panel.current);
    if (trigger.current) observer.observe(trigger.current);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (
        !trigger.current?.contains(event.target as Node) &&
        !panel.current?.contains(event.target as Node)
      )
        setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        trigger.current?.focus();
        event.stopPropagation();
      }
    };
    const blur = () => setOpen(false);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    document.addEventListener('focusin', outside);
    window.addEventListener('blur', blur);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
      document.removeEventListener('focusin', outside);
      window.removeEventListener('blur', blur);
    };
  }, [open]);
  const identity = name ? (
    <>
      <span className={styles.identityName}>
        <span
          className={styles.dot}
          data-enabled={known && enabled}
          data-active={activity ? activity === 'thinking' || activity === 'working' : !!origin}
          aria-hidden="true"
        />
        <span id="conversation-name" className={styles.name}>
          {name}
        </span>
      </span>
      <span
        className={styles.inlineStatus}
        data-visible={showStatus && revealed}
        role="status"
        aria-live="polite"
        aria-hidden={!showStatus}
      >
        <span>{caption}</span>
      </span>
    </>
  ) : (
    <span
      className={styles.dot}
      data-enabled={known && enabled}
      data-active={!!origin}
      aria-hidden="true"
    />
  );
  if (readOnly)
    return (
      <div className={styles.root}>
        <span
          className={`${styles.trigger} ${styles.identity}`}
          data-phase={activity}
          aria-disabled="true"
        >
          {identity}
        </span>
      </div>
    );
  return (
    <div className={styles.root}>
      <button
        ref={trigger}
        type="button"
        className={`${styles.trigger}${name ? ` ${styles.identity}` : ''}`}
        data-idle={idle}
        data-phase={activity}
        aria-label={t('sbsStatusAndDisplay')}
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={showStatus && revealed ? '' : caption || status}
        onClick={() => setOpen((value) => !value)}
      >
        {identity}
      </button>
      {!name && origin && (
        <span className={styles.active} role="status" aria-live="polite">
          <span>{origin === 'callback' ? t('sbsCallback') : t('sbsActivity')}</span>
          {status}
        </span>
      )}
      {present &&
        createPortal(
          <div
            ref={panel}
            id={id}
            className={styles.panel}
            data-open={open}
            inert={!open}
            aria-hidden={!open}
            role="dialog"
            aria-labelledby={id + '-title'}
            tabIndex={-1}
            style={position}
            onBlur={(event) => {
              if (
                !event.currentTarget.contains(event.relatedTarget) &&
                !trigger.current?.contains(event.relatedTarget)
              )
                setOpen(false);
            }}
          >
            <div className={styles.heading}>
              <strong id={id + '-title'}>{t('autonomousSbsActivity')}</strong>
              <button type="button" aria-label={t('closeSbsSettings')} onClick={close}>
                ×
              </button>
            </div>
            <div className={styles.status} data-active={!!origin}>
              <span
                className={styles.dot}
                data-enabled={known && enabled}
                data-active={!!origin}
                aria-hidden="true"
              />
              <div>
                <strong role="status">{status}</strong>
                <small>
                  {origin
                    ? origin === 'callback'
                      ? t('processingAutonomousCallback')
                      : t('processingAutonomousActivity')
                    : t('runStatusLocation')}
                </small>
              </div>
            </div>
            <label className={styles.option}>
              <span>
                {t('showSbsMessageText')}
                <small>{t('currentConversationOnly')}</small>
              </span>
              <input
                type="checkbox"
                role="switch"
                checked={allScenes || showContent}
                disabled={!visibilityReady || allScenes}
                onChange={(event) => onVisibility(event.target.checked)}
              />
            </label>
            {allScenes && <p className={styles.note}>{t('allConversationsSbs')}</p>}
            <label className={styles.option}>
              <span>
                {t('automaticWake')}
                <small>{t('sbsTaskHelp')}</small>
              </span>
              <input
                type="checkbox"
                role="switch"
                checked={enabled}
                disabled={!known}
                onChange={onToggle}
              />
            </label>
          </div>,
          document.body,
        )}
    </div>
  );
}
