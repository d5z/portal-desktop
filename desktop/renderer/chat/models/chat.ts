import { UISnapshotStore } from '../../shared/intelligent-ui/snapshots';
import { readIntelligentUIPreference, saveIntelligentUIPreference } from "../../shared/intelligent-ui/context";
import { Store } from "../../shared/models/store";
import { BeingModel } from "./being-model";
import { appendComposerDraft } from "./composer-commands";
import { messageScene, type HistoryScope, type MessageScene } from "./scenes";
import { chatHistoryLimit } from '../../../shared/chat-history';

export type ChatPanel = "model" | "being" | "privacy" | null;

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
  attachmentId?: string;
  jobId?: string;
  resultId?: string;
  parseFailed?: boolean;
  forceParse?: boolean;
}
export interface Message extends MessageScene {
  kind: "message";
  id: string;
  turnId?: string;
  /** Shared by speech fragments before the same reply boundary. */
  replyId?: string;
  /** Original message IDs represented by a combined display bubble. */
  sourceMessageIds?: string[];
  subagentReceipts?: import("../../../shared/subagent").SceneTask[];
  role: "user" | "being" | "system";
  /** Transport-confirmed source. Older history can omit this. */
  proactive?: boolean;
  text: string;
  streaming: boolean;
  /** Text emitted before the same reply resumes reasoning or tool work. */
  interim?: boolean;
  timestamp: string;
  createdAt?: number;
  historySeq?: number;
  historyContentError?: boolean;
  persistedFrom?: "final" | "act_talk" | "partial";
  persistedStreamId?: string;
  connectorRecords?: import('../../../shared/chat-connectors').ChatConnectorRecord[];
  /** Authoritative history content, applied after live rendering finishes. */
  persistedText?: string;
  label: string;
  consecutive: boolean;
  attachmentViews?: import("../attachments/services/messages").AttachmentMessage[];
  attachmentEndpoint?: string;
  attachmentUploads?: {name:string; size:number; mime?:string; blob?:Blob; progress?: import('../attachments/services/transfer').UploadProgress}[];
  retry?: () => void | Promise<void>;
  retryLabel?: string;
  notice?: 'stop';
  statusRunId?: string;
  /** Message whose bubble owns this feedback. Without one, the notice stays in the timeline. */
  statusMessageId?: string;
  queued?: boolean;
  queuePhase?: 'queued' | 'preparing' | 'sending' | 'failed';
  queueBusy?: boolean;
  queueNoticeTone?: 'neutral' | 'error';
  queueNotice?: string;
  cancelQueued?: () => void;
  canInterruptQueued?: boolean;
  interruptQueued?: () => void | Promise<void>;
  setQueuedEditing?: (editing: boolean) => boolean;
  editQueued?: (text: string) => boolean | Promise<boolean>;
  moveQueued?: (offset: number) => void | Promise<void>;
  reorderQueued?: (targetId: string) => void | Promise<void>;
}
export interface ActivityEntry {
  type: string;
  id?: string;
  toolCallId?: string;
  name?: string;
  label?: string;
  arg?: string;
  preview?: string;
  text?: string;
  result?: string;
  inputDetail?: string;
  resultDetail?: string;
  nextAction?: string;
  exitCode?: number;
  durationMs?: number;
  outputTruncated?: boolean;
  totalOutputBytes?: number;
  artifactPath?: string;
  workspaceFile?: import('../../../shared/connector-resources').ConnectorImportReceipt;
  connectorAction?: import('../../../shared/chat-connectors').ChatConnectorAction;
  connectorActions?: import('../../../shared/chat-connectors').ChatConnectorAction[];
  workspaceError?: string;
  done?: boolean;
  error?: boolean;
  duration?: number;
  ts?: number;
}
export interface ReplyWaitDiagnostics {
  httpStatus?: number;
  boundary?: 'message-stop' | 'sse-eof' | 'stream-finished' | 'history-recovery';
  lastEvent?: { type: string; at: number; source: 'sse' | 'replay' };
  history?: { at: number; failed: boolean };
  active?: { at: number; status?: number; state: 'idle' | 'running' | 'finished' | 'unavailable'; streamId?: string; sceneId?: string };
}
export interface Run extends MessageScene {
  kind: "run";
  /** Explicit autonomous origin; a missing scene alone is not evidence of SBS. */
  autonomousOrigin?: string;
  streamId?: string;
  id: string;
  entries: ActivityEntry[];
  start: number;
  end?: number;
  label: string;
  hint: string;
  context?: string;
  arg: string;
  /** Anchor activity above the first reply, or after the question before a reply arrives. */
  progressMessageId?: string;
  waitingForReply?: boolean;
  replyWait?: ReplyWaitDiagnostics;
  /** A final reply was observed, independently of the display label. */
  replyConfirmed?: boolean;
  status?: import("../../../shared/chat-activity").ChatSceneActivity;
  scheduling?: { hint: string; tasks: import("../../../shared/subagent").SceneTask[] };
  stopHistorySeq?: number;
  outcome?: "stopped" | "error" | "timeout" | "done";
}
export type ChatItem =
  | Message
  | Run
  | ({ kind: "separator"; id: string; text: string; historySeq?: number; createdAt?: number;
       marker?: boolean; handoffMarker?: boolean; stopMarker?: boolean;
       continuationMarker?: boolean; continuationTurn?: string; interruptStartedAt?: number } & MessageScene);
