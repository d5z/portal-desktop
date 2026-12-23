import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { Duplex } from 'node:stream';
import { PreviewPipe } from './preview-pipe';
import type { ComputerPointer, ComputerPreviewFailure } from '../../shared/host/portal';
import { managedRuntimeEnvironment } from '../platform/runtime-environment';
import { maxComputerImageBase64 } from '../../shared/capabilities/limits';

export interface ComputerSnapshot {
  id: string;
  app: { name: string; pid: number; bundle_id?: string };
  window: { id: number; title: string };
  truncated?: boolean;
  nextOffset?: number;
  offset?: number;
  matchedCount?: number;
  allMatchesEnabled?: boolean;
  scanTruncated?: boolean;
  focusedElementId?: number;
  treeDiff?: boolean;
  baseSnapshotId?: string;
  removedIndexes?: number[];
  changed?: number;
  added?: number;
  removed?: number;
  rootElement?: number;
  subtreeRoots?: number[];
  elements: {
    index: number;
    parent?: number;
    ancestors?: { index: number; name: string }[];
    role: string;
    name?: string;
    value?: string;
    url?: string;
    linkText?: string;
    enabled?: boolean;
    focused?: boolean;
    actions?: string[];
  }[];
}

export interface ComputerResult {
  app?: ComputerSnapshot['app'];
  previewWindowId?: number;
  snapshot?: ComputerSnapshot;
  windows?: { id: number; title: string }[];
  screenshot?: { data: string; mimeType: 'image/jpeg' | 'image/png' };
  screenshotStatus?: { state: string; message?: string };
  action?: {
    path?: string;
    skipped?: 'not_empty';
    draftStatus?: 'verified' | 'preserved' | 'unconfirmed';
    delivery?: 'background' | 'foreground';
    foregroundReason?: 'menu' | 'dialog' | 'windowVisibility' | 'keyWindow';
    verified?: boolean;
    verification?: { state: string; reason?: string };
  };
  [key: string]: unknown;
}

export class ComputerError extends Error {
  constructor(
    readonly code: string,
    readonly detail: string,
    operation: string,
    batch?: { failedStep: number; steps: Record<string, unknown>[] },
  ) {
    super(
      JSON.stringify({
        error: code,
        next_action: batch
          ? (recovery[code] ?? 'Check current state.') +
            ' Never replay the batch or an uncertain action.'
          : recovery[code],
        message: detail,
        operation,
        ...batch,
        retryable: false,
      }),
    );
  }
}

// These hints are read by both the main conversation and Pi. They describe a
// read or a user decision, never a replay of a possibly completed action.
const inspect =
  'Observe the same window again. Check the target and whether the input already took effect.';
const recovery: Record<string, string> = {
  app_not_found: 'Use computer.apps to check the exact desktop application or PID.',
  app_ambiguous: 'Choose a specific pid from computer.apps.',
  window_not_found:
    process.platform === 'darwin'
      ? 'Check computer.windows and use a matching window_id. If none is readable, use computer.observe with app and foreground:true once to reopen.'
      : 'Check computer.windows. Use a matching window_id.' +
        (process.platform === 'win32'
          ? ' If the app is in the tray with no visible window, use computer.launch with its app name and activate:true once when authorized. Check computer.windows again.'
          : '') +
        ' If no readable window exists, ask the user to open it, then observe again.',
  window_stale: 'Check computer.windows and observe the intended window again.',
  window_changed: 'List windows again and check the result before continuing.',
  focus_changed:
    process.platform === 'win32'
      ? 'If Windows refused activation, stop and ask the user to bring the window forward. Otherwise observe the current focus. Do not relaunch or reuse the old snapshot.'
      : inspect,
  window_not_focused: inspect,
  snapshot_stale: inspect,
  stale_snapshot: inspect,
  ambiguous_target:
    'No click or focus was sent for this step. Observe the window again using app and query. Check the latest elements, parents and actions before choosing a control.',
  target_changed: inspect,
  element_not_found: inspect,
  foreground_required:
    process.platform === 'darwin'
      ? 'Target a control inside the window. Portal switches automatically when the action needs focus.'
      : 'Use foreground:true only when bringing the window forward is authorized.',
  screenshot_failed: 'Check computer.status or use computer.observe with screenshot:false.',
  permission_denied: 'Check computer.status and review system permissions in Being.',
  screen_locked: 'Wait for the user to unlock the desktop.',
};

// The native child owns the live accessibility references. A new process must start
// with a fresh observation. No arguments, screenshots or element data go to disk.
export class ComputerDriver {
  private child?: ChildProcessWithoutNullStreams;
  private preview?: PreviewPipe;
  private sequence = 0;
  constructor(
    private executable: string,
    private args: string[],
  ) {}

  close() {
    const child = this.child;
    this.child = undefined;
    this.preview = undefined;
    child?.kill();
  }

