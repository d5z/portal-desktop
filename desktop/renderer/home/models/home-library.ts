import { localized, localeTag } from '../../../shared/i18n';
import { t } from '../../locales/home';
import {
  MAX_HOME_PREVIEW,
  type HomeFilesAPI,
  type HomeFileEntry,
  type HomeFilePreview,
} from '../../../shared/home/api';
import { Store, errorText } from '../../shared/models/store';
import { homeRecentFiles } from '../../shared/models/home-recent-files';

const nameOrder = localized(() => new Intl.Collator(localeTag, { numeric: true }));

export class HomeLibrary extends Store {
  path = '';
  entries: HomeFileEntry[] = [];
  readonly folderCounts = new Map<string, number>();
  loading = false;
  loaded = false;
  private failure?: { message: string; download?: { path: string; reveal: boolean; sha256?: string } };
  notice = '';
  busy = false;
  selected: (HomeFileEntry & { sha256?: string }) | null = null;
  preview: HomeFilePreview | null = null;
  previewLoading = false;
  previewError = '';
  previewWarning = '';
  get previewDownloadBlocked() {
    return this.previewLoading || (!!this.previewWarning && !this.preview);
  }
  private generation = 0;
  private noticeContext = 0;
  private listing = 0;
  private previewRequest = 0;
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
    if (download) await this.download(download.path, download.reveal, download.sha256);
    else if (this.failure) await this.load();
  }
  reset() {
    this.generation++;
    this.folderCounts.clear();
    this.listing++;
    this.previewRequest++;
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
    this.previewWarning = '';
    this.previewLoading = false;
    this.changed();
  }
  clearSaveNotice() {
    this.noticeContext++;
    if (!this.notice) return;
    this.notice = '';
    this.changed();
  }
  async load(path = this.path) {
    const ticket = ++this.listing;
    this.folderCounts.clear();
    if (this.path !== path) {
      this.clearSaveNotice();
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
    if (this.selected && this.failedDownload?.path === this.selected.path) this.failure = undefined;
    this.previewRequest++;
    this.selected = null;
    this.preview = null;
    this.previewError = '';
    this.previewWarning = '';
    this.previewLoading = false;
    this.changed();
  }
  showDirectory(path: string) {
    this.previewRequest++;
    this.preview = null;
    this.previewLoading = false;
    this.previewError = '';
    this.previewWarning = '';
    this.notice = '';
    this.selected = { type: 'directory', path, name: path.split('/').pop()!, size: 0 };
    void this.load(path);
  }
  async open(entry: HomeFileEntry & { sha256?: string }, changed = false) {
    if (this.selected?.type === 'directory') this.listing++;
    if (entry.type === 'directory') return this.load(entry.path);
    const ticket = ++this.previewRequest;
    this.notice = '';
    this.failure = undefined;
    this.selected = entry;
    this.preview = null;
    this.previewError = '';
    this.previewWarning = changed ? t('previewChanged') : '';
    this.previewLoading = entry.size <= MAX_HOME_PREVIEW;
    this.changed();
    if (!this.previewLoading) {
      homeRecentFiles.record(entry);
      return;
    }
    try {
      const result = await this.api.preview(entry.path);
      if (ticket === this.previewRequest) {
        this.preview = result;
        homeRecentFiles.record({ ...entry, name: result.name, size: result.bytes.byteLength });
      }
    } catch (error) {
      if (ticket === this.previewRequest) this.previewError = errorText(error);
    } finally {
      if (ticket === this.previewRequest) {
        this.previewLoading = false;
        this.changed();
      }
    }
  }
  async download(path: string, reveal = false, sha256?: string): Promise<boolean> {
    if (this.busy) return false;
    const generation = this.generation;
    const context = this.noticeContext;
    const ticket = this.previewRequest;
    const selected = this.selected?.path === path ? this.selected : null;
    if (selected && this.previewDownloadBlocked) return false;
    const preview = selected && this.preview;
    this.busy = true;
    this.failure = undefined;
    this.notice = '';
    if (preview) this.previewWarning = '';
    this.changed();
    try {
      let saved: boolean | null;
      if (selected && preview) {
        // The import checksum and the bytes currently on screen are independent constraints.
        const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(preview.bytes));
        if (ticket !== this.previewRequest) return false;
        const expected = Array.from(new Uint8Array(digest), (byte) =>
          byte.toString(16).padStart(2, '0'),
        ).join('');
        saved = await this.api.download(path, reveal, sha256, expected);
        if (saved === null && ticket === this.previewRequest) await this.open(selected, true);
      } else {
        saved = await (sha256 === undefined
          ? this.api.download(path, reveal)
          : this.api.download(path, reveal, sha256));
      }
      if (ticket !== this.previewRequest || !saved) return false;
      if (context === this.noticeContext) this.notice = t('fileSaved');
      return true;
    } catch (error) {
      if (ticket === this.previewRequest)
        this.failure = { message: errorText(error), download: { path, reveal, sha256 } };
      return false;
    } finally {
      if (generation === this.generation) {
        this.busy = false;
        this.changed();
      }
    }
  }
}
