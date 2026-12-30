import { useEffect, useState } from 'react';
import { ChatState, type ChatRuntime, type RuntimeOptions } from '../models/chat';
import { createSceneRuntime } from '../runtime/scenes';
import { createStreamRuntime } from '../runtime/stream';
import { createChatBridge, type ChatBridge } from '../services/bridge';

interface ChatSession {
  state: ChatState;
  runtime: ChatRuntime;
  bridge: ChatBridge;
}

/** Each mount owns its requests, subscriptions, and stream recovery timers. */
export function useChatSession(
  connection?: RuntimeOptions['connection'],
  host?: ChatState['host'],
) {
  const [session, setSession] = useState<ChatSession>();
  useEffect(() => {
    const state = new ChatState(undefined, host);
    const bridge = createChatBridge(state);
    const runtime = createSceneRuntime(
      state,
      {
        connection,
        onSbs: bridge.onSbs,
        onBeingName: (name) => bridge.send({ type: 'beings:being-name', name }),
        onSceneActivity: (activity, outbox, failedTasks) =>
          bridge.send({
            type: 'beings:scene-activity',
            activity,
            outbox,
            failedTasks,
            sends: Object.fromEntries(
              [...state.desktopSends].filter(([id]) => Object.hasOwn(activity, id)),
            ),
          }),
        onHistoryEpochChanged: bridge.resetHistoryStatuses,
        onHistoryRows: bridge.observeHistory,
        onWorkUncertain: (sceneId) =>
          bridge.send({ type: 'beings:work-progress-refresh', sceneId }),
        onConnection: (value) =>
          bridge.send({ type: 'beings:connection', state: value, notice: state.banner }),
        onHomeConflict: () => bridge.send({ type: 'beings:home-chat-conflict' }),
        beforeSend: bridge.beforeSend,
      },
      createStreamRuntime,
    );
    setSession({ state, runtime, bridge });
    return () => {
      bridge.dispose();
      runtime.dispose();
    };
  }, [connection, host]);
  return session;
}
