import { t as deviceName } from '../../shared/locales/device-names';
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from 'react';
import { DeclineButton } from './allow-options';
import card from './recording-card.module.scss';
import logo from '../../../../resources/branding/logo.png';
import logoWhite from '../../../../resources/branding/logo-white.png';
import { recordingTypes, type MediaStatus } from '../../../shared/devices';
import { MAX_ATTACHMENT_BYTES } from '../../../shared/files/attachments';
import type { ToolApprovalView } from '../../../shared/security';
import { t } from '../../locales/app';
import styles from '../../shared/components/permissions.module.scss';
import type { AppModel } from '../models/app';

type Phase =
  | Exclude<MediaStatus, 'granted'>
  | 'detecting'
  | 'detectionFailed'
  | 'missing'
  | 'ready'
  | 'checking'
  | 'recording'
  | 'saving'
  | 'disconnected'
  | 'unreadable'
  | 'blocked';

export function RecordingCard({
  api,
  request,
  media,
  renderHeader,
  deny,
}: {
  api: AppModel['api'];
  request: ToolApprovalView;
  media: NonNullable<ToolApprovalView['media']>;
  renderHeader: (title: string, showContext: boolean) => ReactNode;
  deny: () => void;
}) {
  const [phase, setPhase] = useState<Phase>('detecting');
  const [seconds, setSeconds] = useState(() => Math.ceil((request.expiresAt! - Date.now()) / 1000));
  const active = useRef(true);
  const recorder = useRef<MediaRecorder | undefined>(undefined);
  const busy = useRef(false);
  const returned = useRef(false);
  const saving = useRef(false);
  const source = media.source;
  const audio = source === 'microphone';
  const label = audio ? deviceName('microphone') : deviceName('camera');
  const mimeType = recordingTypes[source];
  const detecting = phase === 'detecting' || phase === 'missing' || phase === 'detectionFailed';
  useEffect(() => {
    if (phase !== 'detecting') return;
    // Check only the input kind. Opening a stream still requires a fresh approval.
    let cancelled = false;
    const kind = audio ? 'audioinput' : 'videoinput';
    void navigator.mediaDevices.enumerateDevices().then(
      (devices) => {
        if (!cancelled)
          setPhase(devices.some((device) => device.kind === kind) ? 'ready' : 'missing');
      },
      () => {
        if (!cancelled) setPhase('detectionFailed');
      },
    );
    return () => {
      cancelled = true;
    };
  }, [audio, phase]);
  const release = () => {
    const capture = recorder.current;
    recorder.current = undefined;
    if (!capture) return;
    capture.onstop = null;
    capture.ondataavailable = null;
    capture.stream.getTracks().forEach((track) => track.stop());
  };
  useEffect(() => {
    active.current = true;
    const tick = setInterval(
      () => setSeconds(Math.max(0, Math.ceil((request.expiresAt! - Date.now()) / 1000))),
      1000,
    );
    const leave = () => {
      if (recorder.current) {
        release();
        setPhase('unavailable');
      }
    };
    window.addEventListener('blur', leave);
    return () => {
      active.current = false;
      clearInterval(tick);
      window.removeEventListener('blur', leave);
      release();
    };
  }, [request.expiresAt]);
  const unavailable = () => {
    release();
    setPhase('unavailable');
  };
  const start = async () => {
    if (!active.current || !document.hasFocus() || Date.now() >= request.expiresAt!)
      return unavailable();
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio, video: !audio });
    } catch (error) {
      if (!(error instanceof DOMException)) return unavailable();
      switch (error.name) {
        case 'NotFoundError':
          return setPhase('disconnected');
        case 'NotReadableError':
          return setPhase('unreadable');
        case 'NotAllowedError':
          return setPhase('blocked');
        default:
          return unavailable();
      }
    }
    const tracks = stream.getTracks();
    try {
      if (
        !active.current ||
        !document.hasFocus() ||
        Date.now() >= request.expiresAt! ||
        tracks.length !== 1 ||
        tracks[0].kind !== (audio ? 'audio' : 'video') ||
        tracks[0].readyState !== 'live'
      )
        return unavailable();
      const capture = new MediaRecorder(stream, { mimeType });
      recorder.current = capture;
      const parts: Blob[] = [];
      let size = 0;
      tracks[0].onended = unavailable;
      capture.onerror = unavailable;
      capture.ondataavailable = ({ data }) => {
        size += data.size;
        if (size > MAX_ATTACHMENT_BYTES) return unavailable();
        parts.push(data);
      };
      capture.start(1000);
      setPhase('recording');
      capture.onstop = async () => {
        if (recorder.current !== capture) return;
        release();
        if (!saving.current || !size) return unavailable();
        try {
          const bytes = new Uint8Array(await new Blob(parts).arrayBuffer());
          if (active.current) await api.finishRecording!(request.id, bytes);
        } catch {
          unavailable();
        }
      };
    } finally {
      if (!recorder.current) tracks.forEach((track) => track.stop());
    }
  };
  async function access(action: 'start' | 'settings' | 'check') {
    if (busy.current || !active.current) return;
    busy.current = true;
    returned.current = false;
    setPhase(action === 'settings' ? 'waiting' : 'checking');
    try {
      let status = await api.requestRecording!(request.id, action);
      if (status === 'waiting' && returned.current && active.current) {
        setPhase('checking');
        status = await api.requestRecording!(request.id, 'check');
      }
      if (!active.current) return;
      if (status === 'granted') await start();
      else setPhase(status);
    } catch {
      unavailable();
    } finally {
      busy.current = false;
    }
  }
  const check = useEffectEvent(() => {
    if (phase !== 'waiting') return;
    if (busy.current) returned.current = true;
    else void access('check');
  });
  useEffect(() => {
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, []);
  const device = { source: label };
  const [problem, status] = {
    detecting: [null, t('mediaDetecting', device)],
    detectionFailed: [t('mediaDetectionFailed', device), t('mediaDetectionHelp')],
    missing: [t('mediaMissing', device), t('mediaConnect')],
    ready: [null, t('mediaReady')],
    checking: [null, t('mediaChecking')],
    waiting: [null, t('mediaWait')],
    denied: [t('mediaDenied', device), t('mediaEnable')],
    restricted: [t('recordingRestricted', device), t('mediaAdmin')],
    disconnected: [t('mediaMissing', device), t('mediaReconnect')],
    unreadable: [t('mediaUnreadable', device), t('mediaRelease')],
    blocked: [t('mediaBlocked', device), t('mediaCheckAccess')],
    unknown: [null, t('mediaUnknown')],
    unavailable: [t('mediaUnavailable'), t('mediaRestart')],
    recording: [null, t('mediaRecording')],
    saving: [null, t('mediaSaving')],
  }[phase];
  const settings = phase === 'waiting' || phase === 'denied';
  return (
    <>
      {renderHeader(problem ?? t(audio ? 'mediaAudioRequest' : 'mediaVideoRequest'), !problem)}
      <div className={styles.body}>
        <div className={card.identity}>
          <img className="town-logo-light" src={logo} alt="" width={24} height={24} />
          <img className="town-logo-dark" src={logoWhite} alt="" width={24} height={24} />
          <div>
            <strong role="status">{status}</strong>
            <p>
              <bdi>{media.appName}</bdi> · {label}
            </p>
          </div>
        </div>
        <dl className={card.scope}>
          <dt>{t('mediaTask')}</dt>
          <dd>
            <bdi>{request.message}</bdi>
          </dd>
          {!detecting && (!problem || settings) && (
            <>
              <dt>{t('mediaSystem')}</dt>
              <dd>
                {api.platform === 'win32'
                  ? t('mediaDesktopScope', { source: label })
                  : t('mediaSystemScope', { source: label })}
              </dd>
              <dt>{t('mediaRange')}</dt>
              <dd>{audio ? t('mediaMicOnly') : t('mediaCameraOnly')}</dd>
            </>
          )}
        </dl>
        <p className={styles.note}>
          {detecting || problem ? t('mediaRemaining', { seconds }) : t('mediaEnd', { seconds })}
        </p>
        {settings && <p className={styles.note}>{t('mediaPath', { source: label })}</p>}
        {phase !== 'saving' && phase !== 'recording' && (
          <p className={styles.note}>{t('mediaAlternative')}</p>
        )}
      </div>
      <footer className={styles.footer}>
        <DeclineButton
          onClick={() => {
            release();
            deny();
          }}
        />
        {(phase === 'missing' || phase === 'detectionFailed') && (
          <button type="button" className="primary" onClick={() => setPhase('detecting')}>
            {t('mediaRetry')}
          </button>
        )}
        {phase === 'ready' && (
          <button type="button" className="primary" onClick={() => void access('start')}>
            {t('mediaStart')}
          </button>
        )}
        {phase === 'denied' && (
          <button type="button" className="primary" onClick={() => void access('settings')}>
            {t('mediaOpen')}
          </button>
        )}
        {phase === 'unknown' && (
          <button type="button" className="primary" onClick={() => void access('check')}>
            {t('mediaRetry')}
          </button>
        )}
        {phase === 'recording' && (
          <button
            type="button"
            className="primary"
            onClick={() => {
              const capture = recorder.current;
              if (capture?.state !== 'recording') return;
              setPhase('saving');
              saving.current = true;
              capture.stop();
              capture.stream.getTracks().forEach((track) => track.stop());
            }}
          >
            {t('mediaStop')}
          </button>
        )}
      </footer>
    </>
  );
}
