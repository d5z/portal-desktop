import { createSceneRuntime as createCoordinator } from '../../desktop/renderer/chat/runtime/scenes';
import type { ChatState, RuntimeOptions } from '../../desktop/renderer/chat/models/chat';
import type { createStreamRuntime, StreamRuntime } from '../../desktop/renderer/chat/runtime/stream';

// Tests inject only the transport calls exercised by the scenario. Keep the
// production coordinator on the full stream contract.
export function createSceneRuntime(state: ChatState, options: RuntimeOptions,
  makeStream: (...args: Parameters<typeof createStreamRuntime>) => Partial<Omit<StreamRuntime, 'send' | 'stageQueuedSend'>>) {
  return createCoordinator(state, options, (local, hooks) => {
    const stream: Partial<StreamRuntime> = {
      isBusy: () => false, replyCompletedAt: () => 0, isSceneStreaming: () => false,
      activeAutonomousOrigin: () => undefined, restoreSceneHistory: async () => {}, settleHistoryReply() {},
      captureSendSnapshot: () => ({ draft: local.draft, files: local.files || [] }),
      prepareSend: async () => true,
      ...makeStream(local, hooks),
    };
    return stream as StreamRuntime;
  });
}
