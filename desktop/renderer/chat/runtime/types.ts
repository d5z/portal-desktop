import type { HistoryOptions } from '../history/reconcile';
import type { ChatState, Message, RuntimeOptions } from '../models/chat';
import type { MessageScene } from '../../shared/models/chat-activity';
import type { ActiveStream, RoutedEvent } from './recovery';
import type { createStreamScheduler } from './scheduler';
import type { StreamRuntime } from './stream';
import type { StreamTurn } from './stream-turn';
import type { createChatTransport } from './transport';

// Each scene has a single cancellation scope, clock and transport.
export interface StreamContext {
  readonly state: ChatState;
  readonly turn: StreamTurn;
  readonly lifetime: AbortSignal;
  readonly scheduler: ReturnType<typeof createStreamScheduler>;
  readonly transport: ReturnType<typeof createChatTransport>;
  changed(): void;
}

export interface StreamOptions extends RuntimeOptions, HistoryOptions {
  resolveDefaultScene(scene: MessageScene): void;
  prepareMessage(text: string): string;
  prepareRequestMessage(
    text: string,
    scene: MessageScene,
    options?: { queuedMessage?: Message },
  ): string;
  recoverScenes(details: { restarted: boolean }): Promise<void>;
  activeSbsStream(): string | undefined;
  historyOwner(): StreamRuntime | null;
  completedReplyCursors: Map<string, number>;
  routeEvent(
    type: string,
    data: RoutedEvent,
    settled: boolean,
    source: 'sse' | 'replay',
    proactive?: boolean,
    autonomousOrigin?: string,
  ): boolean;
  finishRoutes(): void;
  routeReplay(data: ActiveStream): boolean;
}

export type SceneSession = {
  local: Pick<
    ChatState,
    | 'currentScene'
    | 'activeScene'
    | 'composer'
    | 'files'
    | 'queued'
    | 'thinking'
    | 'streaming'
    | 'stopping'
    | 'dotClass'
  >;
  runtime: StreamRuntime;
  submittedAt?: number;
};
