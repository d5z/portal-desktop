import { useEffect, useState } from 'react';
import type { ConfirmationPrompt } from '../../../shared/host/window';
import type { DesktopAPI } from '../../../shared/types';
import { ConfirmationDialog } from '../../shared/components/confirmation-dialog';

export function DesktopConfirmation({ api }: { api: DesktopAPI }) {
  const [prompt, setPrompt] = useState<(ConfirmationPrompt & { id: string }) | null>(null);
  useEffect(() => {
    let revision = 0;
    const refresh = () => {
      const request = ++revision;
      void api
        .confirmationPending?.()
        .then((next) => {
          if (request === revision) setPrompt(next);
        })
        .catch(() => {});
    };
    const stop = api.onConfirmationChanged?.(refresh);
    refresh();
    return () => {
      ++revision;
      stop?.();
    };
  }, [api]);
  return (
    prompt && (
      <ConfirmationDialog
        key={prompt.id}
        prompt={prompt}
        onAnswer={(answer) => {
          void api.answerConfirmation?.(prompt.id, answer).catch(() => {});
        }}
      />
    )
  );
}
