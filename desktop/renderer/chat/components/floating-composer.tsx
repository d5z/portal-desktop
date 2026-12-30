import { t as activityText } from '../../shared/locales/activity';
import { t } from '../../locales/chat';
import { t as commonText } from '../../shared/locales/common';
import type { ChatState } from '../models/chat';
import { inCurrentScene } from '../models/scenes';
import { splitSchedulingHint } from '../models/scheduling';
import { originalMessageText } from './message-content';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import useMemoizedFn from 'ahooks/es/useMemoizedFn';
import { Icon } from '../../shared/icons/icon';
import { displayReasoning } from '../../shared/models/chat-activity';
import { Markdown } from '../../shared/components/markdown';
import type { FloatingComposerPlacement } from '../../../shared/host/window';
import type { ChatBridge } from '../services/bridge';

export function useFloatingComposer(bridge: ChatBridge) {
  const [popup, setPopup] = useState<Window | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [placement, setPlacement] = useState<FloatingComposerPlacement>({
    growUp: true,
    growLeft: true,
    glass: false,
  });
  const active = useRef<Window | null>(null);

  const close = () => {
    const child = active.current;
    active.current = null;
    child?.close();
    setPopup(null);
    setExpanded(false);
  };

  useEffect(
    () => () => {
      active.current?.close();
      active.current = null;
    },
    [],
  );

  const connect = useMemoizedFn((name: string | null) => {
    if (!name) {
      close();
      return;
    }
    if (active.current && !active.current.closed) return;
    const child = window.open('about:blank', name, 'popup');
    if (!child) {
      bridge.send({ type: 'beings:floating-composer-failed' });
      return;
    }
    active.current = child;
    const doc = child.document;
    // The initial about:blank popup is in quirks mode, where minified CSS
    // class names that differ only by case can match the same element.
    doc.open();
    doc.write('<!doctype html><html><head></head><body></body></html>');
    doc.close();
    doc.body.classList.add('floating-composer-window');
    for (const style of document.querySelectorAll<HTMLLinkElement | HTMLStyleElement>(
      'link[rel="stylesheet"], style',
    )) {
      const copy = doc.importNode(style, true);
      if (style.tagName === 'LINK')
        (copy as HTMLLinkElement).href = (style as HTMLLinkElement).href.replace(
          '/desktop-chat.css',
          '/chat.css',
        );
      doc.head.append(copy);
    }
    const syncTheme = () => {
      doc.title = t('portalDesktopFloatingComposer');
      for (const attr of document.documentElement.attributes) {
        if (!attr.name.startsWith('data-') && !['style', 'lang'].includes(attr.name)) continue;
        doc.documentElement.setAttribute(attr.name, attr.value);
      }
      for (const attr of Array.from(doc.documentElement.attributes)) {
        if (!document.documentElement.hasAttribute(attr.name))
          doc.documentElement.removeAttribute(attr.name);
      }
    };
    syncTheme();
    const theme = new MutationObserver(syncTheme);
    theme.observe(document.documentElement, { attributes: true });
    child.addEventListener(
      'pagehide',
      () => {
        theme.disconnect();
        if (active.current !== child) return;
        active.current = null;
        setPopup(null);
        setExpanded(false);
      },
      { once: true },
    );
    setPopup(child);
  });

  const live = popup && !popup.closed ? popup : null;
  return {
    popup: live,
    expanded: Boolean(live && expanded),
    setExpanded,
    connect,
    placement,
    setPlacement,
  };
}

export type FloatingActivity = {
  status: string;
  phase: 'idle' | 'running' | 'completed' | 'failed' | 'stopped';
  steps: {
    id: string;
    kind: 'prompt' | 'thought' | 'tool' | 'reply';
    title: string;
    text: string;
    status?: string;
  }[];
};

