import { createContext, type ReactNode } from 'react';
import type { ChatHost } from '../services/chat-host';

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
export type ApprovalReceipt = {
  id: string;
  scene: string;
  epoch: string;
  after: string;
  card: ReactNode;
};
export type ApprovalSlot = { node: HTMLDivElement; remember: (receipt: ApprovalReceipt) => void };
export const ChatApprovalSlot = createContext<((slot: ApprovalSlot | null) => void) | null>(null);