  watchWindow(
    pid: number,
    windowId: number,
    frame: (jpeg: string) => void,
    ended: (userStopped?: boolean, reason?: ComputerPreviewFailure) => void,
    pointer: (value: ComputerPointer) => void,
    paused: () => void,
  ) {
    if (this.preview) return this.preview.watch(pid, windowId, frame, ended, pointer, paused);
    ended(false, 'transport');
    return undefined;
  }

  private start() {
    const child = spawn(this.executable, this.args, {
      windowsHide: true,
      env: managedRuntimeEnvironment(process.env),
      stdio: process.platform === 'darwin' ? ['pipe', 'pipe', 'pipe', 'pipe'] : 'pipe',
    }) as ChildProcessWithoutNullStreams;
    const pipe = child.stdio[3];
    if (pipe instanceof Duplex) this.preview = new PreviewPipe(pipe);
    child.stderr.resume();
    child.once('exit', () => {
      if (child === this.child) {
        this.child = undefined;
        this.preview = undefined;
      }
    });
    return child;
  }

  async call(
    operation: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<ComputerResult> {
    signal.throwIfAborted();
    const id = ++this.sequence;
    if (input.snapshot_id && !this.child)
      throw new Error(JSON.stringify({ error: 'stale_snapshot', retryable: false }));
    const child = (this.child ??= this.start());
    const response = await new Promise<string>((resolve, reject) => {
      let text = '';
      const cleanup = () => {
        signal.removeEventListener('abort', fail);
        child.off('error', fail);
        child.off('close', fail);
        child.stdin.off('error', fail);
        child.stdout.off('data', consume);
        clearTimeout(timer);
      };
      const fail = () => {
        cleanup();
        if (child === this.child) this.close();
        const read =
          !input.foreground &&
          ['computer.status', 'computer.apps', 'computer.windows', 'computer.observe'].includes(
            operation,
          );
        reject(
          new Error(
            JSON.stringify({
              error: 'computer_unavailable',
              operation,
              status: read ? 'failed' : 'unknown',
              retryable: read && !signal.aborted && !input.snapshot_id,
              message: read
                ? 'The desktop driver stopped. Check computer.status and observe the same window again.'
                : 'Check the target before continuing. Never replay an uncertain input.',
            }),
          ),
        );
      };
      const consume = (chunk: string) => {
        text += chunk;
        // Native pages may contain up to 1200 records plus their ancestor labels.
        // The host fits them to the smaller wire budget after parsing the rows.
        if (text.length > 4 * 1024 * 1024) return fail();
        if (text.endsWith('\n')) {
          cleanup();
          resolve(text);
        }
      };
      const timer = setTimeout(fail, 40_000);
      signal.addEventListener('abort', fail, { once: true });
      child.once('error', fail);
      child.once('close', fail);
      child.stdin.once('error', fail);
      child.stdout.setEncoding('utf8').on('data', consume);
      child.stdin.write(JSON.stringify({ id, operation, input }) + '\n');
    });
    const reply = JSON.parse(response);
    if (reply?.id !== id) throw new Error('Invalid computer response');
    if (reply.error) throw new ComputerError(reply.error.code, reply.error.message, operation);
    const result: ComputerResult = reply.result;
    const snapshot = result?.snapshot;
    if (
      !result ||
      typeof result !== 'object' ||
      Array.isArray(result) ||
      (result.previewWindowId !== undefined &&
        (operation !== 'computer.launch' ||
          !Number.isInteger(result.previewWindowId) ||
          result.previewWindowId <= 0 ||
          result.previewWindowId > 0xffffffff ||
          !result.app ||
          !Number.isInteger(result.app.pid) ||
          result.app.pid <= 0 ||
          typeof result.app.name !== 'string')) ||
      (snapshot !== undefined &&
        (!snapshot ||
          typeof snapshot.id !== 'string' ||
          typeof snapshot.app?.name !== 'string' ||
          !Number.isInteger(snapshot.app.pid) ||
          !Number.isInteger(snapshot.window?.id) ||
          typeof snapshot.window?.title !== 'string' ||
          !Array.isArray(snapshot.elements) ||
          !snapshot.elements.every(
            (item) => Number.isInteger(item?.index) && typeof item.role === 'string',
          )))
    ) {
      throw new Error('Invalid computer result');
    }
    if (
      result.screenshot !== undefined &&
      (input.screenshot !== true ||
        !result.screenshot ||
        !['image/jpeg', 'image/png'].includes(result.screenshot.mimeType) ||
        typeof result.screenshot.data !== 'string' ||
        result.screenshot.data.length >
          (input.screenshot_scale !== undefined || input.screenshot_max_edge !== undefined
            ? maxComputerImageBase64
            : 180_000))
    )
      throw new Error('Invalid computer image');
    return result;
  }
}
