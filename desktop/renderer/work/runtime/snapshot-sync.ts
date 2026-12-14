import type { DesktopAPI } from '../../../shared/types';
import type { WorkSnapshot } from '../../../shared/work/types';
import type { WorkModel } from '../models/work';

export class SnapshotSync {
  constructor(
    private readonly work: Pick<
      WorkModel,
      | 'endpoint'
      | 'importSaving'
      | 'refreshingSession'
      | 'error'
      | 'syncError'
      | 'loading'
      | 'snapshot'
      | 'request'
      | 'changed'
    >,
    private readonly apply: (snapshot: WorkSnapshot, session: boolean) => Promise<void>,
  ) {}
  private snapshotRequest?: Promise<void>;
  private snapshotChanged = false;
  private requestRevision = 0;

  configure() {
    this.snapshotRequest = undefined;
    this.requestRevision++;
  }
  readonly refresh = ({
    session = false,
    afterImport = false,
    changed = false,
  } = {}): Promise<void> => {
    if (!this.work.endpoint || (this.work.importSaving && !afterImport)) return Promise.resolve();
    if (this.snapshotRequest && !afterImport && (!session || this.work.refreshingSession)) {
      if (changed) this.snapshotChanged = true;
      return this.work.refreshingSession && !session
        ? this.snapshotRequest.catch(() => {})
        : this.snapshotRequest;
    }
    this.work.refreshingSession = session;
    if (session) {
      this.work.error = '';
      this.work.syncError = '';
    }
    this.work.loading = !this.work.snapshot;
    const request = this.readSnapshot(++this.requestRevision, session, afterImport);
    this.snapshotRequest = request;
    this.work.changed();
    return request;
  };
  private async readSnapshot(revision: number, session: boolean, afterImport: boolean) {
    try {
      // A write during a pending GET invalidates that response for every reader.
      do {
        this.snapshotChanged = false;
        try {
          const snapshot = await this.work.request<WorkSnapshot>(
            '',
            undefined,
            'tasks',
            undefined,
            {
              fresh: session,
            },
          );
          if (revision !== this.requestRevision || snapshot.endpoint !== this.work.endpoint) return;
          if (this.snapshotChanged) continue;
          await this.apply(snapshot, session);
        } catch (error) {
          if (revision !== this.requestRevision) return;
          if (this.snapshotChanged) continue;
          if (session || afterImport) throw error;
          this.work.syncError = (error as Error).message;
        }
      } while (this.snapshotChanged && revision === this.requestRevision);
    } finally {
      if (revision === this.requestRevision) {
        this.snapshotRequest = undefined;
        this.work.loading = false;
        this.work.refreshingSession = false;
        this.work.changed();
      }
    }
  }
  readonly watch = (api: Pick<DesktopAPI, 'onSceneTasks' | 'onWorkChanged'>) => {
    let pending: ReturnType<typeof setTimeout> | undefined;
    const invalidate = (endpoint: string) => {
      if (endpoint !== this.work.endpoint) return;
      if (this.snapshotRequest) {
        this.snapshotChanged = true;
        return;
      }
      if (pending) return;
      pending = setTimeout(() => {
        pending = undefined;
        if (endpoint === this.work.endpoint && !this.snapshotRequest) void this.refresh();
      }, 40);
    };
    const unsubscribe = api.onSceneTasks((snapshot) => invalidate(snapshot.endpoint));
    const unwatch = api.onWorkChanged?.(invalidate);
    let disposed = false;
    const poll = async () => {
      if (disposed) return;
      if (document.visibilityState === 'visible' && !this.snapshotRequest) await this.refresh();
      if (!disposed) timer = setTimeout(poll, 2500);
    };
    let timer = setTimeout(poll, 2500);
    return () => {
      disposed = true;
      clearTimeout(timer);
      clearTimeout(pending);
      unwatch?.();
      unsubscribe();
    };
  };
}
