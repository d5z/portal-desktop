import { t } from './locales';
import type { ChatScene } from '../desktop/shared/chat/scenes';
import { requestTownPairCode } from '../desktop/shared/town/pair-code';
import type { WebConnection } from './connection';

type Pairing = { token: string; beingId: string; display?: string };
export class WebTownPairing {
  private attempt?: { id: string; controller: AbortController };
  constructor(
    private options: {
      connection(): WebConnection | null;
      currentScene(): ChatScene | undefined;
      resolve(connection: WebConnection): Promise<WebConnection>;
      generation(): number;
      pair(input: { beingId: string; code: string }, signal: AbortSignal): Promise<Pairing>;
      save(result: Pairing): void;
      fetcher?: typeof fetch;
      timeoutMs?: number;
      prompt?(): Promise<string>;
    },
  ) {}
  cancel(id?: string) {
    if (!this.attempt || (id && this.attempt.id !== id)) return true;
    this.attempt.controller.abort();
    this.attempt = undefined;
    return true;
  }
  async start(input: { requestId: string; beingId: string }) {
    if (!/^[a-zA-Z0-9-]{16,64}$/.test(input?.requestId || ''))
      throw new Error(t('invalidPairingRequest'));
    if (this.attempt) throw new Error(t('pairingInProgressWaitForIt'));
    const connection = this.options.connection();
    if (!connection?.portalFetch && !connection?.token) throw new Error(t('connectBeforePairing'));
    if ((connection.beingId ?? connection.name) !== input.beingId)
      throw new Error(t('beingChanged'));
    const scene = this.options.currentScene();
    const attempt = { id: input.requestId, controller: new AbortController() };
    this.attempt = attempt;
    const generation = this.options.generation();
    let timedOut = false;
    let confirming = false;
    const timer = setTimeout(() => {
      timedOut = true;
      attempt.controller.abort();
    }, this.options.timeoutMs ?? 90000);
    const current = () => {
      attempt.controller.signal.throwIfAborted();
      const next = this.options.connection();
      if (
        this.attempt !== attempt ||
        this.options.currentScene()?.scene_id !== scene?.scene_id ||
        next?.endpoint !== connection.endpoint ||
        next.token !== connection.token ||
        next.relaySecret !== connection.relaySecret ||
        this.options.generation() !== generation
      )
        throw new Error(t('yourIdentityChangedStartPairingAgain'));
    };
    try {
      const resolved = await this.options.resolve(connection);
      const prompt = await this.options.prompt?.();
      current();
      const code = await requestTownPairCode(
        { endpoint: resolved.api, token: connection.token },
        scene,
        attempt.controller.signal,
        resolved.portalFetch ?? this.options.fetcher,
        prompt,
      );
      current();
      confirming = true;
      const paired = await this.options.pair(
        { beingId: input.beingId, code },
        attempt.controller.signal,
      );
      confirming = false;
      current();
      // Storage is synchronous: cancellation cannot interrupt a half-save.
      this.options.save(paired);
    } catch (error) {
      if (timedOut) throw new Error(t(confirming ? 'pairConfirmTimeout' : 'pairingTimeout'));
      if (attempt.controller.signal.aborted) throw new Error(t('automaticPairingCanceled'));
      if (confirming && error instanceof Error)
        throw new Error(t('pairConfirmFailed', { reason: error.message }));
      throw error;
    } finally {
      clearTimeout(timer);
      attempt.controller.abort();
      if (this.attempt === attempt) this.attempt = undefined;
    }
  }
}
