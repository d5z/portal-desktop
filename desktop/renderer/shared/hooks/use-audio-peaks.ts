import { useEffect, useState } from 'react';
export function useAudioPeaks(src: string | undefined, waveformRequested: boolean) {
  const [peaks, setPeaks] = useState<number[]>(Array(28).fill(0.12));

  useEffect(() => {
    if (!src || !waveformRequested) return;
    const controller = new AbortController();
    let context: AudioContext | undefined;
    // Bound preview decoding so long recordings do not allocate an unbounded audio buffer.
    void (async () => {
      const response = await fetch(src, { signal: controller.signal });
      if (!response.ok || Number(response.headers.get('content-length')) > 16 * 1024 * 1024) {
        await response.body?.cancel();
        return;
      }
      const reader = response.body!.getReader(),
        chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > 16 * 1024 * 1024) return;
          chunks.push(value);
        }
      } finally {
        await reader.cancel();
      }
      if (controller.signal.aborted) return;
      context = new AudioContext();
      const data = await context.decodeAudioData(
        await new Blob(chunks as BlobPart[]).arrayBuffer(),
      );
      if (controller.signal.aborted) return;
      const samples = data.getChannelData(0),
        values = Array.from({ length: 28 }, (_, index) => {
          const from = Math.floor((index * samples.length) / 28),
            to = Math.floor(((index + 1) * samples.length) / 28);
          let peak = 0;
          for (let i = from; i < to; i++) peak = Math.max(peak, Math.abs(samples[i]));
          return peak;
        });
      const max = Math.max(...values, 0.001);
      setPeaks(values.map((value) => Math.max(0.12, value / max)));
    })()
      .catch(() => {})
      .finally(() => {
        void context?.close().catch(() => {});
      });
    return () => {
      controller.abort();
      void context?.close().catch(() => {});
    };
  }, [src, waveformRequested]);
  return peaks;
}
