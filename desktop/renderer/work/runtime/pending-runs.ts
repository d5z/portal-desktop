import { WorkSubmissionRejected } from '../../../shared/work/domain';
import { WorkSessionStartError } from '../../../shared/work/transport';
import { t } from '../../locales/work';

interface RunDraft {
  id: string;
  target: string;
  creating: boolean;
  sceneId?: string;
  executor: string;
  destination: string;
  text: string;
  files: readonly File[];
}

// Read-only recovery. Only an explicit composer submission invokes a transport.
export class PendingRuns {
  rows: RunDraft[] = [];
  loading = true;
  unavailable = false;
  constructor(
    private scope: string,
    private changed: () => void,
  ) {
    void this.access()
      .then(
        (rows) => {
          this.rows = rows;
        },
        () => {
          this.unavailable = true;
        },
      )
      .finally(() => {
        this.loading = false;
        changed();
      });
  }
  private async access(change?: RunDraft | string) {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('work-pending-runs', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('drafts');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<RunDraft[]>((resolve, reject) => {
        const tx = db.transaction('drafts', change ? 'readwrite' : 'readonly');
        const store = tx.objectStore('drafts');
        if (typeof change === 'string') store.delete([this.scope, change]);
        else if (change) store.put(change, [this.scope, change.id]);
        const rows = store.getAll(IDBKeyRange.bound([this.scope], [this.scope, []]));
        tx.oncomplete = () => resolve(rows.result);
        tx.onabort = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }
  async dismiss(id: string) {
    this.rows = await this.access(id);
    this.changed();
  }
  async submit<T>(draft: Omit<RunDraft, 'id'>, current: () => boolean, post: () => Promise<T>) {
    const row = { ...draft, id: crypto.randomUUID() };
    try {
      if (this.unavailable || this.loading) throw new Error();
      this.rows = await this.access(row);
    } catch {
      throw new WorkSubmissionRejected(t('draftStorageError'));
    }
    if (!current()) {
      await this.dismiss(row.id);
      throw new Error(t('draftOrSessionChanged'));
    }
    let receipt: T;
    try {
      receipt = await post();
    } catch (error) {
      if (error instanceof WorkSubmissionRejected) await this.dismiss(row.id);
      if (error instanceof WorkSessionStartError) {
        row.target = 'agent_' + draft.executor + '_' + error.nativeId;
        this.rows = await this.access(row);
      }
      throw error;
    }
    // Cleanup failure leaves a conservative copy and cannot invalidate a receipt.
    await this.dismiss(row.id).catch(() => {});
    return receipt;
  }
}
