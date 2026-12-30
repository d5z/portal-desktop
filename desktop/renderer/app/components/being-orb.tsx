import { lazy, Suspense, useLayoutEffect, useState } from 'react';
import type { ChatSceneActivity, SceneOutbox } from '../../../shared/chat/activity';
import { t } from '../../locales/app';
import still from '../assets/orb/being-emerge-still.svg';
import styles from './being-orb.module.scss';

const AnimatedAvatar = lazy(() => import('./animated-avatar'));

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
  outbox?: SceneOutbox,
) {
  const status = orbState(online, pending, activity);
  // The status label outlives the avatar's return to rest.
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
  if (outbox && (!online || activity === 'queued' || activity === 'send-failed')) {
    if (outbox.failed)
      return { phase: 'waiting', label: t('orbRetry', { count: outbox.failed }) } as const;
    if (outbox.queued)
      return {
        phase: online ? 'waiting' : 'offline',
        label: t('orbQueued', { count: outbox.queued }),
      } as const;
  }
  return { phase, label: phase === 'offline' ? undefined : t(labels[phase]) } as const;
}

export type BeingStatus = ReturnType<typeof useBeingStatus>;

export function BeingOrb({
  name,
  connection,
  status,
  visible,
}: {
  name: string;
  connection: string;
  status: BeingStatus;
  visible: boolean;
}) {
  const { phase, label } = status;
  const placeholder = <img src={still} alt="" draggable={false} />;
  return (
    <div className="being-profile">
      <div className={`being-avatar ${styles.orb}`} data-phase={phase} aria-hidden="true">
        {visible && phase !== 'offline' ? (
          <Suspense fallback={placeholder}>
            <AnimatedAvatar loading={phase === 'thinking' || phase === 'working'} />
          </Suspense>
        ) : (
          placeholder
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
