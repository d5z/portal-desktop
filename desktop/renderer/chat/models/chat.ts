import type { ModelLimitTitle } from './model-limit';
import type { LlmConfig, ConfigResult } from '../../../shared/llm';
import type { Run, MessageScene } from '../../shared/models/chat-activity';
import { UISnapshotStore } from '../../shared/intelligent-ui/snapshots';
import {
  readIntelligentUIPreference,
  saveIntelligentUIPreference,
} from '../../shared/intelligent-ui/context';
import type { WorkPlanDraft } from '../../shared/models/work-plan-draft';
import { Store } from '../../shared/models/store';
import { BeingModel } from './being-model';
import { appendComposerDraft } from './composer-commands';
import { messageScene, type HistoryScope } from './scenes';

import { chatHistoryLimit } from '../../../shared/chat/history';

export type ChatPanel = 'model' | 'being' | 'privacy' | null;

export interface Attachment {
  name: string;
  type: string;
  size: number;
  base64: string;
  /** Desktop files are structured-cloned to IndexedDB without Base64 expansion. */
  blob?: Blob;
  /** Composer-only object URL; excluded from persisted queue rows. */
  previewUrl?: string;
  loading?: boolean;
  uploadProgress?: import('../attachments/services/transfer').UploadProgress;
  sourceToken?: string;
  uploadKey?: string;
  recoveryHash?: string;
  attachmentId?: string;
  jobId?: string;
}
export type PendingAttachment = Attachment & { draftId: number };
export interface Message extends MessageScene {
  kind: 'message';
  id: string;
  turnId?: string;
  feedbackDraftId?: string;
  /** Shared by speech fragments before the same reply boundary. */
  replyId?: string;
  /** Local question that opened this reply stream. */
  requestMessageId?: string;
  /** A second segment followed an unverified stop on this shared reader. */
  uncertainBoundary?: boolean;
  /** Original message IDs represented by a combined display bubble. */
  sourceMessageIds?: string[];
  subagentReceipts?: import('../../../shared/subagent/tasks').SceneTask[];
  role: 'user' | 'being' | 'system';
  /** Transport-confirmed source. Older history can omit this. */
  proactive?: boolean;
  text: string;
  streaming: boolean;
  /** Text emitted before the same reply resumes reasoning or tool work. */
  interim?: boolean;
  timestamp: string;
  createdAt?: number;
  historySeq?: number;
  replyFailure?: import('../history/history-cache').HistoryMessage['replyFailure'];
  // The canonical body is in HistoryCache. Keep identity and the index label.
  archived?: boolean;
  historyContentError?: boolean;
  persistedFrom?: 'final' | 'act_talk' | 'partial';
  persistedStreamId?: string;
  connectorRecords?: import('../../../shared/chat/connectors').ChatConnectorRecord[];
  /** Authoritative history content, applied after live rendering finishes. */
  persistedText?: string;
  label: string;
  consecutive: boolean;
  attachmentRef?: string;
  localDocumentNames?: string[];
  documentSync?: import('../attachments/services/document-sync').DocumentSync;
  imageSource?: 'caption' | 'client_ref';
  missingImage?: boolean;
  imageDelivered?: boolean;
  attachmentViews?: import('../attachments/services/messages').AttachmentMessage[];
  attachmentEndpoint?: string;
  attachmentUploads?: {
    name: string;
    size: number;
    mime?: string;
    direct?: boolean;
    blob?: Blob;
    progress?: import('../attachments/services/transfer').UploadProgress;
  }[];
  retry?: () => void | Promise<void>;
  attachmentOnly?: boolean;
  retryLabel?: string;
  modelLimit?: ModelLimitTitle;
  notice?: 'stop' | 'network' | 'timeout' | 'rejected';
  statusRunId?: string;
  /** Message whose bubble owns this feedback. Without one, the notice stays in the timeline. */
  statusMessageId?: string;
  queued?: boolean;
  queuePhase?: 'queued' | 'preparing' | 'sending' | 'failed';
  queueBusy?: boolean;
  reorderFailed?: boolean;
  queueNoticeTone?: 'neutral' | 'error';
  queueNotice?: string;
  deliveryFailure?: string;
  queueHttpStatus?: number;
  queuedFileRecovery?: { replace?: (file: File) => Promise<void> };
  reviewQueued?: () => Promise<void>;
  resendUnconfirmed?: () => Promise<void>;
  cancelQueued?: () => void;
  canInterruptQueued?: boolean;
  resumeQueued?: () => Promise<void>;
  interruptQueued?: () => void | Promise<void>;
  queuedDraft?: string;
  editQueued?: (text: string, mode?: 'draft' | 'save') => Promise<boolean>;
  moveQueued?: (offset: number) => void | Promise<void>;
  reorderQueued?: (targetId: string) => void | Promise<void>;
}
export type ChatItem =
  | Message
  | Run
  | ({
      kind: 'separator';
      id: string;
      text: string;
      historySeq?: number;
      createdAt?: number;
      marker?: boolean;
      yielded?: boolean;
      handoffMarker?: boolean;
      stopMarker?: boolean;
      continuationMarker?: boolean;
      continuationTurn?: string;
      interruptStartedAt?: number;
    } & MessageScene);
