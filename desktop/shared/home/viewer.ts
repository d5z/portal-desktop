/** This contract carries no URL, cookie or OAuth credential. */
export interface BrowserState {
  ready: boolean;
  can_control: boolean;
  controlled_elsewhere?: boolean;
  controller: string;
  lease_remaining_seconds: number;
  /** Last server-confirmed ownership; local input can be paused while this remains true. */
  owns_control?: boolean;
  view_mode: 'native' | 'page';
  frame_width: number;
  frame_height: number;
  live_view?: { available: boolean; protocol: string };
}
export type BrowserInput =
  | { action: 'native_click' | 'click'; x: number; y: number; button?: number }
  | { action: 'native_scroll' | 'scroll'; x?: number; y?: number; delta_y: number }
  | { action: 'native_key' | 'key'; key: string; modifiers: number }
  | { action: 'native_type' | 'type'; text: string };
export type ViewerEvent =
  | {
      type: 'presentation';
      locale: import('../i18n').HostLocale;
      preview: boolean;
      visible: boolean;
      dark: boolean;
      palette?: import('../theme').DesktopTheme;
      dialoguePreset?: import('../theme').DialogueThemeKey;
    }
  | {
      type: 'stream';
      id: number;
      kind: 'open' | 'close' | 'data';
      data?: Uint8Array;
      sequence?: number;
      code?: number;
    };
export interface ViewerAPI {
  readonly locale?: import('../i18n').Locale;
  request(operation: 'state'): Promise<BrowserState>;
  request(operation: 'control', value: 'claim' | 'renew' | 'release'): Promise<BrowserState>;
  request(operation: 'input', value: BrowserInput): Promise<BrowserState>;
  request(operation: 'frame'): Promise<Uint8Array>;
  request(operation: 'connect'): Promise<number>;
  request(operation: 'disconnect' | 'ready' | 'expand' | 'painted' | 'failed'): Promise<void>;
  send(id: number, data: Uint8Array): void;
  ack(id: number, sequence: number): void;
  subscribe(callback: (event: ViewerEvent) => void): () => void;
}

declare global {
  interface Window {
    homeViewer?: ViewerAPI;
  }
}
