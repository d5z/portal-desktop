import { localized, localeTag } from '../../../shared/i18n';
import { t } from '../../locales/home';
import { MAX_HOME_PREVIEW, type HomeFilesAPI, type HomeFileEntry } from '../../../shared/home/api';
import type { DeliveryPreview } from '../../shared/services/delivery-preview';
import { Store, errorText } from '../../shared/models/store';
import { homeRecentFiles } from '../../shared/models/home-recent-files';

const nameOrder = localized(() => new Intl.Collator(localeTag, { numeric: true }));
type Selection = HomeFileEntry & { read?: (signal: AbortSignal) => Promise<DeliveryPreview> };

export class HomeLibrary extends Store {
  path = '';
  entries: HomeFileEntry[] = [];
  readonly folderCounts = new Map<string, number>();
  loading = false;
  loaded = false;
  private failure?: { message: string; download?: { path: string; reveal: boolean } };
  notice = '';
  busy = false;
  selected: Selection | null = null;
  preview: DeliveryPreview | null = null;
  previewLoading = false;
  previewError = '';
  private generation = 0;
  private listing = 0;
  private previewRequest?: AbortController;
  constructor(private api: HomeFilesAPI) {
    super();
  }
  get error() {
    return this.failure?.message ?? '';
  }
  get failedDownload() {
    return this.failure?.download;
  }
  async retry() {
    const download = this.failedDownload;
    if (download) await this.download(download.path, download.reveal);
    else if (this.failure) await this.load();
  }
  reset() {
    this.generation++;
    this.folderCounts.clear();
    this.listing++;
    this.previewRequest?.abort();
    this.path = '';
    this.entries = [];
    this.loaded = false;
    this.loading = false;
    this.busy = false;
    this.failure = undefined;
    this.notice = '';
    this.selected = null;
    this.preview = null;
    this.previewError = '';
    this.previewLoading = false;
    this.changed();
  }
  async load(path = this.path) {
    const ticket = ++this.listing;
    this.folderCounts.clear();
    if (this.path !== path) {
      this.entries = [];
      this.loaded = false;
    }
    this.path = path;
    this.loading = true;
    this.failure = undefined;
    this.changed();
    try {
      const result = await this.api.list(path);
      if (ticket !== this.listing) return;
      this.entries = [...result.entries].sort(
        (a, b) =>
          Number(b.type === 'directory') - Number(a.type === 'directory') ||
          nameOrder().compare(a.name, b.name),
      );
      this.loaded = true;
    } catch (error) {
      if (ticket !== this.listing) return;
      // Failed auth/identity validation must not leave old private entries visible.
      this.entries = [];
      this.loaded = false;
      this.failure = { message: errorText(error) };
    } finally {
      if (ticket === this.listing) {
        this.loading = false;
        this.changed();
      }
    }
  }
  async countFolder(path: string) {
    const ticket = this.listing;
    try {
      const { entries } = await this.api.list(path);
      if (ticket !== this.listing) return;
      this.folderCounts.set(path, entries.length);
      this.changed();
    } catch {
      // A missing count should not block navigation or appear as an empty folder.
    }
  }
  closePreview() {
    this.previewRequest?.abort();
    this.selected = null;
    this.preview = null;
    this.previewError = '';
    this.previewLoading = false;
    this.changed();
  }
  showDirectory(path: string) {
    this.previewRequest?.abort();
    this.preview = null;
    this.previewLoading = false;
    this.previewError = '';
    this.notice = '';
    this.selected = { type: 'directory', path, name: path.split('/').pop()!, size: 0 };
    void this.load(path);
  }
  async open(entry: Selection) {
    if (this.selected?.type === 'directory') this.listing++;
    if (entry.type === 'directory') return this.load(entry.path);
    this.previewRequest?.abort();
    const { read, ...file } = entry;
    const request = new AbortController();
    this.previewRequest = request;
    this.notice = '';
    this.failure = undefined;
    this.selected = entry;
    this.preview = null;
    this.previewError = '';
    this.previewLoading = entry.size <= MAX_HOME_PREVIEW;
    this.changed();
    if (!this.previewLoading) {
      homeRecentFiles.record(file);
      return;
    }
    try {
      const result = await (read?.(request.signal) ?? this.api.preview(entry.path));
      if (!request.signal.aborted) {
        this.preview = result;
        homeRecentFiles.record({ ...file, name: result.name, size: result.bytes.byteLength });
      }
    } catch (error) {
      if (!request.signal.aborted) this.previewError = errorText(error);
    } finally {
      if (!request.signal.aborted) {
        this.previewLoading = false;
        this.changed();
      }
    }
  }
  async download(path: string, reveal = false): Promise<boolean> {
    if (this.busy) return false;
    const generation = this.generation;
    this.busy = true;
    this.failure = undefined;
    this.notice = '';
    this.changed();
    try {
      const saved = await this.api.download(path, reveal);
      if (generation !== this.generation || !saved) return false;
      this.notice = t('fileSaved');
      return true;
    } catch (error) {
      if (generation === this.generation)
        this.failure = { message: errorText(error), download: { path, reveal } };
      return false;
    } finally {
      if (generation === this.generation) {
        this.busy = false;
        this.changed();
      }
    }
  }
}
