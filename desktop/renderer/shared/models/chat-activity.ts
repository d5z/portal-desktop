export interface MessageScene {
  sceneId?: string;
  sceneLabel?: string;
  legacySceneId?: string;
  strict?: boolean;
}

// A stream can end mid-marker on any frame. Keep the source text intact for replay and export.
export function displayReasoning(text: string) {
  return text.replace(/\[rs1:[^\]]*\]?/g, '…');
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
  readDetail?: () => Promise<ActivityDetail>;
  inputDetail?: string;
  resultDetail?: string;
  nextAction?: string;
  exitCode?: number;
  durationMs?: number;
  outputTruncated?: boolean;
  totalOutputBytes?: number;
  artifactPath?: string;
  workspaceFile?: import('../../../shared/home/connectors').ConnectorImportReceipt;
  personalReference?: string;
  personalStatusOnly?: boolean;
  connectorAction?: import('../../../shared/chat/connectors').ChatConnectorAction;
  connectorActions?: import('../../../shared/chat/connectors').ChatConnectorAction[];
  workspaceError?: string;
  done?: boolean;
  error?: boolean;
  duration?: number;
  ts?: number;
}
export type ActivityDetail = Pick<
  ActivityEntry,
  'inputDetail' | 'resultDetail' | 'text' | 'nextAction'
>;
export interface ReplyWaitDiagnostics {
  httpStatus?: number;
  boundary?: 'message-stop' | 'sse-eof' | 'stream-finished' | 'history-recovery';
  lastEvent?: { type: string; at: number; source: 'sse' | 'replay' };
  history?: { at: number; failed: boolean };
  active?: {
    at: number;
    status?: number;
    state: 'idle' | 'running' | 'finished' | 'unavailable';
    streamId?: string;
    sceneId?: string;
  };
}
export interface Run extends MessageScene {
  kind: 'run';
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
  /** Human activity observed without a locally submitted request. */
  remoteReply?: boolean;
  waitingForReply?: boolean;
  replyWait?: ReplyWaitDiagnostics;
  /** A final reply was observed, independently of the display label. */
  replyConfirmed?: boolean;
  status?: import('../../../shared/chat/activity').ChatSceneActivity;
  scheduling?: { hint: string; tasks: import('../../../shared/subagent/tasks').SceneTask[] };
  stopHistorySeq?: number;
  outcome?: 'stopped' | 'error' | 'timeout' | 'done';
}