export interface Soul {
  name?: string;
  role?: string;
  quote?: string;
  born?: string;
  status?: string;
  [key: string]: unknown;
}
class ChatEnvironment extends Store {
  readonly params: URLSearchParams;
  readonly desktop: boolean;
  readonly embedded: boolean;
  constructor(readonly host?: import('../../shared/services/chat-host').ChatHost) {
    super();
    this.params = host?.params ?? new URLSearchParams(location.search);
    this.desktop = !!host || location.protocol === 'beings:';
    this.embedded = !!host || (typeof window !== 'undefined' && window.parent !== window);
  }
}

export class ChatState extends ChatEnvironment {
  // Text and reasoning frames update live rows only. Every other notification
  // invalidates the settled rows as well, including history reconciliation.
  historyRevision = 0;
  readonly frameChanged = this.changed;
  readonly desktopSends = new Map<string, string>();
  constructor(
    readonly beingModel = new BeingModel(),
    host?: ChatEnvironment['host'],
  ) {
    super(host);
    this.changed = () => {
      this.historyRevision++;
      this.frameChanged();
    };
  }

  private epoch: string | null = null;
  get historyEpoch() {
    return this.epoch;
  }
  set historyEpoch(epoch: string | null) {
    if (this.epoch === epoch) return;
    this.epoch = epoch;
    this.workPlanDrafts = new Map();
    this.uiSnapshotStore = new UISnapshotStore();
    this.intelligentUISnapshots = {};
  }
  historyLoading = true;
  historyRefreshing = false;
  historyLoadFailed = false;
  intelligentUISnapshots: Record<string, string> = {};
  private uiSnapshotStore = new UISnapshotStore();
  intelligentUIStorageKey(scope: string, sceneId?: string, messageId?: string | number) {
    // Keep existing keys for servers without epochs. Both surfaces and message
    // blocks may reuse the same identifiers after a history reset.
    const key = [
      this.historyEpoch ? [scope, this.historyEpoch] : scope,
      this.soul.being_id || this.name,
      sceneId || 'global',
    ];
    if (messageId !== undefined) key.push(messageId);
    return JSON.stringify(key);
  }
  recordIntelligentUISnapshot(scene: string, text: string, active = false) {
    const selected = this.uiSnapshotStore.record(scene, text, active);
    if (selected === undefined || selected === this.intelligentUISnapshots[scene]) return;
    this.intelligentUISnapshots[scene] = selected;
    if (this.intelligentUIForMessage && scene === (this.currentScene.sceneId || 'global'))
      this.frameChanged();
  }
  workPlanDrafts = new Map<string, WorkPlanDraft>();
  workSplits?: {
    sceneId: string;
    progress: import('../../../shared/work/split').WorkSceneProgress | null;
    unavailable?: boolean;
  };
  visibleWorkCommand = '';
  desktopThemeContext?: import('../../../shared/theme').BeingThemeProposal;
  workPluginActive = false;
  intelligentUIEnabled = readIntelligentUIPreference();
  permissionMode?: import('../../../shared/security').PermissionMode;
  permissionMenuOpen = false;
  get intelligentUITargetSnapshot() {
    if (this.intelligentUIForMessage)
      return this.intelligentUISnapshots[this.currentScene.sceneId || 'global'];
  }
  // The selected scene and its stream refer to the same draft, including the
  // one-message UI choice. Switching scenes only changes this reference.
  composer: {
    text: string;
    intelligentUI: boolean;
    themeDraftPrompt?: string;
    saveDraft?: (text: string) => void;
    draftError?: 'save' | 'restore';
    saveRecovery?: (text: string) => void;
  } = {
    text: '',
    intelligentUI: false,
  };
  get draft() {
    return this.composer.text;
  }
  set draft(value: string) {
    this.updateComposerText(value);
    this.composer.saveDraft?.(value);
  }
  // Submission resets the live editor before the outbox has committed the handoff.
  updateComposerText(value: string) {
    this.composer.text = value;
    this.composer.saveRecovery?.(value);
    if (!value) this.composer.saveRecovery = undefined;
    if (this.composer.themeDraftPrompt && !value.includes(this.composer.themeDraftPrompt))
      this.composer.themeDraftPrompt = undefined;
  }
  appendDraft(text: string) {
    this.draft = appendComposerDraft(this.draft, text);
    this.changed();
  }
  get intelligentUIForMessage() {
    return this.intelligentUIEnabled && this.composer.intelligentUI;
  }
  setIntelligentUIForMessage(enabled: boolean) {
    this.composer.intelligentUI = this.intelligentUIEnabled && enabled;
    this.changed();
  }
  setIntelligentUIEnabled(enabled: boolean) {
    this.intelligentUIEnabled = enabled;
    if (!enabled) this.composer.intelligentUI = false;
    saveIntelligentUIPreference(enabled);
    this.changed();
  }
  items: ChatItem[] = [];
  historyLimit = chatHistoryLimit(Number(this.params.get('history_limit')));
  subagentReady = false;
  subagentConfigured?: boolean;
  subagentEnabled?: boolean;
  sceneTasks: import('../../../shared/subagent/tasks').SceneTask[] = [];
  sceneNames: Record<string, string> = {};
  currentScene: MessageScene = {
    ...messageScene(Object.fromEntries(this.params)),
    ...(this.params.get('scene_strict') === '1' ? { strict: true } : {}),
  };
  readonly mainSceneId = this.params.get('main_scene_id');
  get isMainChat() {
    return !this.mainSceneId || this.currentScene.sceneId === this.mainSceneId;
  }
  get canRequestFeedback() {
    return this.desktop && this.isMainChat && !!this.host?.actions.requestFeedbackDraft;
  }
  activeScene: MessageScene = this.currentScene;
  historyScope: HistoryScope =
    this.currentScene.sceneId && this.params.get('scene_scope') !== 'all' ? 'current' : 'all';
  private sbsVisibility = new Map<string, boolean>();
  private get sbsVisibilityKey() {
    const params = this.params;
    const endpoint =
      params.get('chat_cache_scope') || params.get('history_scope') || location.origin;
    return `beings:scene-sbs:${JSON.stringify([endpoint, this.currentScene.sceneId || ''])}`;
  }
  get showSbsMessages(): boolean {
    const key = this.sbsVisibilityKey;
    if (!this.sbsVisibility.has(key)) {
      let saved: string | null = null;
      try {
        saved = localStorage.getItem(key);
      } catch {}
      this.sbsVisibility.set(
        key,
        saved === 'true' ||
          (saved !== 'false' &&
            (!this.currentScene.sceneId ||
              (this.params.has('portal_session') &&
                this.currentScene.sceneId === this.mainSceneId))),
      );
    }
    return this.sbsVisibility.get(key)!;
  }
  setShowSbsMessages(show: boolean) {
    const key = this.sbsVisibilityKey;
    this.sbsVisibility.set(key, show);
    try {
      localStorage.setItem(key, String(show));
    } catch {}
    this.changed();
  }
  name = this.params.get('name') || 'being';
  // Heart and the Web shell can update this label without changing legacy scene or storage keys.
  displayName?: string;
  soul: Soul = {};
  files: PendingAttachment[] = [];
  queued = 0;
  sendWillQueue = false;
  canInterruptQueue = false;
  thinking = false;
  // The transport owns the turn before the POST has received response headers.
  sendingMessageId: string | undefined;
  streaming = false;
  sbsStreamingOrigin?: string;
  sbsActivityPhase?: string;
  stopping = false;
  attachmentPending = false;
  connection = 'connecting';
  banner = '';
  toastHosted = false;
  dotClass = 'reconnecting';
  sbsEnabled = true;
  sbsKnown = false;
  resetScroll = 0;
  config: LlmConfig = {};
  configStatus = '';
  configStatusClass = '';
  configLoading = false;
}
export interface ChatSendOptions {
  feedbackDraftId?: string;
  mode?: 'interrupt';
  preserveComposer?: boolean;
  onAdmission?: (accepted: boolean) => void;
  intelligentUI?: boolean;
  uiAction?: import('../../shared/intelligent-ui/surfaces').UIInteraction;
  uiSnapshot?: string;
  workDispatch?: { itemId: string; id: string };
  workChoice?: string;
  themeDraftPrompt?: string;
}

