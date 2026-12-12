import type { ChatRuntime, ChatState, RuntimeOptions } from '../models/chat';
import { createSceneRuntime } from '../runtime/scenes';
import { createStreamRuntime } from '../runtime/stream';

/**
 * Loom's streaming, replay and history protocol, independent of rendering.
 * Message references below are domain objects. React is the sole owner of their DOM.
 * Each mounted chat owns one runtime; disposal aborts requests and releases all timers.
 */
export function createChatRuntime(state: ChatState, options: RuntimeOptions = {}): ChatRuntime {
  return createSceneRuntime(state, options, createStreamRuntime);
}
