import { createContext } from 'react';
import type { ChatHost } from '../services/chat-host';

export const ChatHostContext = createContext<ChatHost | undefined>(undefined);

// Desktop chat styles are scoped to the conversation, including its top-layer menus.
export const ChatOverlayRoot = createContext<HTMLElement | null>(null);
