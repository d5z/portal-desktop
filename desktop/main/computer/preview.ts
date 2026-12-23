import { randomUUID } from 'node:crypto';
import type { ComputerPreviewFailure, ComputerPreviewFrame } from '../../shared/host/portal';
import type { ComputerDriver, ComputerResult, ComputerSnapshot } from './driver';

interface PreviewOwner {
  endpoint: string;
  generation: number;
  sceneId: string;
  taskId?: string;
  turn?: AbortSignal;
}

interface Preview extends PreviewOwner {
  id: string;
  pid: number;
  windowId: number;
  appName: string;
  dismissed: boolean;
  live: boolean;
  image?: string;
  pointer?: ComputerPreviewFrame['pointer'];
  paused?: boolean;
  reason?: ComputerPreviewFailure;
  stream?: ReturnType<ComputerDriver['watchWindow']>;
}

interface PreviewEvent {
  event: 'first-frame' | 'paused' | 'resumed' | 'failed';
  elapsedMs: number;
  reason?: ComputerPreviewFailure;
}

// Only the approved operation selects the window. The renderer acknowledges
// an opaque ID before the native stream starts, even for controls-only calls.
export class ComputerPreview {
  private active?: Preview;

  constructor(
    private publish: (frame: ComputerPreviewFrame | null) => void,
    private watch?: ComputerDriver['watchWindow'],
    private log?: (entry: PreviewEvent) => void,
  ) {}

  get watchingTurn() {
    return Boolean(
      (this.active?.live || this.active?.paused) &&
      !this.active.dismissed &&
      (this.active.turn || this.active.taskId),
    );
  }

  begin(owner: PreviewOwner) {
    const previous = this.active;
    if (
      previous &&
      (previous.endpoint !== owner.endpoint ||
        previous.sceneId !== owner.sceneId ||
        previous.generation !== owner.generation ||
        previous.taskId !== owner.taskId ||
        previous.turn !== owner.turn)
    )
      this.close();
  }

  show(
    owner: PreviewOwner,
    target: { app: ComputerSnapshot['app']; window: { id: number } },
    screenshot?: ComputerResult['screenshot'],
  ) {
    if (owner.turn?.aborted) return;
    this.begin(owner);
    const { app, window } = target;
    const previous = this.active;
    if (previous?.dismissed) return;
    if (
      previous &&
      (previous.pid !== app.pid ||
        previous.windowId !== window.id ||
        (previous.reason && previous.reason !== 'transport'))
    )
      this.close();
    if (!this.watch && !screenshot) return this.close();
    if (!this.active) {
      this.active = {
        ...owner,
        id: randomUUID(),
        pid: app.pid,
        windowId: window.id,
        appName: app.name,
        dismissed: false,
        live: false,
      };
      owner.turn?.addEventListener('abort', this.endTurn, { once: true });
    }
    const session = this.active;
    if (session.stream || session.reason) return;
    if (this.watch) {
      // Start the macOS window stream independently of model screenshots.
      this.send(session, '');
    } else if (screenshot) {
      this.send(session, 'data:' + screenshot.mimeType + ';base64,' + screenshot.data);
    }
  }

  private send(
    { id, endpoint, sceneId, appName, live, paused, reason, pointer }: Preview,
    image: string,
  ) {
    this.publish({
      id,
      endpoint,
      sceneId,
      appName,
      live,
      image,
      ...(live && pointer && { pointer }),
      ...(paused && { paused: true }),
      ...(reason && { unavailable: true, reason }),
    });
  }

  control(id: unknown, action: unknown) {
    const session = this.active;
    if (!session || session.id !== id) return;
    if (action === 'end') return this.close();
    if (session.dismissed) return;
    if (action === 'reveal' && session.live) return session.stream?.reveal();
    if (action === 'dismiss') {
      session.dismissed = true;
      session.stream?.stop();
      session.stream = undefined;
      session.image = undefined;
      this.publish(null);
      return;
    }
    if (action !== 'watch' || session.stream || session.reason || !this.watch) return;
    const started = performance.now();
    let received = false;
    const record = (event: PreviewEvent['event'], reason?: ComputerPreviewFailure) =>
      this.log?.({
        event,
        elapsedMs: Math.round(performance.now() - started),
        ...(reason && { reason }),
      });
    const stopped = () => session !== this.active || session.dismissed || session.reason;
    const clearImage = () => {
      session.live = false;
      session.image = undefined;
      session.pointer = undefined;
    };
    session.stream = this.watch(
      session.pid,
      session.windowId,
      (jpeg) => {
        if (stopped()) return;
        if (!received) record('first-frame');
        if (session.paused) record('resumed');
        received = true;
        session.paused = false;
        session.live = true;
        session.image = 'data:image/jpeg;base64,' + jpeg;
        this.send(session, session.image);
      },
      (userStopped, reason) => {
        if (stopped()) return;
        clearImage();
        session.paused = false;
        if (userStopped) {
          session.dismissed = true;
          this.publish(null);
          return;
        }
        if (!reason && received) return this.close();
        session.reason = reason ?? 'stream';
        record('failed', session.reason);
        this.send(session, '');
      },
      (pointer) => {
        if (stopped() || session.paused) return;
        session.pointer = pointer;
        // A static SCStream window may not produce another sample for this action.
        if (session.image) this.send(session, session.image);
      },
      () => {
        if (stopped() || session.paused) return;
        clearImage();
        session.paused = true;
        record('paused');
        this.send(session, '');
      },
    );
  }

  private endTurn = () => this.close();

  endTask(endpoint: string, taskId: string) {
    if (this.active?.endpoint === endpoint && this.active.taskId === taskId) this.close();
  }

  close() {
    const session = this.active;
    if (!session) return;
    this.active = undefined;
    session.turn?.removeEventListener('abort', this.endTurn);
    session.stream?.stop();
    this.publish(null);
  }
}