export function FloatingComposer({
  popup,
  expanded,
  setExpanded,
  hasDraft,
  acceptedSend,
  placement,
  notice,
  activity,
  onLayout,
  onFocusWindow,
  onMoveWindow,
  children,
}: {
  popup: Window;
  expanded: boolean;
  setExpanded(open: boolean): void;
  placement: FloatingComposerPlacement;
  hasDraft: boolean;
  acceptedSend: number;
  notice?: string;
  activity: FloatingActivity;
  onLayout(expanded: boolean, height: number): void;
  onFocusWindow(): void;
  onMoveWindow(dx: number, dy: number): void;
  children?: ReactNode;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const restoreFocus = useRef(false);
  const lastAcceptedSend = useRef(acceptedSend);
  const [activityOpen, setActivityOpen] = useState(false);
  const [closingInput, setClosingInput] = useState(false);
  const [closingActivity, setClosingActivity] = useState(false);
  const [reviewedStep, setReviewedStep] = useState<string>();
  const reading = useRef<HTMLDivElement>(null);
  const followingScroll = useRef(true);
  const running = activity.phase === 'running';
  const lastIndex = activity.steps.length - 1;
  const reviewedIndex = activity.steps.findIndex((step) => step.id === reviewedStep);
  const stepIndex = reviewedIndex < 0 ? lastIndex : reviewedIndex;
  const step = activity.steps[stepIndex];
  const stepText = step?.kind === 'thought' ? displayReasoning(step.text) : step?.text;
  const finalStep =
    !running && activity.steps[lastIndex]?.kind === 'reply'
      ? activity.steps[lastIndex].id
      : undefined;
  const autoReadReply = useRef(finalStep);
  useLayoutEffect(() => {
    if (!running) return;
    setReviewedStep(undefined);
    setClosingActivity(false);
    setActivityOpen(true);
  }, [running]);
  useLayoutEffect(() => {
    if (finalStep) setReviewedStep(undefined);
  }, [finalStep]);
  useLayoutEffect(() => {
    followingScroll.current = true;
    if (reading.current) reading.current.scrollTop = 0;
  }, [activityOpen, step?.id]);
  const stepId = step?.id,
    stepKind = step?.kind;
  useEffect(() => {
    const content = reading.current;
    if (!activityOpen || !content || !stepId || stepIndex !== lastIndex || !followingScroll.current)
      return;
    if (running) {
      if (stepKind !== 'prompt') content.scrollTop = content.scrollHeight;
      return;
    }
    if (stepId !== finalStep || autoReadReply.current === finalStep) return;
    const timer = popup.setTimeout(() => {
      autoReadReply.current = finalStep;
      if (followingScroll.current)
        content.scrollTo({
          top: content.scrollHeight,
          behavior: popup.matchMedia('(prefers-reduced-motion: reduce)').matches
            ? 'instant'
            : 'smooth',
        });
    }, 320);
    return () => popup.clearTimeout(timer);
  }, [activityOpen, finalStep, lastIndex, popup, running, stepId, stepKind, stepText, stepIndex]);
  const stopAutoScroll = () => {
    followingScroll.current = false;
    const content = reading.current;
    if (content) content.scrollTo({ top: content.scrollTop, behavior: 'instant' });
  };
  const collapseInput = useMemoizedFn(() => {
    if (!expanded || closingInput) return;
    if (popup.matchMedia('(prefers-reduced-motion: reduce)').matches) setExpanded(false);
    else setClosingInput(true);
  });
  useLayoutEffect(() => {
    if (acceptedSend !== lastAcceptedSend.current && !hasDraft) collapseInput();
    lastAcceptedSend.current = acceptedSend;
    if (!expanded) setClosingInput(false);
  }, [acceptedSend, expanded, hasDraft, collapseInput]);
  useEffect(() => {
    if (!expanded || hasDraft) return;
    const fileInput = popup.document.querySelector('#file-input');
    let pickingFile = false;
    const startPicking = () => {
      pickingFile = true;
    };
    const finishPicking = () => {
      pickingFile = false;
    };
    const collapseEmptyInput = () => {
      if (!pickingFile && !popup.document.querySelector(':popover-open, dialog[open]'))
        collapseInput();
    };
    fileInput?.addEventListener('click', startPicking);
    fileInput?.addEventListener('change', finishPicking);
    fileInput?.addEventListener('cancel', finishPicking);
    popup.addEventListener('blur', collapseEmptyInput);
    return () => {
      popup.removeEventListener('blur', collapseEmptyInput);
      fileInput?.removeEventListener('click', startPicking);
      fileInput?.removeEventListener('change', finishPicking);
      fileInput?.removeEventListener('cancel', finishPicking);
    };
  }, [popup, expanded, hasDraft, collapseInput]);
  const toggleActivity = () => {
    if (!activityOpen || popup.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setClosingActivity(false);
      setActivityOpen(!activityOpen);
    } else setClosingActivity(!closingActivity);
  };
  const panelOpen = expanded || activityOpen;
  const { growUp, growLeft, glass } = placement;
  useLayoutEffect(() => {
    const { dataset } = popup.document.body;
    dataset.floatingGrowUp = String(growUp);
    dataset.floatingGrowLeft = String(growLeft);
    dataset.floatingGlass = String(glass);
  }, [popup, growUp, growLeft, glass]);

  useLayoutEffect(() => {
    const node = surface.current;
    if (!node) return;
    let frame = 0;
    let previous = 0;
    const dock = node.querySelector('.floating-composer-dock')!;
    const overlays =
      '.composer-slash-menu, .composer-queue-tip, [role="menu"]:popover-open:not(.composer-add-menu)';
    const layout = () => {
      const dockBounds = dock.getBoundingClientRect();
      const screen = popup.screen as Screen & { availTop: number };
      const activityRoom = growUp
        ? popup.screenY + dockBounds.top - screen.availTop
        : screen.availTop + screen.availHeight - popup.screenY - dockBounds.bottom;
      node.style.setProperty(
        '--floating-activity-room',
        `${Math.max(0, Math.floor(activityRoom - 8))}px`,
      );
      const bounds = node.getBoundingClientRect();
      const overflow = panelOpen
        ? Math.max(
            0,
            ...Array.from(popup.document.querySelectorAll(overlays), (element) => {
              const rect = element.getBoundingClientRect();
              return growUp ? bounds.top - rect.top + 8 : rect.bottom - bounds.bottom + 8;
            }),
          )
        : 0;
      // The add menu is anchored to the dock. Reserve its full height through
      // the exit transition, independent of its opacity or animated bounds.
      const menuHeight = node.querySelector<HTMLElement>('.composer-add-menu')?.offsetHeight ?? 0;
      const menuSpace = menuHeight ? dock.clientHeight + menuHeight + 18 : 0;
      const height = Math.ceil(
        Math.max(
          node.offsetHeight + overflow,
          menuSpace,
          popup.document.querySelector('dialog[open]') ? 380 : 0,
        ),
      );
      if (height !== previous) {
        previous = height;
        onLayout(panelOpen, height);
      }
    };
    const schedule = () => {
      popup.cancelAnimationFrame(frame);
      frame = popup.requestAnimationFrame(layout);
    };
    const resize = new ResizeObserver(schedule);
    resize.observe(node);
    const mutation = new MutationObserver(schedule);
    mutation.observe(popup.document.body, { childList: true, subtree: true });
    popup.document.addEventListener('toggle', schedule, true);
    popup.document.addEventListener('transitionend', schedule, true);
    popup.addEventListener('resize', schedule);
    layout();
    return () => {
      popup.cancelAnimationFrame(frame);
      resize.disconnect();
      mutation.disconnect();
      popup.document.removeEventListener('toggle', schedule, true);
      popup.document.removeEventListener('transitionend', schedule, true);
      popup.removeEventListener('resize', schedule);
    };
  }, [popup, panelOpen, growUp, growLeft, onLayout]);

  useLayoutEffect(() => {
    if (!expanded && restoreFocus.current && popup.document.hasFocus())
      launcher.current?.focus({ preventScroll: true });
    restoreFocus.current = expanded;
  }, [expanded, popup]);

  return createPortal(
    <div
      id="app"
      className="floating-composer"
      ref={surface}
      data-expanded={panelOpen}
      data-activity-phase={activity.phase}
      onKeyDown={(event) => {
        if (
          event.key !== 'Escape' ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.keyCode === 229
        )
          return;
        if (popup.document.querySelector(':popover-open, dialog[open]') || !expanded) return;
        event.stopPropagation();
        collapseInput();
      }}
    >
      <div
        className="floating-composer-dock"
        data-input-open={expanded || undefined}
        data-input-closing={closingInput || undefined}
      >
        <header
          className="floating-composer-header"
          hidden={expanded}
          onPointerDown={(event) => {
            if (event.button !== 0 || (event.target as Element).closest('button')) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = {
              id: event.pointerId,
              x: Math.round(event.screenX),
              y: Math.round(event.screenY),
            };
          }}
          onPointerMove={(event) => {
            const start = drag.current;
            if (!start || start.id !== event.pointerId) return;
            const x = Math.round(event.screenX);
            const y = Math.round(event.screenY);
            const dx = x - start.x;
            const dy = y - start.y;
            if (dx || dy) onMoveWindow(dx, dy);
            start.x = x;
            start.y = y;
          }}
          onLostPointerCapture={() => {
            drag.current = null;
          }}
        >
          <button
            ref={launcher}
            type="button"
            aria-label={t('expandFloatingComposer')}
            title={t('writeAMessage')}
            aria-expanded={expanded}
            aria-controls="floating-composer-input-area"
            onClick={() => {
              onFocusWindow();
              setExpanded(true);
            }}
          >
            <Icon name="chat-edit" width={16} height={16} />
          </button>
          <button
            type="button"
            aria-label={t('conversationDetails')}
            title={activityOpen ? t('collapseConversationDetails') : t('viewConversationDetails')}
            aria-expanded={activityOpen}
            aria-controls="floating-composer-activity"
            onClick={toggleActivity}
          >
            <span className="floating-composer-activity-icon">
              <Icon
                name={activityOpen ? 'chat-chevron-down' : 'chat-history'}
                width={16}
                height={16}
                fill="none"
                stroke="currentColor"
                strokeWidth={1.65}
                strokeLinecap="round"
              />
              {running && !activityOpen && (
                <span className="floating-composer-dot" aria-hidden="true" />
              )}
            </span>
          </button>
        </header>
        <div
          id="floating-composer-input-area"
          className="floating-composer-input-section"
          hidden={!expanded}
          data-closing={(expanded && closingInput) || undefined}
          onAnimationEnd={(event) => {
            if (event.target !== event.currentTarget || !closingInput) return;
            setClosingInput(false);
            setExpanded(false);
          }}
        >
          {expanded && (
            <>
              {notice && (
                <p className="floating-composer-notice" role="status">
                  {notice}
                </p>
              )}
              {children}
            </>
          )}
        </div>
      </div>
      <section
        id="floating-composer-activity"
        className="floating-composer-activity"
        aria-label={t('conversationDetails')}
        hidden={!activityOpen}
        data-closing={closingActivity || undefined}
        onAnimationEnd={(event) => {
          if (event.target !== event.currentTarget || !closingActivity) return;
          setClosingActivity(false);
          setActivityOpen(false);
        }}
      >
        {activityOpen && (
          <>
            <div className="floating-composer-activity-heading">
              <strong>{t('conversationDetails')}</strong>
              <span className="floating-composer-status" data-phase={activity.phase} role="status">
                {running && <Icon name="chat-busy" width={14} height={14} />}
                {activity.phase === 'completed' && (
                  <Icon name="chat-check" width={14} height={14} />
                )}
                {activity.phase === 'failed' && <Icon name="chat-error" width={14} height={14} />}
                {activity.status}
              </span>
              {expanded && (
                <button
                  className="floating-composer-activity-close"
                  type="button"
                  aria-label={t('collapseConversationDetails')}
                  title={t('collapseConversationDetails')}
                  onClick={toggleActivity}
                >
                  <Icon name="chat-chevron-down" width={15} height={15} />
                </button>
              )}
            </div>
            <div className="floating-composer-step">
              <span>
                {step?.title ?? (running ? t('waitingForProgress') : t('noConversationsYet'))}
              </span>
              {step?.status && <small>{step.status}</small>}
              {lastIndex > 0 && (
                <div
                  className="floating-composer-step-nav"
                  role="group"
                  aria-label={t('conversationTimeline')}
                >
                  <button
                    type="button"
                    aria-label={t('previousStep')}
                    title={t('previousStep')}
                    disabled={stepIndex === 0}
                    onClick={() => setReviewedStep(activity.steps[stepIndex - 1].id)}
                  >
                    <Icon
                      name="chevron-left-20"
                      width={16}
                      height={16}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={1.5}
                    />
                  </button>
                  <span>
                    {stepIndex + 1} / {lastIndex + 1}
                  </span>
                  <button
                    type="button"
                    aria-label={t('nextStep')}
                    title={t('nextStep')}
                    disabled={stepIndex === lastIndex}
                    onClick={() =>
                      setReviewedStep(
                        stepIndex + 1 === lastIndex ? undefined : activity.steps[stepIndex + 1].id,
                      )
                    }
                  >
                    <Icon
                      name="chevron-right-20"
                      width={16}
                      height={16}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={1.5}
                    />
                  </button>
                </div>
              )}
            </div>
            <div
              className="floating-composer-reading"
              ref={reading}
              tabIndex={0}
              role="region"
              aria-label={step?.title || t('conversationContent')}
              onWheel={stopAutoScroll}
              onPointerDown={stopAutoScroll}
              onKeyDown={stopAutoScroll}
            >
              {step?.kind === 'reply' ? (
                <Markdown content={step.text} previewMarkdownCode={false} />
              ) : (
                <div className="floating-composer-step-text">
                  {stepText ??
                    (running ? t('waitingForFirstUpdate') : t('progressAndRepliesWillAppearHere'))}
                </div>
              )}
            </div>
          </>
        )}
      </section>
    </div>,
    popup.document.body,
  );
}

export function summarizeFloatingTurn(state: ChatState): FloatingActivity {
  const items = state.items.filter((item) => inCurrentScene(item, state.currentScene));
  const submitted = items.findLastIndex(
    (item) => item.kind === 'message' && item.role === 'user' && !item.queued,
  );
  const turn = submitted >= 0 ? items.slice(submitted) : items;
  const prompt = items[submitted];
  const reply = turn.findLast(
    (item) => item.kind === 'message' && item.role === 'being' && !item.interim && item.text.trim(),
  );
  const run = turn.findLast((item) => item.kind === 'run');
  const running = state.streaming || state.thinking || state.attachmentPending;
  const phase =
    running || state.stopping
      ? 'running'
      : run?.outcome === 'error' || run?.outcome === 'timeout'
        ? 'failed'
        : run?.outcome === 'stopped'
          ? 'stopped'
          : reply || run?.end
            ? 'completed'
            : 'idle';
  const status = state.stopping
    ? t('stopping')
    : state.attachmentPending
      ? t('processingAttachments')
      : phase === 'running'
        ? activityText('inProgress')
        : phase === 'failed'
          ? activityText('runFailed')
          : phase === 'stopped'
            ? activityText('stopped')
            : phase === 'completed'
              ? commonText('completed')
              : t('ready');
  const steps: FloatingActivity['steps'] = [];
  if (prompt?.kind === 'message') {
    steps.push({
      id: prompt.id,
      kind: 'prompt',
      title: t('yourMessage'),
      text: originalMessageText(prompt) || t('attachmentMessage'),
    });
  }
  for (const item of turn) {
    if (item.kind !== 'run') continue;
    item.entries.forEach((entry, index) => {
      const id = `${item.id}:${entry.id ?? `${entry.ts ?? ''}:${index}`}`;
      if (entry.type === 'think') {
        const text = entry.text || entry.preview;
        if (text?.trim())
          steps.push({ id, kind: 'thought', title: activityText('reasoningDetails'), text });
      } else if (entry.type === 'tool') {
        const label = entry.label || entry.name || commonText('tool');
        const stepStatus = entry.error
          ? activityText('failed')
          : entry.done
            ? commonText('done')
            : item.end
              ? t('resultUnconfirmed')
              : activityText('inProgress');
        steps.push({
          id,
          kind: 'tool',
          title: activityText('activity'),
          text: label,
          status: stepStatus,
        });
      }
    });
  }
  if (reply?.kind === 'message' && (phase !== 'running' || reply.streaming)) {
    steps.push({
      id: reply.id,
      kind: 'reply',
      title: phase === 'running' ? t('replying') : t('conclusion'),
      text: splitSchedulingHint(originalMessageText(reply)).text,
    });
  }
  return { status, phase, steps };
}
