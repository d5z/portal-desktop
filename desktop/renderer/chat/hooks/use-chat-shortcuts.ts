import type { ChatBridge } from '../services/bridge';
import { dispatchShortcuts, useKeyboard } from '../../shared/shortcuts';

export function useChatShortcuts(
  bridge: ChatBridge,
  selectedText: string | undefined,
  addToChat: (text: string) => void,
) {
  useKeyboard((event) => {
    if (document.querySelector('dialog[open]')) return;
    dispatchShortcuts(event, {
      ...(parent === window
        ? {}
        : {
            commands: () => {
              bridge.send({ type: 'beings:plugin-commands' });
            },
            search: () => {
              bridge.send({ type: 'beings:chat-search' });
            },
            settings: () => {
              bridge.send({ type: 'beings:open-settings' });
            },
            chat: () => {
              bridge.send({ type: 'beings:home-chat' });
            },
          }),
      quote: () => {
        if (
          !selectedText ||
          (event.target instanceof Element &&
            event.target.closest('input, textarea, select, [contenteditable]'))
        )
          return false;
        addToChat(selectedText);
      },
    });
  });
}
