import { t } from '../locales/chat';
import { randomUUID } from 'node:crypto';
import type { ApprovalPrompt, ApprovalResult } from './tool-approval';
import {
  approvalControls,
  OPERATION_LABEL_LIMIT,
  TOOL_APPROVAL_TIMEOUT_MS,
  type ToolApprovalView,
} from '../../shared/security';

type Cancellation = 'quit' | 'settings-change';
type Settlement = Cancellation | 'renderer' | 'window-close' | 'timeout' | 'aborted';
const approvalIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

type Pending = {
  view: ToolApprovalView;

  computer?: ApprovalPrompt['computer'];
  media?: ApprovalPrompt['media'];
  native?: ApprovalPrompt['native'];
  finish: (source: Settlement, result: ApprovalResult | Error) => void;
};

/** Only the source-checked top-level shell can resolve these one-shot requests. */
export class ApprovalDialogs {
  private queue = new Set<Pending>();
  private owner?: string;
  private get pending() {
    return this.queue.values().next().value;
  }
  constructor(
    private publish: (request: ToolApprovalView | null) => void,
    private log?: (entry: object) => void,
    private endpoint: () => string = () => '',
  ) {}
  private active() {
    if (this.pending && this.owner !== this.endpoint()) this.cancel('settings-change');
    // On wake the IPC reply can arrive before the overdue timer runs.
    while (this.pending?.view.expiresAt !== undefined && Date.now() >= this.pending.view.expiresAt)
      this.pending.finish('timeout', new Error(t('approvalTimeout')));
    return this.pending;
  }
  native(id: string) {
    const active = this.active();
    if (active && active.view.id === id) return active.native;
  }
  media(id: string) {
    const active = this.active();
    if (active && active.view.id === id) return active.media;
  }
  current() {
    return this.active()?.view ?? null;
  }
  request(input: ApprovalPrompt): Promise<ApprovalResult> {
    if (input.signal.aborted) return Promise.reject(new Error(t('approvalCancelled')));
    const previous = this.active();
    this.owner = this.endpoint();
    return new Promise((resolve, reject) => {
      const startedAt = Date.now();
      const view: ToolApprovalView = {
        id: randomUUID(),
        requestedAt: startedAt,
        canAllowTurn: !!input.computer?.allowTurn,
        conversation: input.conversation,
        sceneId: input.sceneId,
        taskId: input.taskId,
        turnId: input.turnId,
        tool: input.tool,
        taskTitle: input.taskTitle,
        command: input.command,
        workspace: input.workspace,
        timeoutSeconds: input.timeoutSeconds,
        isolation: input.isolation,
        reason: input.reason,
        media: input.media?.view,
        native: input.native?.view,
        title: input.title,
        message: input.message,
        detail: input.detail,
        scope: input.scope,
        operationLabel: input.operationLabel,
        removal: input.removal,
        resumable: input.resumable,
        remember: input.remember,
        workGrant: input.workGrant,
        items: input.items,
        localTool: input.localTool,
        focusDialog: input.focusDialog,
        livePermissionMode: input.livePermissionMode,
        expiresAt:
          input.resumable || input.native || input.media
            ? startedAt + TOOL_APPROVAL_TIMEOUT_MS
            : undefined,
      };
      const abort = () => finish('aborted', new Error(t('approvalCancelled')));
      const finish = (source: Settlement, result: ApprovalResult | Error) => {
        const visible = this.pending === entry;
        if (!this.queue.delete(entry)) return;
        const id = entry.view.id;
        clearTimeout(timer);
        input.signal.removeEventListener('abort', abort);

        input.native?.stop();
        const outcome =
          result instanceof Error
            ? 'unavailable_or_cancelled'
            : typeof result === 'object' && 'choices' in result
              ? 'batch'
              : result
                ? 'allowed'
                : 'denied';
        this.log?.({
          event: 'settled',
          id,
          source,
          outcome,
          elapsedMs: Date.now() - startedAt,
        });
        if (result instanceof Error) reject(result);
        else resolve(result);
        if (visible && (source === 'renderer' || source === 'timeout' || source === 'aborted'))
          this.publish(this.pending?.view ?? null);
      };
      const timer =
        view.expiresAt === undefined
          ? undefined
          : setTimeout(
              () => finish('timeout', new Error(t('approvalTimeout'))),
              TOOL_APPROVAL_TIMEOUT_MS,
            );
      const entry: Pending = {
        view,

        finish,
        computer: input.computer,
        media: input.media,
        native: input.native,
      };
      this.queue.add(entry);
      input.signal.addEventListener('abort', abort, { once: true });
      this.log?.({
        event: 'requested',
        id: view.id,
        expiresAt: view.expiresAt,
        scope: view.scope,
        grant: view.workGrant,
        ...approvalControls(view),
        count: view.items?.length ?? 1,
        resumable: !!view.resumable,
        ...input.diagnostics,
      });
      if (previous) this.log?.({ event: 'queued', behindId: previous.view.id });
      else this.publish(view);
    });
  }
  answer(id: unknown, allowed: unknown) {
    const pending = this.active();
    const approvalId = typeof id === 'string' && approvalIdPattern.test(id) ? id : undefined;
    if (
      approvalId &&
      pending?.view.id === approvalId &&
      pending.view.resumable &&
      allowed === 'defer'
    ) {
      pending.finish('renderer', new Error(t('approvalInterrupted')));
      return;
    }
    if (approvalId && pending?.view.id === approvalId && pending.view.items) {
      const { items, confirming, selections } = pending.view;
      const expired = () => new Error(t('approvalExpiredOrNoLongerExists'));
      if (confirming && selections) {
        if (allowed === 'always') {
          pending.finish('renderer', selections);
          return;
        }
        if (allowed !== 'back') throw expired();
        this.transition(pending, false);
        return;
      }
      if (
        !allowed ||
        typeof allowed !== 'object' ||
        !('choices' in allowed) ||
        !Array.isArray(allowed.choices) ||
        allowed.choices.length !== items.length ||
        !('individual' in allowed) ||
        typeof allowed.individual !== 'boolean'
      )
        throw expired();
      const replies = allowed.choices;
      const { canSave } = approvalControls(pending.view);
      const choices = items.map(({ id, remember }, index) => {
        const entry = replies[index];
        if (
          !entry ||
          entry.id !== id ||
          !['once', 'always', 'deny'].includes(entry.choice) ||
          (entry.choice === 'always' && !(allowed.individual ? remember : canSave)) ||
          (!allowed.individual && entry.choice !== replies[0].choice)
        )
          throw expired();
        return { id, choice: entry.choice };
      });
      const draft = { individual: allowed.individual, choices };
      if (!choices.some((entry) => entry.choice === 'always')) {
        pending.finish('renderer', draft);
        return;
      }
      pending.view = { ...pending.view, selections: draft };
      this.transition(pending, true);
      return;
    }
    if (approvalId && pending?.view.id === approvalId && approvalControls(pending.view).canSave) {
      const confirming = !!pending.view.confirming;
      if ((!confirming && allowed === 'review-always') || (confirming && allowed === 'back')) {
        // A stale click from the first screen cannot confirm the next one.
        this.transition(pending, !confirming);
        return;
      }
      if (
        confirming &&
        pending.view.scope === 'operation' &&
        pending.view.operationLabel &&
        allowed &&
        typeof allowed === 'object' &&
        'always' in allowed &&
        typeof allowed.always === 'string'
      ) {
        const label = allowed.always.trim();
        if (!label || label.length > OPERATION_LABEL_LIMIT || /\p{Cc}/u.test(label))
          throw new Error(t('invalidToolApprovalRequest'));
        pending.finish('renderer', { always: label });
        return;
      }
      if (confirming && allowed === 'always') {
        pending.finish('renderer', 'always');
        return;
      }
      if (confirming) throw new Error(t('approvalExpiredOrNoLongerExists'));
    }
    if (pending?.native && allowed === true && !pending.native.outcome)
      throw new Error(t('approvalExpiredOrNoLongerExists'));
    if (
      approvalId &&
      pending?.view.id === approvalId &&
      allowed === 'allow-turn' &&
      pending.computer?.allowTurn
    ) {
      pending.computer.allowTurn();
      pending.finish('renderer', true);
      return;
    }
    if (!approvalId || typeof allowed !== 'boolean' || pending?.view.id !== approvalId) {
      const reason = approvalId && typeof allowed === 'boolean' ? 'stale-id' : 'invalid-input';
      this.log?.({ event: 'answer-rejected', id: approvalId, pendingId: pending?.view.id, reason });
      throw new Error(t('approvalExpiredOrNoLongerExists'));
    }
    this.log?.({ event: 'answer-received', id: approvalId, allowed });
    pending.finish('renderer', allowed);
  }
  private transition(pending: { view: ToolApprovalView }, confirming: boolean) {
    const previousId = pending.view.id;
    pending.view = { ...pending.view, id: randomUUID(), confirming };
    this.log?.({ event: 'transition', previousId, id: pending.view.id, confirming });
    this.publish(pending.view);
  }
  modeApproval() {
    const view = this.current();
    return view && approvalControls(view).accessMode ? view.id : undefined;
  }
  renewScope() {
    this.active();
    for (const entry of this.queue)
      entry.view = { ...entry.view, id: randomUUID(), scopeChanged: true };
    if (this.pending) this.publish(this.pending.view);
  }
  denyForWindowClose() {
    if (!this.active()) return;
    for (const entry of this.queue)
      entry.finish(
        'window-close',
        entry.view.resumable ? new Error(t('approvalInterrupted')) : false,
      );
    this.publish(null);
  }
  cancel(source: Cancellation) {
    if (!this.pending) return;
    for (const entry of this.queue) entry.finish(source, new Error(t('approvalInterrupted')));
    this.publish(null);
  }
}
