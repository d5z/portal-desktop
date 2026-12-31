import { createContext, useContext, type ReactNode } from 'react';
import type { ChatHost } from '../services/chat-host';
import { beingNameForCopy } from '../lib/being-name';

// Desktop supplies the resolved label. Web receives live name updates in the chat frame.
export const ChatIdentity = createContext<{ name?: string; id?: string }>({});
export function useChatNameForCopy(displayName?: string) {
  const { name, id } = useContext(ChatIdentity);
  return name ?? beingNameForCopy(displayName, id);
}

export const ChatHostContext = createContext<ChatHost | undefined>(undefined);

// Desktop chat styles are scoped to the conversation, including its top-layer menus.
export const ChatOverlayRoot = createContext<HTMLElement | null>(null);

// The shell owns account data and submission. Only the matching Being reply supplies text.
export const ChatFeedback = createContext<{
  accountId?: string;
  beingId?: string;
  replyId?: string;
  form?: (cardKey: string | undefined) => ReactNode;
}>({});

// The shell owns approval decisions. The active conversation only provides a display slot.
export const ChatApprovalSlot = createContext<((slot: HTMLDivElement | null) => void) | null>(null);
