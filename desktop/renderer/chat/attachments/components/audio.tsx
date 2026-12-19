import { useAudioPeaks } from '../../../shared/hooks/use-audio-peaks';
import { AttachmentAudioMenu } from './audio-menu';
import { t } from '../../../shared/locales/attachments';
import { t as commonText } from '../../../shared/locales/common';
import { Icon } from '../../../shared/icons/icon';
import { ChatStatusRow } from '../../../shared/components/chat-status-row';
import { useAttachmentTranscript } from './transcript';
import { attachmentContentURL } from '../services/view';
import type { AttachmentPart } from '../services/messages';
import { AttachmentDownload } from '../../../shared/components/attachment-download';
import {
  attachmentFetch,
  attachmentContentPath,
  hasBrowserAttachments,
} from '../../../shared/services/attachment-transport';
import { useEffect, useRef, useState } from 'react';
const time = (value: number) =>
  Number.isFinite(value)
    ? `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, '0')}`
    : '0:00';
export function AttachmentAudio({ part, endpoint }: { part: AttachmentPart; endpoint: string }) {
  const { name, attachment_id: id } = part;
  const [objectURL, setObjectURL] = useState('');
  const loading = useRef<AbortController | null>(null);
  const src = hasBrowserAttachments() ? objectURL : attachmentContentURL(endpoint, id, true);
  useEffect(
    () => () => {
      loading.current?.abort();
      if (objectURL) URL.revokeObjectURL(objectURL);
    },
    [objectURL],
  );
  const {
    text: transcript,
    error: transcriptError,
    retry: retryTranscript,
  } = useAttachmentTranscript(part, endpoint);
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false),
    [position, setPosition] = useState(0),
    [duration, setDuration] = useState(0),
    [error, setError] = useState('');
  const [volume, setVolume] = useState(1),
    [speed, setSpeed] = useState('1');
  const [waveformRequested, setWaveformRequested] = useState(false);
  const peaks = useAudioPeaks(src, waveformRequested);
  async function play() {
    const player = audio.current!;
    if (!src) {
      if (loading.current) return;
      const controller = new AbortController();
      loading.current = controller;
      try {
        const result = await attachmentFetch(endpoint, attachmentContentPath(id, true), {
          signal: controller.signal,
        });
        if (!result.ok) throw Error();
        const blob = await result.blob();
        if (controller.signal.aborted) return;
        player.src = URL.createObjectURL(blob);
        setObjectURL(player.src);
      } catch {
        if (!controller.signal.aborted) setError(t('audioPlaybackUnavailable'));
        return;
      } finally {
        loading.current = null;
      }
    } else if (error) player.load();
    setError('');
    void player.play().catch(() => setError(t('audioPlaybackUnavailable')));
  }
  return (
    <section className="attachment-audio-card" aria-label={name}>
      <div className="attachment-audio-filename" title={name}>
        {name}
      </div>
      <div
        className="attachment-audio"
        onMouseDown={(event) => {
          const target = (event.target as HTMLElement).closest<HTMLElement>('button,summary');
          if (target) {
            event.preventDefault();
            target.focus({ preventScroll: true });
          }
        }}
      >
        <audio
          ref={audio}
          src={src || undefined}
          preload="none"
          onLoadedMetadata={() => setDuration(audio.current?.duration || 0)}
          onTimeUpdate={() => setPosition(audio.current?.currentTime || 0)}
          onPlay={() => {
            setPlaying(true);
            setWaveformRequested(true);
          }}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
          onError={() => {
            setPlaying(false);
            setError(t('audioPlaybackUnavailable'));
          }}
        />
        <button
          type="button"
          aria-label={`${playing ? commonText('pause') : t('play')} ${name}`}
          onClick={() => (playing ? audio.current?.pause() : play())}
        >
          <Icon name={playing ? 'chat-pause' : 'chat-play'} width="18" height="18" />
        </button>
        <div className="audio-waveform">
          <div className="audio-waveform-bars" aria-hidden="true">
            {peaks.map((peak, index) => (
              <i
                key={index}
                style={{
                  height: `${peak * 100}%`,
                  background:
                    index / peaks.length <= position / (duration || 1)
                      ? 'var(--chat-wave-played, #f5f5f5)'
                      : 'var(--chat-wave-unplayed, #606060)',
                }}
              />
            ))}
          </div>
          <input
            type="range"
            aria-label={t('playbackProgress', { name })}
            min={0}
            max={Number.isFinite(duration) && duration > 0 ? duration : 1}
            step={0.1}
            value={position}
            disabled={!Number.isFinite(duration) || !duration}
            onChange={(event) => {
              if (audio.current) {
                audio.current.currentTime = Number(event.target.value);
                setPosition(Number(event.target.value));
              }
            }}
          />
        </div>
        <span>
          {time(position)} / {duration > 0 ? time(duration) : '—'}
        </span>
        <AttachmentDownload
          endpoint={endpoint}
          id={id}
          name={name}
          audioMenu={(actions) => (
            <AttachmentAudioMenu
              name={name}
              controls={{
                volume,
                speed,
                onVolumeChange(value) {
                  setVolume(value);
                  if (audio.current) audio.current.volume = value;
                },
                onSpeedChange(value) {
                  setSpeed(value);
                  if (audio.current) audio.current.playbackRate = Number(value);
                },
              }}
            >
              {actions}
            </AttachmentAudioMenu>
          )}
        >
          {t('download')}
        </AttachmentDownload>
      </div>
      {part.parse_status === 'parsing' && (
        <div className="attachment-audio-caption" role="status">
          {t('transcribing')}
        </div>
      )}
      {!transcriptError &&
        Boolean(transcript || (part.parse_status === 'ready' && part.parse_result_id)) && (
          <div className="attachment-audio-transcript">
            <div
              className="attachment-transcript"
              aria-label={t('transcriptForName', { name })}
              title={transcript || undefined}
            >
              <p>{transcript || '…'}</p>
            </div>
          </div>
        )}
      {transcriptError ? (
        <ChatStatusRow
          title={t('unableToLoadTranscript')}
          detail={name}
          tone="error"
          inActions
          retry={{ label: t('retryTranscription'), run: retryTranscript }}
        />
      ) : (
        part.parse_status === 'failed' && (
          <ChatStatusRow
            title={t('unableToTranscribeAudio')}
            detail={name}
            tone="error"
            inActions
          />
        )
      )}
      {error && (
        <ChatStatusRow
          title={error}
          detail={name}
          tone="error"
          inActions
          retry={{ label: t('replayName', { name }), run: play }}
        />
      )}
    </section>
  );
}
