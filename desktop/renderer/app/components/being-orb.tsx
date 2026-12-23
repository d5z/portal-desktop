import { useLayoutEffect, useState } from 'react';
import type { ChatSceneActivity } from '../../../shared/chat/activity';
import { t } from '../../locales/app';
import orb from '../assets/being-light.jpg?url&inline';
import done from '../assets/orb/done.webp';
import error from '../assets/orb/error.webp';
import idle from '../assets/orb/idle.webp';
import thinking from '../assets/orb/thinking.webp';
import waiting from '../assets/orb/waiting.webp';
import working from '../assets/orb/working.webp';
import styles from './being-orb.module.scss';

const animations = { done, error, idle, thinking, waiting, working };

function orbState(online: boolean, pending: boolean, activity?: ChatSceneActivity) {
  if (!online) return 'offline';
  if (pending) return 'waiting';
  switch (activity) {
    case 'queued':
    case 'waiting':
    case 'thinking':
    case 'replying':
    case 'reconnecting':
      return 'thinking';
    case 'working':
      return 'working';
    case 'done':
    case 'result-ready':
      return 'done';
    case 'timeout':
    case 'error':
    case 'send-failed':
    case 'task-failed':
    case 'callback-failed':
      return 'error';
    default:
      return 'idle';
  }
}

const labels = {
  idle: 'orbIdle',
  thinking: 'orbThinking',
  working: 'orbWorking',
  waiting: 'orbWaiting',
  done: 'orbDone',
  error: 'orbError',
} as const;

// Only live activity drives the two indicators. History still feeds the scene picker.
export function useBeingStatus(
  online: boolean,
  pending: boolean,
  activity?: ChatSceneActivity,
  since?: number,
) {
  const status = orbState(online, pending, activity);
  // Hold one cycle of done.webp. Failures remain in the transcript after the indicator resets.
  const duration = status === 'error' ? 6000 : status === 'done' ? 5940 : 0;
  const until = duration && since !== undefined ? since + duration : 0;
  const [expired, setExpired] = useState(0);
  useLayoutEffect(() => {
    if (!until) return;
    const remaining = until - Date.now();
    if (remaining <= 0) {
      setExpired(until);
      return;
    }
    const timer = window.setTimeout(() => setExpired(until), remaining);
    return () => window.clearTimeout(timer);
  }, [until]);
  const phase = duration && (!until || expired === until) ? 'idle' : status;
  return { phase, label: phase === 'offline' ? undefined : t(labels[phase]) } as const;
}

export type BeingStatus = ReturnType<typeof useBeingStatus>;

export function BeingOrb({
  name,
  initial,
  palette,
  connection,
  status,
  visible,
}: {
  name: string;
  initial?: string;
  palette: string;
  connection: string;
  status: BeingStatus;
  visible: boolean;
}) {
  const [imageFailed, setImageFailed] = useState(false);
  const { phase, label } = status;
  return (
    <div className="being-profile">
      <div
        className={`being-avatar ${styles.orb}`}
        data-phase={phase}
        data-palette={palette}
        aria-hidden="true"
      >
        {imageFailed ? (
          initial || 'B'
        ) : (
          <picture>
            {visible && phase !== 'offline' && (
              <source media="(prefers-reduced-motion: no-preference)" srcSet={animations[phase]} />
            )}
            <img src={orb} alt="" draggable={false} onError={() => setImageFailed(true)} />
          </picture>
        )}
      </div>
      <h2>{name}</h2>
      <p
        className="being-status"
        data-phase={phase}
        data-online={phase !== 'offline'}
        role="status"
      >
        <span aria-hidden="true" />
        {label ?? connection}
      </p>
    </div>
  );
}
