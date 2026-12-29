import type { FeedbackDraft } from '../../../shared/chat/feedback';
import type { ChatEditCommand } from '../../../shared/host/window';

interface ConversationActions {
  hasChatSession?(sceneId: string): boolean;
  workChoiceSent?(id: string): boolean;
  ready(): void;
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
  readonly params: URLSearchParams;
  readonly revision: string | null;
  private readonly observers = new Set<(event: MessageEvent) => void>();
  receive?: (event: MessageEvent) => void;
  sendWorkChoice?: (sceneId: string, text: string, guide: string) => Promise<void>;

  constructor(
    readonly source: string,
    readonly actions: ConversationActions,
  ) {
    this.params = new URL(source).searchParams;
    this.revision = this.params.get('revision');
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
