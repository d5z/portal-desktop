import { liveFailureText, liveIssueText, restoringText } from './live-message';
import { t } from '../locales/town';
import type { NotificationTarget } from '../host/system';
import type {
  TownChannel,
  TownLiveAuthReason,
  TownLiveFailure,
  TownLiveIssue,
  TownLiveState,
  TownQuery,
} from './types';
import {
  createTownTraceId,
  TOWN_ORIGIN,
  townErrorDetail,
  townTraceparent,
  type TownRequestEvent,
} from './client';
import { townDisplayName, validTownIdentity } from './identity';

type Data = Record<string, unknown>;
const object = (value: unknown): Data =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Data) : {};
const id = (value: unknown) =>
  typeof value === 'string' && /^[\w-]{1,160}$/.test(value)
    ? value
    : typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
      ? String(value)
      : '';
const key = (type: string, data: Data) => {
  const message = id(type === 'dm' ? data.id : data.seq);
  if (!message) return '';
  if (type === 'fireside')
    return id(data.fireside_id) ? `f:${id(data.fireside_id)}:${message}` : '';
  return type === 'dm' ? `d:${message}` : type === 'bonfire' ? `b:${message}` : '';
};

// Only identity and change counters leave the main process. No event bodies or tokens.
export class TownLive {
  state: TownLiveState = {
    phase: 'unpaired',
    generation: 0,
    revision: 0,
    sync: 0,
    message: t('unpaired'),
    versions: { bonfire: 0, mail: 0, firesides: 0 },
    firesideVersions: {},
  };
  private controller?: AbortController;
  private retry?: ReturnType<typeof setTimeout>;
  private seen = new Set<string>();
  private attempts = 0;
  private operationTraceId = createTownTraceId();
  constructor(
    private getToken: () => string,
    private getExpectedBeing: () => string,
    private publish: (state: TownLiveState) => void,
    private fetcher: typeof fetch = fetch,
    private origin = TOWN_ORIGIN,
    private getDisplay: () => string = () => '',
    private notify: (target: NotificationTarget) => void = () => {},
    private reportRequest?: (event: TownRequestEvent) => void,
  ) {}
  private update(patch: Partial<TownLiveState>) {
    this.state = { ...this.state, ...patch, revision: this.state.revision + 1 };
    this.publish(this.state);
  }
  dispose() {
    clearTimeout(this.retry);
    this.controller?.abort();
    this.controller = undefined;
  }
  restart(waitingFor?: TownLiveState['waitingFor']) {
    this.dispose();
    this.seen.clear();
    this.attempts = 0;
    this.operationTraceId = createTownTraceId();
    const phase = waitingFor ? 'restoring' : this.getToken() ? 'connecting' : 'unpaired';
    this.update({
      generation: this.state.generation + 1,
      sync: 0,
      beingId: undefined,
      display: undefined,
      versions: { bonfire: 0, mail: 0, firesides: 0 },
      firesideVersions: {},
      phase,
      waitingFor,
      issue: undefined,
      message: waitingFor
        ? restoringText(waitingFor)
        : phase === 'connecting'
          ? t('confirmingIdentity')
          : t('unpaired'),
    });
    if (phase === 'connecting') void this.connect(this.state.generation);
  }
  rejectAuth(traceId?: string, authReason?: TownLiveAuthReason) {
    if (this.state.phase === 'auth-error' || this.state.phase === 'restoring') return;
    this.dispose();
    const issue: TownLiveIssue = { kind: 'auth-error', traceId, authReason };
    this.update({
      phase: issue.kind,
      issue,
      beingId: undefined,
      display: undefined,
      message: liveIssueText(issue),
    });
  }
  private rememberKey(value: string) {
    if (!value || this.seen.has(value)) return false;
    this.seen.add(value);
    if (this.seen.size > 5000) this.seen.delete(this.seen.values().next().value!);
    return true;
  }
  remember(query: TownQuery, data: Data) {
    const type =
      query.kind === 'bonfire'
        ? 'bonfire'
        : query.kind === 'inbox' || query.kind === 'sent'
          ? 'dm'
          : query.kind === 'fireside'
            ? 'fireside'
            : '';
    if (!type || !Array.isArray(data.messages)) return;
    for (const value of data.messages)
      this.rememberKey(
        key(type, { ...object(value), ...(type === 'fireside' ? { fireside_id: query.id } : {}) }),
      );
  }
  private async connect(generation: number) {
    const controller = new AbortController();
    this.controller = controller;
    const current = () =>
      this.controller === controller &&
      this.state.generation === generation &&
      !controller.signal.aborted;
    const trace = townTraceparent(this.operationTraceId);
    const requestedAt = new Date().toISOString(),
      started = Date.now();
    let timeout = setTimeout(() => controller.abort(), 20000);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let fatal = false,
      hello = false;
    let failure: TownLiveFailure = 'networkError';
    let status: number | undefined;
    try {
      const token = this.getToken();
      const url = new URL('/api/client/stream', this.origin);
      url.searchParams.set('token', token);
      const response = await this.fetcher(url.href, {
        headers: { Accept: 'text/event-stream', traceparent: trace.value },
        credentials: 'omit',
        redirect: 'error',
        signal: controller.signal,
      });
      status = response.status;
      if (!current()) {
        await response.body?.cancel();
        return;
      }
      if ([401, 403].includes(response.status)) {
        const { authReason } = await townErrorDetail(response, [token]);
        if (!current()) return;
        fatal = true;
        this.rejectAuth(trace.traceId, status === 403 ? 'permissionDenied' : authReason);
        return;
      }
      if (!response.ok) {
        failure = response.status;
        await response.body?.cancel();
        throw new Error('sse-http');
      }
      if (!response.headers.get('content-type')?.includes('text/event-stream') || !response.body) {
        failure = 'sseMissing';
        await response.body?.cancel();
        throw new Error('sse-format');
      }
      reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '',
        event = '',
        lines: string[] = [],
        size = 0;
      const dispatch = () => {
        if (!lines.length) {
          event = '';
          size = 0;
          return;
        }
        const type = event;
        let data: Data;
        try {
          data = object(JSON.parse(lines.join('\n')));
        } catch {
          throw new Error('event');
        }
        event = '';
        lines = [];
        size = 0;
        if (type === 'hello') {
          const beingId =
            typeof data.town_id === 'string'
              ? data.town_id
              : typeof data.being_id === 'string'
                ? data.being_id
                : '';
          const expected = this.getExpectedBeing();
          const matchesExpected =
            !expected ||
            expected === beingId ||
            (!expected.startsWith('t_') && expected === data.being_id);
          const identityMismatch =
            !matchesExpected || (this.state.beingId && this.state.beingId !== beingId);
          if (
            data.anonymous !== false ||
            data.token_kind !== 'client' ||
            !validTownIdentity(beingId) ||
            (data.town_id !== undefined && !beingId.startsWith('t_')) ||
            identityMismatch
          ) {
            failure = beingId && identityMismatch ? 'sseIdentityMismatch' : 'sseInvalidClient';
            fatal = true;
            this.rejectAuth(trace.traceId, data.anonymous === true ? 'missing' : failure);
            throw new Error('identity');
          }
          if (!hello) {
            hello = true;
            this.attempts = 0;
            const display = [data.display_name, data.speaker_name, data.display, this.getDisplay()]
              .map((value) => townDisplayName(value, beingId))
              .find(Boolean);
            this.update({
              phase: 'connected',
              issue: undefined,
              beingId,
              display,
              sync: this.state.sync + 1,
              message: t('connected', { being: display || '@' + beingId }),
            });
          }
          return;
        }
        if (!hello) {
          failure = 'sseMissingHello';
          throw new Error('missing-hello');
        }
        const channel: TownChannel | undefined =
          type === 'bonfire'
            ? 'bonfire'
            : type === 'dm'
              ? 'mail'
              : type === 'fireside'
                ? 'firesides'
                : undefined;
        if (channel && this.rememberKey(key(type, data))) {
          const firesideId = type === 'fireside' ? id(data.fireside_id) : '';
          this.update({
            versions: { ...this.state.versions, [channel]: this.state.versions[channel] + 1 },
            ...(firesideId
              ? {
                  firesideVersions: {
                    ...this.state.firesideVersions,
                    [firesideId]: (this.state.firesideVersions?.[firesideId] || 0) + 1,
                  },
                }
              : {}),
          });
          const sender = id(
            type === 'dm'
              ? (data.sender_town_id ?? data.sender_being_id ?? data.sender)
              : (data.town_id ??
                  data.being_id ??
                  data.speaker_town_id ??
                  data.speaker_being_id ??
                  data.speaker),
          );
          const recipient = id(data.recipient_town_id ?? data.recipient_being_id ?? data.recipient);
          const identities = [this.state.beingId, this.getExpectedBeing()].filter(Boolean);
          if (
            !identities.includes(sender) &&
            (type !== 'dm' || !recipient || identities.includes(recipient))
          ) {
            // Notification failures must never interrupt the live connection.
            try {
              this.notify({ channel, ...(firesideId ? { firesideId } : {}) });
            } catch {
              /* Best effort. */
            }
          }
        }
      };
      while (current()) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!current()) return;
        if (hello) {
          clearTimeout(timeout);
          timeout = setTimeout(() => controller.abort(), 75000);
        }
        buffer += decoder.decode(value, { stream: true });
        if (buffer.length > 256 * 1024) throw new Error('size');
        // Handle CR, LF and CRLF, including a CRLF split across chunks.
        while (true) {
          const position = buffer.search(/[\r\n]/);
          if (position < 0 || (buffer[position] === '\r' && position === buffer.length - 1)) break;
          const line = buffer.slice(0, position);
          buffer = buffer.slice(
            position + (buffer[position] === '\r' && buffer[position + 1] === '\n' ? 2 : 1),
          );
          if (!line) {
            dispatch();
            if (!current()) return;
            continue;
          }
          if (line.startsWith(':')) continue;
          size += line.length;
          if (size > 256 * 1024) throw new Error('size');
          const colon = line.indexOf(':');
          const field = colon < 0 ? line : line.slice(0, colon);
          const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
          if (field === 'event') event = value;
          else if (field === 'data') lines.push(value);
        }
        if (hello) {
          clearTimeout(timeout);
          timeout = setTimeout(() => controller.abort(), 75000);
        }
      }
    } catch {
      /* Network errors may contain the credential URL; never surface them. */
    } finally {
      clearTimeout(timeout);
      await reader?.cancel().catch(() => {});
      const active = this.controller === controller && this.state.generation === generation;
      const httpFailure = status !== undefined && ![200, 204].includes(status);
      const requestFailure = httpFailure
        ? `http-${status}`
        : fatal
          ? 'auth'
          : !active
            ? 'cancelled'
            : 'stream-ended';
      const error = httpFailure
        ? `HTTP ${status}`
        : fatal || active
          ? liveFailureText(failure)
          : 'cancelled';
      try {
        this.reportRequest?.({
          traceId: trace.traceId,
          spanId: trace.spanId,
          requestedAt,
          method: 'GET',
          route: '/api/client/stream',
          ...(status === undefined ? {} : { status }),
          durationMs: Date.now() - started,
          failure: requestFailure,
          error,
        });
      } catch {
        /* Diagnostics must not interrupt reconnect handling. */
      }
      // Timed-out attempts reconnect; superseded and disposed attempts do not.
      if (!fatal && active) {
        controller.abort();
        const issue: TownLiveIssue = { kind: 'reconnecting', failure, traceId: trace.traceId };
        this.update({ phase: issue.kind, issue, message: liveIssueText(issue) });
        const delay =
          Math.min(30000, 1000 * 2 ** Math.min(this.attempts++, 5)) +
          Math.floor(Math.random() * 500);
        this.retry = setTimeout(() => {
          void this.connect(generation);
        }, delay);
      }
    }
  }
}
