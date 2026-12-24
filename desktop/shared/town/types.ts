import type { TownQuery, TownResult } from '../../../plugins/sdk';
import type { WindowAPI } from '../host/window';
import type { ToolLibraryAPI } from '../host/tools';
import type { HomeAPI } from '../home/api';

export type { TownKind, TownQuery, TownResult } from '../../../plugins/sdk';

export interface SeedFilters {
  q: string;
  domain: string;
  tag: string;
  kit: string;
  lifecycle: string;
}
export type TownChannel = 'bonfire' | 'mail' | 'firesides';
export type TownLiveFailure =
  | 'networkError'
  | 'sseMissing'
  | 'sseIdentityMismatch'
  | 'sseInvalidClient'
  | 'sseMissingHello'
  | number;
export type TownLiveIssue =
  | { kind: 'auth-error'; traceId?: string }
  | { kind: 'reconnecting'; traceId: string; failure: TownLiveFailure };

export interface TownLiveState {
  phase: 'unpaired' | 'connecting' | 'connected' | 'reconnecting' | 'auth-error';
  generation: number;
  revision: number;
  sync: number;
  // Canonical town_id on current servers; legacy being_id on older servers.
  beingId?: string;
  display?: string;
  message: string;
  issue?: TownLiveIssue;
  versions: Record<TownChannel, number>;
  // Per-room counters let the renderer identify which fireside changed while
  // keeping message bodies in the main process.
  firesideVersions?: Record<string, number>;
}
export type TownPost =
  | { kind: 'bonfire'; content: string; replyTo?: number }
  | { kind: 'dm'; recipient: string; content: string; replyTo?: string }
  | { kind: 'fireside'; firesideId: string; content: string; replyTo?: number };

export type TownSendResult = TownResult & { acceptedOnly?: boolean };
export interface TownPending {
  id: string;
  input: TownPost;
  acceptedOnly?: boolean;
}

export interface TownAPI {
  town(query: TownQuery): Promise<TownResult>;
  townLive(): Promise<TownLiveState>;
  reconnectTown(): Promise<void>;
  onTownLive(callback: (state: TownLiveState) => void): () => void;
  readonly townSendReview?: true;
  sendTown(
    input: TownPost,
    sender: { beingId: string; generation: number },
  ): Promise<TownSendResult>;
  pendingTownPosts?(
    sender: { beingId: string; generation: number },
    dismissId?: string,
  ): Promise<TownPending[]>;
  townAuth(): Promise<{
    configured: boolean;
    beingId?: string;
    pairedBeingId?: string;
    display?: string;
    suggestedBeingId?: string;
    chatBeing?: string;
    warning?: string;
  }>;
  autoPairTown(input: { requestId: string; beingId: string }): Promise<void>;
  cancelTownPair(requestId: string): Promise<boolean>;
  pairTown(input: { beingId: string; code: string }): Promise<void>;
  saveTownToken(token: string): Promise<void>;
  openTownLink(route: string): Promise<void>;
}

/** Capabilities consumed by Town on both desktop and Web. */
export interface TownServices
  extends TownAPI, ToolLibraryAPI, Pick<WindowAPI, 'copyText' | 'openBrowser'> {
  home?: HomeAPI;
}
