import { workResultFileUrl } from '../../../shared/work/location';
import {
  workAcceptedDelivery,
  type WorkResult,
  type WorkResultPage,
} from '../../../shared/work/domain';
import type { WorkModel } from './work';

const emptyArtifactFilters = { task: '', project: '', session: '', extension: '', days: 0 };

export class WorkResults {
  constructor(
    private readonly work: Pick<
      WorkModel,
      'endpoint' | 'changed' | 'workRequest' | 'snapshot' | 'refresh'
    >,
  ) {}
  selectedId = '';
  private artifactFilters = emptyArtifactFilters;
  private projectArtifactFilters = new Map<string, typeof emptyArtifactFilters>();
  getFilters(projectId?: string) {
    return projectId
      ? (this.projectArtifactFilters.get(projectId) ?? emptyArtifactFilters)
      : this.artifactFilters;
  }
  setFilters(changes?: Partial<typeof emptyArtifactFilters>, projectId?: string) {
    const next = changes ? { ...this.getFilters(projectId), ...changes } : emptyArtifactFilters;
    if (projectId) this.projectArtifactFilters.set(projectId, next);
    else this.artifactFilters = next;
    this.work.changed();
  }
  private earlier = new Map<string, WorkResult>();
  private next?: string;
  private pending?: Promise<void>;
  get cursor() {
    return this.next ?? this.work.snapshot?.results?.next;
  }
  retainDisplaced(page?: WorkResultPage) {
    const previous = this.work.snapshot?.results;
    if (!previous || !page || (!this.pending && this.next === undefined)) return;
    // A new result can push a row past the cursor while older pages are loading.
    const recent = new Set(page.entries.map((row) => row.id));
    for (const row of previous.entries) {
      if (!recent.has(row.id)) this.earlier.set(row.id, row);
    }
  }
  loadEarlier() {
    const cursor = this.cursor;
    if (!cursor) return Promise.resolve();
    if (this.pending) return this.pending;
    const endpoint = this.work.endpoint;
    const request = this.work
      .workRequest<WorkResultPage>('results?before=' + encodeURIComponent(cursor))
      .then((page) => {
        if (this.pending !== request || endpoint !== this.work.endpoint) return;
        for (const row of page.entries) this.earlier.set(row.id, row);
        this.next = page.next;
        this.work.changed();
      })
      .finally(() => {
        if (this.pending === request) this.pending = undefined;
      });
    return (this.pending = request);
  }
  async markRead(result?: WorkResult) {
    if (!result || result.read) return;
    const endpoint = this.work.endpoint;
    await this.work.workRequest('results/read', 'POST', { id: result.id });
    if (endpoint !== this.work.endpoint) return;
    const entry = this.earlier.get(result.id);
    if (entry) this.earlier.set(result.id, { ...entry, read: true });
    await this.work.refresh({ changed: true });
  }

  // Only a known acceptance can supply the missing context for a digest-less file response.
  isLegacyAcceptedFile = (url: string) => {
    const results = new Map(this.entries.map((result) => [result.id, result]));
    return (
      this.work.snapshot?.items?.some((item) => {
        const accepted = workAcceptedDelivery(item);
        if (!accepted) return false;
        const files = results.get(accepted.resultId)?.files;
        if (files)
          return files.some(
            (file, index) => !file.sha256 && workResultFileUrl(accepted.resultId, index) === url,
          );
        return accepted.files?.some((file) => !file.sha256 && file.snapshotUrl === url);
      }) ?? false
    );
  };

  get entries() {
    const entries = new Map(this.earlier);
    for (const row of this.work.snapshot?.results?.entries || []) entries.set(row.id, row);
    return [...entries.values()];
  }
  configure() {
    this.earlier.clear();
    this.next = undefined;
    this.pending = undefined;
    this.artifactFilters = emptyArtifactFilters;
    this.projectArtifactFilters.clear();
    this.selectedId = '';
  }
}
