import { randomUUID } from 'node:crypto';
import { t } from '../locales/chat';
import type { ApprovalPrompt } from './tool-approval';
import type { ToolApprovalView } from '../../shared/security';

type Pending = {
  view: ToolApprovalView;
  finish: (
    source: 'renderer' | 'aborted' | 'quit' | 'settings-change',
    result: boolean | Error,
  ) => void;
};

// Each caller owns its operation until the visible request is answered or cancelled.
export class ApprovalDialogs {
  private pending = new Set<Pending>();
  private owner?: string;
  constructor(
    private publish: (request: ToolApprovalView | null) => void,
    private log?: (entry: object) => void,
    private endpoint: () => string = () => '',
  ) {}
  current() {
    if (this.pending.size && this.owner !== this.endpoint()) this.cancel('settings-change');
    return this.pending.values().next().value?.view ?? null;
  }
  request(input: ApprovalPrompt): Promise<boolean> {
    if (input.signal.aborted) return Promise.reject(new Error(t('approvalCancelled')));
    const previous = this.current();
    this.owner = this.endpoint();
    const { signal, ...fields } = input;
    return new Promise((resolve, reject) => {
      const abort = () => entry.finish('aborted', new Error(t('approvalCancelled')));
      const entry: Pending = {
        view: { ...fields, id: randomUUID(), requestedAt: Date.now() },
        finish: (source, result) => {
          if (!this.pending.delete(entry)) return;
          signal.removeEventListener('abort', abort);
          const { id, requestedAt } = entry.view;
          const outcome =
            typeof result === 'boolean' ? (result ? 'allowed' : 'denied') : 'cancelled';
          this.log?.({
            event: 'settled',
            id,
            source,
            outcome,
            elapsedMs: Date.now() - requestedAt,
          });
          if (typeof result === 'boolean') resolve(result);
          else reject(result);
          if (source === 'renderer' || source === 'aborted') this.publish(this.current());
        },
      };
      this.pending.add(entry);
      signal.addEventListener('abort', abort, { once: true });
      this.log?.({ event: 'requested', id: entry.view.id });
      if (previous) this.log?.({ event: 'queued', behindId: previous.id });
      else this.publish(entry.view);
    });
  }
  answer(id: unknown, allowed: unknown) {
    const view = this.current();
    const entry = this.pending.values().next().value;
    if (!entry || view?.id !== id || typeof allowed !== 'boolean') {
      this.log?.({ event: 'answer-rejected', pendingId: view?.id });
      throw new Error(t('approvalExpiredOrNoLongerExists'));
    }
    this.log?.({ event: 'answer-received', id, allowed });
    entry.finish('renderer', allowed);
  }
  renewScope() {
    this.current();
    for (const entry of this.pending) {
      if (entry.view.livePermissionMode)
        entry.view = { ...entry.view, id: randomUUID(), scopeChanged: true };
    }
    this.publish(this.current());
  }
  cancel(source: 'quit' | 'settings-change') {
    if (!this.pending.size) return;
    for (const entry of this.pending) entry.finish(source, new Error(t('approvalInterrupted')));
    this.publish(null);
  }
}
