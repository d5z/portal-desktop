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
    private readonly apply: (
      snapshot: WorkSnapshot,
      session: boolean,
      revalidateNative: boolean,
    ) => Promise<void>,
  ) {}
  private snapshotRequest?: Promise<void>;
  private snapshotChanged = false;
  private requestRevision = 0;

  configure() {
    this.snapshotRequest = undefined;
    this.snapshotChanged = false;
    this.requestRevision++;
  }
  readonly refresh = ({
    session = false,
    afterImport = false,
    changed = false,
    revalidateNative = false,
  } = {}): Promise<void> => {
    if (!this.work.endpoint || (this.work.importSaving && !afterImport)) return Promise.resolve();
    if (this.snapshotRequest && !afterImport && (!session || this.work.refreshingSession)) {
      if (changed) this.snapshotChanged = true;
      return this.work.refreshingSession && !session
        ? this.snapshotRequest.catch(() => {})
        : this.snapshotRequest;
    }
    this.work.refreshingSession = session;
    if (session) this.work.error = '';
    this.work.loading = !this.work.snapshot;
    const request = this.readSnapshot(
      ++this.requestRevision,
      session,
      afterImport,
      revalidateNative || changed || afterImport,
    );
    this.snapshotRequest = request;
    this.work.changed();
    return request;
  };
  private async readSnapshot(
    revision: number,
    session: boolean,
    afterImport: boolean,
    revalidateNative: boolean,
  ) {
    try {
      // A write during a pending GET invalidates that response for every reader.
      do {
        revalidateNative ||= this.snapshotChanged;
        this.snapshotChanged = false;
        try {
          const snapshot = await this.work.request<WorkSnapshot>(
            '',
            undefined,
            'tasks',
            undefined,
            {
              fresh: session || afterImport,
            },
          );
          if (revision !== this.requestRevision || snapshot.endpoint !== this.work.endpoint) return;
          if (this.snapshotChanged) continue;
          await this.apply(snapshot, session, revalidateNative);
          // A successful list alone does not finish a session recheck.
          if (revision === this.requestRevision && !this.snapshotChanged) this.work.syncError = '';
        } catch (error) {
          if (revision !== this.requestRevision) return;
          if (this.snapshotChanged) continue;
          if (!afterImport) this.work.syncError = (error as Error).message;
          if (session || afterImport) throw error;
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
    let disposed = false;
    let revalidate = false;
    const invalidate = (endpoint: string, native = true) => {
      if (endpoint !== this.work.endpoint) return;
      revalidate ||= native;
      if (pending) return;
      pending = setTimeout(async () => {
        // Streaming updates can arrive faster than a list read. Publish the current read
        // and queue one more, reserving invalidation for writes made by this client.
        await this.snapshotRequest?.catch(() => {});
        pending = undefined;
        if (disposed || endpoint !== this.work.endpoint) return;
        void this.refresh({ revalidateNative: revalidate });
        revalidate = false;
      }, 40);
    };
    const unsubscribe = api.onSceneTasks((snapshot) => invalidate(snapshot.endpoint, false));
    const unwatch = api.onWorkChanged?.(invalidate);
    const onFocus = () => {
      if (document.visibilityState === 'visible') invalidate(this.work.endpoint);
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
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
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
      unwatch?.();
      unsubscribe();
    };
  };
}