export interface Preset {
  base_url?: string;
  api?: string;
  id: string;
  label: string;
  model: string;
  provider: string;
  has_key?: boolean;
}
export interface LlmConfig {
  history?: { provider: string; model: string }[];
  has_api_key?: boolean;
  oauth_connected?: boolean;
  enabled?: boolean;
  base_url?: string;
  api?: string;
  model?: string;
  provider?: string;
  presets?: Preset[];
  thinking?: string;
  temperature?: number;
  sbs_enabled?: boolean;
}
export interface ConfigResult {
  ok?: boolean;
  needs_key?: boolean;
  error?: string;
  config?: LlmConfig;
  rolled_back?: boolean;
  http_status?: number;
  route?: string;
  model?: string;
  base_url?: string;
  candidates?: string[];
}
export interface Soul {
  name?: string;
  role?: string;
  quote?: string;
  born?: string;
  status?: string;
  [key: string]: unknown;
}
export class ChatState extends Store {
  // Text and reasoning frames update live rows only. Every other notification
  // invalidates the settled rows as well, including history reconciliation.
  historyRevision = 0;
  readonly frameChanged = this.changed;
  constructor(readonly beingModel = new BeingModel()) {
    super();
    this.changed = () => {
      this.historyRevision++;
      this.frameChanged();
    };
  }

