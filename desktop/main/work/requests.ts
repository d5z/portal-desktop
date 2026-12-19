import { AgentError } from '../agent-bridge/protocol';

export interface WorkAdmission {
  beginCommit(): void;
  admit(): void;
}

// A lookup can outlive a disconnected caller. A ledger commit must remain
// joinable, even while it is too early to return a pending receipt.
export class WorkRequests<T> {
  private active = new Map<
    string,
    {
      fingerprint: string;
      operation: Promise<T>;
      admitted: Promise<undefined>;
    }
  >();

  get busy() {
    return this.active.size > 0;
  }

  constructor(private conflict: () => string) {}

  get(endpoint: string, key: string) {
    return this.active.get(JSON.stringify([endpoint, key]));
  }

  async submit(
    endpoint: string,
    request: { key: string; fingerprint: string },
    signal: AbortSignal | undefined,
    start: (admission: WorkAdmission) => Promise<T>,
    replay?: (result: T) => T,
  ): Promise<T> {
    signal?.throwIfAborted();
    const key = JSON.stringify([endpoint, request.key]);
    const pending = this.active.get(key);
    if (pending) {
      if (pending.fingerprint !== request.fingerprint) throw new AgentError(this.conflict(), 409);
      const result = await pending.operation;
      return replay ? replay(result) : result;
    }
    const release = () => {
      if (this.active.get(key)?.operation === operation) this.active.delete(key);
    };
    const stopListening = () => signal?.removeEventListener('abort', release);
    let admit!: () => void;
    const admitted = new Promise<undefined>((resolve) => {
      admit = () => {
        stopListening();
        resolve(undefined);
      };
    });
    const operation = Promise.resolve().then(() => start({ beginCommit: stopListening, admit }));
    this.active.set(key, { fingerprint: request.fingerprint, operation, admitted });
    signal?.addEventListener('abort', release, { once: true });
    try {
      return await operation;
    } finally {
      stopListening();
      release();
    }
  }
}
