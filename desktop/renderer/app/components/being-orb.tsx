import { useEffect, useState } from 'react';
import type { ChatSceneActivity } from '../../../shared/chat/activity';
import { t } from '../../locales/app';
import orb from '../assets/being-light.jpg?url&inline';
import styles from './being-orb.module.scss';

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
}: {
  name: string;
  initial?: string;
  palette: string;
  connection: string;
  online: boolean;
  pending: boolean;
  activity?: ChatSceneActivity;
}) {
  const [imageFailed, setImageFailed] = useState(false);
  const state = orbState(online, pending, activity);
  // A completed turn from history must not animate when the panel opens.
  const [completion, setCompletion] = useState<'idle' | 'armed' | 'playing'>('idle');
  const active = state === 'thinking' || state === 'working' || state === 'waiting';
  if (active && completion !== 'armed') setCompletion('armed');
  else if (state === 'done' && completion === 'armed') setCompletion('playing');
  else if (!active && state !== 'done' && completion !== 'idle') setCompletion('idle');

  useEffect(() => {
    if (completion !== 'playing') return;
    const timer = window.setTimeout(() => setCompletion('idle'), 420);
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
          <img src={orb} alt="" draggable={false} onError={() => setImageFailed(true)} />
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
