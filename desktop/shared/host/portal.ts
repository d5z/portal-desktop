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

export interface PortalAPI {
  startPortal(): Promise<PortalState>;
  restartPortal(): Promise<PortalState>;
  forceStartPortal(): Promise<PortalState>;
  stopPortal(): Promise<PortalState>;
  openWorkspace(): Promise<void>;
  portalLogReference(): Promise<{ endpoint: string; text: string }>;
  onPortal(callback: (state: PortalState) => void): () => void;
}
