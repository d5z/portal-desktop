export type PortalPhase =
  | 'running'
  | 'stopped'
  | 'starting'
  | 'connected'
  | 'reconnecting'
  | 'stopping'
  | 'external'
  | 'error';

export interface PortalState {
  phase: PortalPhase;
  pid?: number;
  managed?: boolean;
  runtimePath?: string;
  conflict?: boolean;
  portalName?: string;
  beingEndpoint?: string;
  message: string;
  logs: string[];
}

export interface BackgroundState {
  supported: boolean;
  installed: boolean;
  enabled: boolean;
  running: boolean;
  existing: boolean;
  label?: string;
  pid?: number;
  message: string;
}

export interface PortalAPI {
  startPortal(): Promise<PortalState>;
  restartPortal(): Promise<PortalState>;
  forceStartPortal(): Promise<PortalState>;
  stopPortal(): Promise<PortalState>;
  openWorkspace(): Promise<void>;
  portalLogReference(): Promise<{ endpoint: string; text: string }>;
  openLoom(): Promise<void>;
  onPortal(callback: (state: PortalState) => void): () => void;
}
