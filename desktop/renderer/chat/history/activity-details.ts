import type { ActivityDetail, Run } from '../../shared/models/chat-activity';

interface Ciphertext {
  iv: Uint8Array<ArrayBuffer>;
  data: ArrayBuffer;
}

async function encrypt(key: CryptoKey, value: unknown): Promise<Ciphertext> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes);
  return { iv, data };
}

async function decrypt(key: CryptoKey, { iv, data }: Ciphertext) {
  const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data);
  return JSON.parse(new TextDecoder().decode(bytes));
}

function transactionDone(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
}

// Tool traces are session-only. Keep the encryption key in this renderer and
// never add inputs, outputs or reasoning to the persistent conversation cache.
export class ActivityDetails {
  private storage?: Promise<{ db: IDBDatabase; key: CryptoKey }>;
  private closed = false;
  private writing = new WeakSet<Run>();
  private saved = new WeakSet<Run['entries']>();
  private sequence = 0;
  private detailIds = new WeakMap<NonNullable<Run['entries'][number]['readDetail']>, number>();
  private anchors = new WeakMap<Run['entries'], number>();
  private lastAnchor = 0;

  constructor(private committed: () => void) {}

  stored(run: Run, seq: number) {
    return this.anchors.get(run.entries) === seq;
  }

  async readRuns(seqs: number[]) {
    const rows = new Map<number, Run[]>();
    const targets = seqs.filter((seq) => seq <= this.lastAnchor);
    if (!targets.length || !this.storage) return rows;
    const { db, key } = await this.storage;
    const tx = db.transaction('summaries');
    const store = tx.objectStore('summaries');
    const requests = targets.map((seq) => store.getAll(IDBKeyRange.bound([seq], [seq, []])));
    await transactionDone(tx);
    await Promise.all(
      requests.map(async (request, index) => {
        const seq = targets[index];
        const runs = await Promise.all(
          request.result.map(async (record) => {
            const { run, ids }: { run: Run; ids: (number | null)[] } = await decrypt(key, record);
            run.entries.forEach((entry, i) => {
              const id = ids[i];
              if (id) entry.readDetail = this.reader(id);
            });
            this.anchors.set(run.entries, seq);
            this.saved.add(run.entries);
            return run;
          }),
        );
        rows.set(
          seq,
          runs.sort((a, b) => a.start - b.start),
        );
      }),
    );
    return rows;
  }

  private async open() {
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ]);
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('portal-session-trace-' + crypto.randomUUID(), 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('steps');
        request.result.createObjectStore('summaries');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    // Queue deletion while this sole connection is open. Closing the page
    // releases the connection even when React cleanup didn't run.
    indexedDB.deleteDatabase(db.name);
    return { db, key };
  }

  private reader(id: number) {
    const read = async (): Promise<ActivityDetail> => {
      const { db, key } = await this.storage!;
      const tx = db.transaction('steps');
      const request = tx.objectStore('steps').get(id);
      await transactionDone(tx);
      return decrypt(key, request.result);
    };
    this.detailIds.set(read, id);
    return read;
  }

  archive(run: Run, seq?: number) {
    if (
      !run.end ||
      this.writing.has(run) ||
      (seq ? this.stored(run, seq) : this.saved.has(run.entries))
    )
      return;
    void this.save(run, seq);
  }

  private async save(run: Run, seq?: number) {
    if (this.closed) return;
    const entries = run.entries;
    const steps = entries.filter(
      (entry) =>
        entry.done &&
        !entry.readDetail &&
        (entry.inputDetail || entry.resultDetail || entry.text || entry.nextAction),
    );
    if (!steps.length && !seq) {
      this.saved.add(entries);
      return;
    }
    this.writing.add(run);
    try {
      const { db, key } = await (this.storage ??= this.open());
      const records = await Promise.all(
        steps.map(async (entry) => {
          const { inputDetail, resultDetail, text, nextAction } = entry;
          return {
            id: ++this.sequence,
            ...(await encrypt(key, { inputDetail, resultDetail, text, nextAction })),
          };
        }),
      );
      // Summaries reference individually encrypted steps. Scrolling never reads their payloads.
      const written = new Map(steps.map((entry, i) => [entry, records[i].id]));
      const ids = entries.map((entry) =>
        entry.readDetail ? this.detailIds.get(entry.readDetail) : written.get(entry),
      );
      const summary =
        seq &&
        (await encrypt(key, {
          run: {
            ...run,
            entries: entries.map((entry, i) =>
              ids[i]
                ? {
                    ...entry,
                    inputDetail: undefined,
                    resultDetail: undefined,
                    text: undefined,
                    nextAction: undefined,
                  }
                : entry,
            ),
          },
          ids,
        }));
      if (this.closed || !run.end || run.entries !== entries) return;
      const tx = db.transaction(['steps', 'summaries'], 'readwrite');
      for (const record of records) tx.objectStore('steps').add(record, record.id);
      if (seq && summary) tx.objectStore('summaries').put(summary, [seq, run.id]);
      await transactionDone(tx);
      if (this.closed || !run.end || run.entries !== entries) return;
      this.saved.add(entries);
      steps.forEach((entry, index) => {
        entry.readDetail = this.reader(records[index].id);
        delete entry.inputDetail;
        delete entry.resultDetail;
        delete entry.text;
        delete entry.nextAction;
      });
      if (seq) {
        this.lastAnchor = Math.max(this.lastAnchor, seq);
        this.anchors.set(entries, seq);
        this.committed();
      }
    } catch {
      // Storage disabled or quota exceeded. Leave the original trace usable.
    } finally {
      this.writing.delete(run);
    }
  }

  close() {
    this.closed = true;
    void this.storage?.then(
      ({ db }) => db.close(),
      () => {},
    );
  }
}
