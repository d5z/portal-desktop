export type PortalPhase =
  | 'running'
  | 'stopped'
  | 'starting'
  | 'connected'
  | 'reconnecting'
  | 'stopping'
  | 'external'
  | 'error';

interface PortalMessage {
  message: string;
  messageKey?: keyof typeof import('../locales/portal').messages;
}

export interface PortalState extends PortalMessage {
  phase: PortalPhase;
  pid?: number;
  managed?: boolean;
  runtimePath?: string;
  conflict?: boolean;
  portalName?: string;
  beingEndpoint?: string;
  logs: string[];
}

export interface BackgroundState extends PortalMessage {
  supported: boolean;
  installed: boolean;
  enabled: boolean;
  running: boolean;
  existing: boolean;
  label?: string;
  pid?: number;
}

export type ComputerPermission = 'accessibility' | 'screenRecording';

export type ComputerPermissionStatus =
  | { available: false }
  | { available: true; accessibility: boolean; screenRecording: boolean; screenLocked: boolean };

// Ephemeral, local to the active desktop conversation. Never part of a chat message.
export interface ComputerPointer {
  /** Normalized coordinates inside the shared window. */
  x: number;
  y: number;
  seq: number;
  kind: 'move' | 'click' | 'drag' | 'scroll' | 'input';
}

export const nativePreviewFailures = [
  'permission',
  'window',
  'protected',
  'locked',
  'stream',
  'timeout',
] as const;
export type ComputerPreviewFailure = (typeof nativePreviewFailures)[number] | 'transport';

export interface ComputerPreviewFrame {
  id: string;
  endpoint: string;
  sceneId: string;
  appName: string;
  // Empty during startup, while paused and after a failure.
  image: string;
  live: boolean;
  paused?: boolean;
  unavailable?: boolean;
  reason?: ComputerPreviewFailure;
  pointer?: ComputerPointer;
}

export interface PortalAPI {
  startPortal(): Promise<PortalState>;
  restartPortal(): Promise<PortalState>;
  forceStartPortal(): Promise<PortalState>;
  stopPortal(): Promise<PortalState>;
  openWorkspace(): Promise<void>;
  portalLogReference(): Promise<{ endpoint: string; text: string }>;
  computerHostAccess?(): Promise<Record<ComputerPermission, boolean> | undefined>;
  computerPermissionStatus?(): Promise<ComputerPermissionStatus>;
  requestComputerPermission?(permission: ComputerPermission): Promise<ComputerPermissionStatus>;
  onComputerPreview?(callback: (frame: ComputerPreviewFrame | null) => void): () => void;
  controlComputerPreview?(
    id: string,
    action: 'watch' | 'reveal' | 'dismiss' | 'end',
  ): Promise<void>;
  onPortal(callback: (state: PortalState) => void): () => void;
}
