import { useRef, useState } from 'react';
import { useAudioPeaks } from '../hooks/use-audio-peaks';
import { useDeliveryURL } from './being-file-cover';
import { t } from '../locales/common';
import styles from './being-files.module.scss';
import play from '../assets/delivery/play.svg';
const clock = (seconds: number) =>
  Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
export function DeliveryAudio({
  blob,
  name,
  fail,
  playing,
  onPlaying,
}: {
  blob: Blob;
  name: string;
  fail: () => void;
  playing: boolean;
  onPlaying: (active: boolean) => void;
}) {
  const src = useDeliveryURL(blob);
  const player = useRef<HTMLAudioElement>(null);
  const [position, seek] = useState(0),
    [duration, length] = useState(0),
    [speed, rate] = useState(1);
  const peaks = useAudioPeaks(src, duration > 0 && duration <= 600);
  return (
    <div className={styles.audio}>
      <audio
        src={src}
        ref={player}
        preload="metadata"
        onError={fail}
        onLoadedMetadata={(e) =>
          length(Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0)
        }
        onPlay={() => onPlaying(true)}
        onPause={() => onPlaying(false)}
        onEnded={() => onPlaying(false)}
        onTimeUpdate={(e) => seek(e.currentTarget.currentTime)}
      />
      <button
        type="button"
        aria-label={t('deliveryPlay')}
        disabled={!src}
        onClick={() => {
          const audio = player.current!;
          if (playing) audio.pause();
          else void audio.play().catch(fail);
        }}
      >
        {playing ? 'Ⅱ' : <img src={play} alt="" />}
      </button>
      <div className={styles.wave}>
        {peaks.map((peak, i) => (
          <i
            key={i}
            data-played={i / peaks.length < position / (duration || 1)}
            style={{ height: Math.max(3, peak * 22) }}
          />
        ))}
        <input
          type="range"
          aria-label={name}
          min="0"
          max={duration}
          step="0.1"
          value={position}
          onChange={(e) => {
            player.current!.currentTime = Number(e.target.value);
          }}
        />
      </div>
      <small>{name}</small>
      <time>
        {clock(position)} / {clock(duration)}
      </time>
      <button
        type="button"
        aria-label={t('deliverySpeed')}
        onClick={() => {
          const next = speed === 2 ? 1 : speed + 0.5;
          player.current!.playbackRate = next;
          rate(next);
        }}
      >
        {speed}×
      </button>
    </div>
  );
}
