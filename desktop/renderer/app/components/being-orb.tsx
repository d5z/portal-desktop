import { useEffect, useLayoutEffect, useState } from 'react';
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

export function BeingOrb({
  name,
  initial,
  palette,
  connection,
  online,
  pending,
  activity,
  activitySince,
  visible,
}: {
  name: string;
  initial?: string;
  palette: string;
  connection: string;
  online: boolean;
  pending: boolean;
  activity?: ChatSceneActivity;
  activitySince?: number;
  visible: boolean;
}) {
  const [imageFailed, setImageFailed] = useState(false);
  const status = orbState(online, pending, activity);
  // The transcript and scene picker retain the failure. Only the avatar returns to standby.
  const errorUntil = status === 'error' && activitySince !== undefined ? activitySince + 6000 : 0;
  const [expired, setExpired] = useState(0);
  useLayoutEffect(() => {
    if (!errorUntil) return;
    const remaining = errorUntil - Date.now();
    if (remaining <= 0) {
      setExpired(errorUntil);
      return;
    }
    const timer = window.setTimeout(() => setExpired(errorUntil), remaining);
    return () => window.clearTimeout(timer);
  }, [errorUntil]);
  const state = errorUntil && expired === errorUntil ? 'idle' : status;
  // A completed turn from history must not animate when the panel opens.
  const [completion, setCompletion] = useState<'idle' | 'armed' | 'playing'>('idle');
  const active = visible && (state === 'thinking' || state === 'working' || state === 'waiting');
  if (active && completion !== 'armed') setCompletion('armed');
  else if (state === 'done' && completion === 'armed') setCompletion('playing');
  else if (!active && state !== 'done' && completion !== 'idle') setCompletion('idle');

  useEffect(() => {
    if (completion !== 'playing') return;
    // One cycle of done.webp; do not loop a completed turn.
    const timer = window.setTimeout(() => setCompletion('idle'), 5940);
    return () => window.clearTimeout(timer);
  }, [completion]);
  const phase = state === 'done' && completion !== 'playing' ? 'idle' : state;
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
      <p className="being-status" data-phase={phase} data-online={online} role="status">
        <span aria-hidden="true" />
        {phase === 'offline' ? connection : t(labels[phase])}
      </p>
    </div>
  );
}
