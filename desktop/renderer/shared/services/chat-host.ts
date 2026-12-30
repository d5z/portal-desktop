import type { FeedbackDraft } from '../../../shared/chat/feedback';
import type { ChatEditCommand } from '../../../shared/host/window';

interface ConversationActions {
  hasChatSession?(sceneId: string): boolean;
  workChoiceSent?(id: string): boolean;
  ready(): void;
  currentSession?(): { id: string; label: string; scope: 'all' | 'current' } | undefined;
  openSkydive?(sceneId?: string): Promise<string | null>;
  feedback?(text: string): void;
  requestFeedbackDraft?(fromFloatingComposer: boolean): string | undefined;
  editFeedbackDraft?(
    replyId: string,
    text: string,
    category?: FeedbackDraft['category'],
    requestId?: string,
  ): void;
  openExamples(fromFloatingComposer: boolean): void;
  edit(command: ChatEditCommand): Promise<boolean>;
  copyText(text: string): Promise<void>;
}

/** One binding per desktop conversation. No window listener accepts shell commands. */
export class ChatHost {
  // The host survives room switches. Each mount gets its own current selection.
  get params() {
    const params = new URL(this.source).searchParams;
    const session = this.actions.currentSession?.();
    if (session) {
      params.set('scene_id', session.id);
      params.set('scene_label', session.label);
      params.set('scene_scope', session.scope);
    }
    return params;
  }
  readonly revision: string | null;
  private readonly observers = new Set<(event: MessageEvent) => void>();
  receive?: (event: MessageEvent) => void;
  sendWorkChoice?: (sceneId: string, text: string, guide: string) => Promise<void>;

  constructor(
    readonly source: string,
    readonly actions: ConversationActions,
  ) {
    this.revision = new URL(source).searchParams.get('revision');
  }

  subscribe(listener: (event: MessageEvent) => void) {
    this.observers.add(listener);
    return () => {
      this.observers.delete(listener);
    };
  }

  notify(data: object, ports: MessagePort[] = []) {
    const event = new MessageEvent('message', {
      data: { ...data, revision: this.revision },
      ports,
    });
    for (const listener of this.observers) listener(event);
  }

  send(data: object) {
    this.receive?.(new MessageEvent('message', { data: { revision: this.revision, ...data } }));
  }
}