  historyLoading = true;
  historyRefreshing = false;
  historyLoadFailed = false;
  intelligentUISnapshots: Record<string, string> = {};
  private uiSnapshotStore = new UISnapshotStore();
  recordIntelligentUISnapshot(scene: string, text: string, active = false) {
    const selected = this.uiSnapshotStore.record(scene, text, active);
    if (selected !== undefined) this.intelligentUISnapshots[scene] = selected;
  }
  workSplits?: { sceneId: string; progress: import('../../../shared/work/split').WorkSceneProgress | null; unavailable?: boolean };
  visibleWorkCommand = '';
  desktopThemeContext?: import('../../../shared/being-theme').BeingThemeProposal;
  workPluginActive = false;
  intelligentUIEnabled = readIntelligentUIPreference();
  permissionMode?: import('../../../shared/security').PermissionMode;
  permissionMenuOpen = false;
  get intelligentUITargetTitle(): string {
    try { return JSON.parse(this.intelligentUISnapshots[this.currentScene.sceneId || 'global'] || '{}').title || ''; }
    catch { return ''; }
  }
  // The selected scene and its stream refer to the same draft, including the
  // one-message UI choice. Switching scenes only changes this reference.
  composer = { text: "", intelligentUI: false };
  get draft() { return this.composer.text; }
  set draft(value: string) { this.composer.text = value; }
  appendDraft(text: string) {
    this.draft = appendComposerDraft(this.draft, text);
    this.changed();
  }
  get intelligentUIForMessage() { return this.intelligentUIEnabled && this.composer.intelligentUI; }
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
  historyEpoch: string | null = null;
  items: ChatItem[] = [];
  historyLimit = chatHistoryLimit(Number(new URLSearchParams(location.search).get('history_limit')));
  subagentReady = false;
  subagentConfigured?: boolean;
  subagentEnabled?: boolean;
  sceneTasks: import('../../../shared/subagent').SceneTask[] = [];
  sceneNames: Record<string, string> = {};
  currentScene: MessageScene = { ...messageScene(Object.fromEntries(new URLSearchParams(location.search))), ...(new URLSearchParams(location.search).get("scene_strict") === "1" ? { strict: true } : {}) };
  readonly mainSceneId = new URLSearchParams(location.search).get('main_scene_id');
  activeScene: MessageScene = this.currentScene;
  historyScope: HistoryScope = this.currentScene.sceneId && new URLSearchParams(location.search).get("scene_scope") !== "all" ? "current" : "all";
  private sbsVisibility = new Map<string, boolean>();
  private get sbsVisibilityKey() {
    const params = new URLSearchParams(location.search);
    const endpoint = params.get("chat_cache_scope") || params.get("history_scope") || location.origin;
    return `beings:scene-sbs:${JSON.stringify([endpoint, this.currentScene.sceneId || ""])}`;
  }
  get showSbsMessages(): boolean {
    const key = this.sbsVisibilityKey;
    if (!this.sbsVisibility.has(key)) {
      let saved: string | null = null;
      try { saved = localStorage.getItem(key); } catch {}
      this.sbsVisibility.set(key, saved === "true" || (saved !== "false" && !this.currentScene.sceneId));
    }
    return this.sbsVisibility.get(key)!;
  }
  setShowSbsMessages(show: boolean) {
    const key = this.sbsVisibilityKey;
    this.sbsVisibility.set(key, show);
    try { localStorage.setItem(key, String(show)); } catch {}
    this.changed();
  }
  name = new URLSearchParams(location.search).get("name") || "being";
  soul: Soul = {};
  files: Attachment[] = [];
  queued = 0;
  sendWillQueue = false;
  canInterruptQueue = false;
  thinking = false;
  streaming = false;
  sbsStreamingOrigin?: string;
  sbsActivityPhase?: string;
  stopping = false;
  attachmentPending = false;
  connection = "connecting";
  banner = "";
  toastHosted = false;
  dotClass = "reconnecting";
  sbsEnabled = true;
  sbsKnown = false;
  resetScroll = 0;
  config: LlmConfig = {};
  configStatus = "";
  configStatusClass = "";
  configLoading = false;
}
export interface ChatSendOptions {
  mode?: 'interrupt';
  preserveComposer?: boolean;
  onAdmission?: (accepted: boolean) => void;
  intelligentUI?: boolean;
  uiAction?: import('../../shared/intelligent-ui/surfaces').UIInteraction;
  uiSnapshot?: string;
  workDispatch?: { itemId: string; id: string };
}

export interface ChatRuntime {
  updateSceneTasks(tasks: import("../../../shared/subagent").SceneTask[], subagentReady?: boolean): void;
  start(): Promise<void>;
  selectScene(scene: MessageScene, scope?: HistoryScope): Promise<void>;
  dispose(): void;
  send(text: string, files?: Attachment[] | null, options?: ChatSendOptions): Promise<void>;
  stopCurrentTurn(): Promise<void>;
  handleFiles(files: Iterable<File>): void;
  removePending(index: number): void;
  loadLlmConfig(): Promise<void>;
  applyConfigChange(
    patch: Record<string, string | number | boolean>,
  ): Promise<ConfigResult | null>;
  toggleSbs(): Promise<void>;
  loadSbsState(): Promise<boolean | undefined>;
  revealHistory(rows: import("../history/history-cache").HistoryMessage[]): void;
  rememberConnectorRecord(seq: number, record: import('../../../shared/chat-connectors').ChatConnectorRecord): void;
  loadOlderHistory(before?: number): Promise<number>;
  loadHistoryTarget(seq: number, sceneId: string, refresh?: boolean): Promise<boolean>;
  legacyHistoryAvailable(): Promise<boolean>;
  importLegacyHistory(): Promise<void>;
  historySearchCache(): import('../history/history-cache').HistoryCache;
  refreshHistory(): Promise<void>;
  refreshOnRegainedAttention(): Promise<void>;
  request(path: string, init?: RequestInit): Promise<Response>;
}
export interface RuntimeOptions {
  connection?: { api: string; token: string; relaySecret?: string };
  onSceneActivity?(activity: Record<string, import("../../../shared/chat-activity").ChatSceneActivity>): void;
  onHistoryEpochChanged?(): void;
  onHistoryRows?(rows: import('../history/history-cache').HistoryMessage[]): void;
  onSbs?(enabled: boolean): void;
  onConnection?(state: string): void;
  onBeingName?(name: string): void;
  onWorkUncertain?(sceneId?: string): void;
  onHomeConflict?(): void;
  beforeSend?(text: string): Promise<((ok: boolean) => void) | undefined>;
}