export interface ChatRuntime {
  attachmentViewsLoaded(message: Message, views: NonNullable<Message['attachmentViews']>): void;
  updateSceneTasks(
    tasks: import('../../../shared/subagent/tasks').SceneTask[],
    subagentReady?: boolean,
  ): void;
  start(): Promise<void>;
  selectScene(scene: MessageScene, scope?: HistoryScope): Promise<void>;
  dispose(): void;
  send(text: string, files?: Attachment[] | null, options?: ChatSendOptions): Promise<void>;
  stopCurrentTurn(): Promise<void>;
  handleFiles(files: Iterable<File>): void;
  removePending(index: number): void;
  loadLlmConfig(): Promise<void>;
  applyConfigChange(patch: Record<string, string | number | boolean>): Promise<ConfigResult | null>;
  toggleSbs(): Promise<void>;
  loadSbsState(): Promise<boolean | undefined>;
  revealHistory(rows: import('../history/history-cache').HistoryMessage[]): void;
  rememberConnectorRecord(
    seq: number,
    record: import('../../../shared/chat/connectors').ChatConnectorRecord,
  ): void;
  observeTranscript(ids: string[], following: () => boolean): () => void;
  hydrateTranscript?(ids: string[], signal?: AbortSignal): Promise<void>;
  loadOlderHistory(before?: number, signal?: AbortSignal): Promise<number | null>;
  loadHistoryTarget(seq: number, sceneId: string, refresh?: boolean): Promise<boolean>;
  legacyHistoryAvailable(): Promise<boolean>;
  importLegacyHistory(): Promise<{ importedCount: number; skippedCount: number }>;
  historySearchCache(): import('../history/history-cache').HistoryCache;
  refreshHistory(options?: { refreshName?: boolean }): Promise<void>;
  refreshOnRegainedAttention(): Promise<void>;
  request(path: string, init?: RequestInit): Promise<Response>;
}
export interface RuntimeOptions {
  connection?: {
    api: string;
    token: string;
    relaySecret?: string;
    portalFetch?: (input: string, init: RequestInit) => Promise<Response>;
  };
  onSceneActivity?(
    activity: Record<string, import('../../../shared/chat/activity').ChatSceneActivity>,
    outbox?: Record<string, import('../../../shared/chat/activity').SceneOutbox>,
    failedTasks?: Record<string, string[]>,
  ): void;
  onHistoryEpochChanged?(): void;
  onHistoryRows?(rows: import('../history/history-cache').HistoryMessage[]): void;
  onSbs?(enabled: boolean): void;
  onConnection?(state: string): void;
  onBeingName?(name: string): void;
  onWorkUncertain?(sceneId?: string): void;
  onHomeConflict?(): void;
  beforeSend?(text: string): Promise<((ok: boolean) => void) | undefined>;
}
