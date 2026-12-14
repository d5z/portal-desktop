import { t } from '../../locales/chat-runtime';
import {
  generationWait,
  type GenerationSnapshot,
  type ImageGenerationJob,
} from '../../../shared/files/generation';

export interface GenerationViewState {
  snapshot?: GenerationSnapshot;
  notice?: string;
  busy: boolean;
  canQuery: boolean;
}
export class GenerationQueryError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
export type GenerationQuery = (path: string, signal: AbortSignal) => Promise<GenerationSnapshot>;
export function imageGenerationQuery(endpoint: string, being: string): GenerationQuery {
  return async (path, signal) => {
    const response = await fetch(
      typeof window !== 'undefined' && window.beings ? 'beings://chat' + path : path,
      {
        headers: { 'X-Portal-Being-Endpoint': endpoint, 'X-Portal-Generation-Being': being },
        signal,
        cache: 'no-store',
        credentials: 'omit',
      },
    );
    if (!response.ok) {
      const messages: Record<number, string> = {
        401: t('invalidCredentialsReconnectToBeing'),
        403: t('thisConnectionLacksPermissionToCheck'),
        404: t('imageNotFound'),
        429: t('tooManyRequestsTryAgainLater'),
      };
      const diagnostic =
        response.status === 409 ? await response.json().catch(() => null) : undefined;
      throw new GenerationQueryError(
        typeof diagnostic?.error === 'string'
          ? diagnostic.error
          : messages[response.status] ||
              t('generationStatusUnavailableHttpStatus', { status: response.status }),
        response.status,
      );
    }
    return response.json();
  };
}
/** One read-only polling lifecycle. A restored history receipt starts a fresh GET, never a POST. */
export function watchImageGeneration(
  job: ImageGenerationJob,
  query: GenerationQuery,
  update: (state: GenerationViewState) => void,
) {
  let stopped = false,
    controller: AbortController | undefined,
    timer: ReturnType<typeof setTimeout> | undefined;
  let snapshot: GenerationSnapshot | undefined,
    failures = 0;
  function publish(notice?: string, busy = false, canQuery = false) {
    if (!stopped) update({ snapshot, notice, busy, canQuery });
  }
  function schedule(delay: number) {
    timer = setTimeout(() => {
      timer = undefined;
      void poll();
    }, delay);
  }
  async function poll() {
    if (stopped || controller) return;
    if (job.submission === 'rejected') {
      publish(
        job.error_code ? t('rejectedWithCode', { code: job.error_code }) : t('submissionRejected'),
      );
      return;
    }
    const current = new AbortController();
    controller = current;
    publish(undefined, true);
    try {
      const id = snapshot?.id || job.generation_id;
      const result = await query(
        '/api/being-service/v1/generations/' + (id || `by-request/${job.client_request_id}`),
        AbortSignal.any([current.signal, AbortSignal.timeout(30000)]),
      );
      if (current.signal.aborted || stopped) return;
      if (!result || result.client_request_id !== job.client_request_id || (id && result.id !== id))
        throw new GenerationQueryError(t('taskIdMismatchCheckTheReceipt'), 409);
      snapshot = result;
      failures = 0;
      const next = generationWait(result);
      publish(next.notice, false, !!next.notice);
      if (next.delay !== undefined) schedule(next.delay);
    } catch (error) {
      if (current.signal.aborted || stopped) return;
      const permanent =
        error instanceof GenerationQueryError &&
        [400, 401, 403, 404, 409, 405].includes(error.status);
      failures++;
      const retrying = !permanent && failures < 5;
      publish(
        error instanceof GenerationQueryError
          ? error.message + (retrying ? t('reconnectingSuffix') : '')
          : retrying
            ? t('connectionRetry')
            : t('queryInterruptedTryAgain'),
        false,
        !retrying,
      );
      if (retrying) schedule(Math.min(2000 * 2 ** (failures - 1), 30000));
    } finally {
      if (controller === current) controller = undefined;
    }
  }
  void poll();
  return {
    retry() {
      if (stopped || controller) return;
      clearTimeout(timer);
      failures = 0;
      void poll();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      controller?.abort();
    },
  };
}
