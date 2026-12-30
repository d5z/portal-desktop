export const CLIPBOARD_TEXT_MAX_LENGTH = 16 * 1024 * 1024;

export interface ConfirmationPrompt {
  title: string;
  message: string;
  detail?:
    | string
    | {
        intro: string;
        entries: { id: number; heading: string; text: string }[];
      };
  buttons: string[];
  checkboxLabel?: string;
}

export interface ConfirmationAnswer {
  response: number;
  checkboxChecked: boolean;
}
export type ChatEditCommand = 'cut' | 'copy' | 'paste';

export type FloatingComposerPlacement = { growUp: boolean; growLeft: boolean; glass: boolean };

export interface BrowserState {
  download?:
    { status: 'progressing' | 'cancelled' | 'interrupted' } | { status: 'completed'; path: string };
  open: boolean;
  address: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  error?: string;
}

export type BrowserAction = 'back' | 'forward' | 'reload' | 'stop' | 'external' | 'close';

export interface BrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
}

export interface WindowAPI {
  revealRunningApp?(): Promise<void>;
  onWindowFullscreen(callback: (fullscreen: boolean) => void): () => void;
  confirmationPending?(): Promise<(ConfirmationPrompt & { id: string }) | null>;
  answerConfirmation?(id: string, answer: ConfirmationAnswer): Promise<void>;
  onConfirmationChanged?(callback: () => void): () => void;
  floatingComposer?(enabled: boolean): Promise<string | undefined>;
  layoutFloatingComposer?(
    expanded: boolean,
    height: number,
  ): Promise<FloatingComposerPlacement | undefined>;
  moveFloatingComposer?(dx: number, dy: number): Promise<void>;
  showFloatingComposerChat?(): Promise<void>;
  onFloatingComposerPlacement?(
    callback: (placement: FloatingComposerPlacement) => void,
  ): () => void;
  onFloatingComposerClosed?(callback: () => void): () => void;
  browserState(): Promise<BrowserState>;
  openBrowser(url?: string): Promise<void>;
  copyText(text: string): Promise<void>;
  copyImage(data: ArrayBuffer, mime: string): Promise<void>;
  editChat(command: ChatEditCommand): Promise<boolean>;
  editSelection(command: ChatEditCommand): Promise<boolean>;
  browserAction(action: BrowserAction): Promise<void>;
  browserBounds(bounds: BrowserBounds): Promise<void>;
  onBrowser(callback: (state: BrowserState) => void): () => void;
}
