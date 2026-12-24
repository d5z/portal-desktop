import { localized } from '../../../shared/i18n';
import { t } from '../locales/common';
export const SCENE_DRAFT_MAX_LENGTH = 16000;
export type SceneView =
  | 'work'
  | 'ui-examples'
  | 'chat'
  | 'town'
  | 'bonfire'
  | 'firesides'
  | 'mail'
  | 'seeds'
  | 'embers'
  | 'scrolls'
  | 'kits'
  | 'portal'
  | 'announcements'
  | 'contacts'
  | 'plugins';
export const sceneExcerpt = (text: string) =>
  text.length > 2000 ? text.slice(0, 2000) + t('excerptLimit') : text;
export interface SceneResource {
  id: string;
  title: string;
  author?: string;
  revision?: string;
  excerpt: string;
  private: boolean;
}
export interface SceneObservation {
  sceneId: string;
  view: SceneView;
  title: string;
  identity: string;
  revision: number;
  observedAt: string;
  status: 'loading' | 'ready' | 'error';
  count?: number;
  scope: string;
  filters: Record<string, string>;
  selection?: SceneResource;
}
export interface SceneEvent {
  id: string;
  at: string;
  label: string;
  scene: string;
  state?: string;
}
export interface SceneEnvelope {
  schema: 'being.environment/v1';
  messageId: string;
  source: { channel: 'portal-desktop'; instanceId: string };
  audience: string;
  capturedAt: string;
  environment: SceneObservation;
  delivery: 'local-only';
}
export const sceneTitles = localized((): Record<SceneView, string> => ({
  work: t('work'),
  'ui-examples': t('interactiveExamples'),
  chat: t('chatWithYourBeing'),
  town: t('townSquare'),
  bonfire: t('bonfire'),
  firesides: t('firesides'),
  mail: t('directMessages'),
  seeds: t('seedGarden'),
  embers: t('bookshelf'),
  scrolls: t('scrolls'),
  kits: t('workshop'),
  portal: t('portalSettings'),
  announcements: t('announcements'),
  contacts: t('contacts'),
  plugins: t('clientPlugins'),
}));
export class SceneStore extends EventTarget {
  readonly instanceId = crypto.randomUUID();
  current: SceneObservation = {
    sceneId: 'desktop:chat:unconnected',
    view: 'chat',
    title: sceneTitles().chat,
    identity: '',
    revision: 1,
    observedAt: new Date().toISOString(),
    status: 'loading',
    scope: t('notConnected'),
    filters: {},
  };
  history: SceneEvent[] = [];
  visits = new Map<string, { title: string; view: SceneView; at: string }>();
  reference: SceneObservation | null = null;
  envelopes: SceneEnvelope[] = [];
  being = '';
  endpoint = '';
  private versions = new Map<string, number>();
  private notify() {
    this.dispatchEvent(new Event('change'));
  }
  event(label: string, scene = this.current.title, state?: string) {
    this.history = [
      { id: crypto.randomUUID(), at: new Date().toISOString(), label, scene, state },
      ...this.history,
    ].slice(0, 50);
    this.notify();
  }
  configure(being: string, endpoint: string) {
    if (this.being === being && this.endpoint === endpoint) return;
    const switched = Boolean(
      (this.endpoint || this.being) && (this.endpoint !== endpoint || this.being !== being),
    );
    this.being = being;
    this.endpoint = endpoint;
    if (switched) this.resetIdentity();
    if (this.current.view === 'chat') this.enter('chat');
    this.notify();
  }
  resetIdentity() {
    this.reference = null;
    this.envelopes = [];
    this.history = [];
    this.visits.clear();
    this.versions.clear();
    this.current = {
      ...this.current,
      identity: '',
      selection: undefined,
      count: undefined,
      filters: {},
      status: 'loading',
    };
    this.dispatchEvent(new Event('identity-reset'));
    this.notify();
  }
  enter(view: SceneView) {
    const id =
      view === 'chat'
        ? `conversation:${this.endpoint || 'unconnected'}`
        : ['portal', 'ui-examples', 'work'].includes(view)
          ? `desktop:${this.instanceId}:${view}`
          : `town:https://beings.town:${view}`;
    if (this.current.view === view && this.current.sceneId === id) return;
    this.update({
      sceneId: id,
      view,
      title: sceneTitles()[view],
      identity: view === 'chat' ? this.being : '',
      scope: t('notYetLoaded'),
      status: 'loading',
      filters: {},
      selection: undefined,
      count: undefined,
    });
    this.event(t('enteredScene'));
  }
  update(patch: Partial<SceneObservation>) {
    const next = { ...this.current, ...patch };
    // A page refresh does not imply that all loaded content was visible or read.
    const id = next.sceneId;
    next.revision = (this.versions.get(id) || 0) + 1;
    this.versions.set(id, next.revision);
    next.observedAt = new Date().toISOString();
    this.current = next;
    this.visits.delete(id);
    this.visits.set(id, { title: next.title, view: next.view, at: next.observedAt });
    if (this.visits.size > 20) this.visits.delete(this.visits.keys().next().value!);
    this.notify();
  }
  select(resource: SceneResource) {
    this.reference = null;
    this.dispatchEvent(new Event('selection-changed'));
    this.update({ selection: structuredClone(resource) });
    this.event(t('selectedATopic'));
  }
  pin() {
    if (!this.current.selection) return;
    this.reference = structuredClone(this.current);
    this.event(t('keptAReferenceWithItsSource'));
  }
  capture(messageId: string) {
    const observation = structuredClone(this.reference || this.current);
    const envelope: SceneEnvelope = {
      schema: 'being.environment/v1',
      messageId,
      source: { channel: 'portal-desktop', instanceId: this.instanceId },
      audience: this.being,
      capturedAt: new Date().toISOString(),
      environment: observation,
      delivery: 'local-only',
    };
    // Excerpts stay in the explicit reference preview; environment snapshots carry IDs, not private text.
    if (envelope.environment.selection) envelope.environment.selection.excerpt = '';
    this.envelopes = [envelope, ...this.envelopes].slice(0, 30);
    this.event(
      t('capturedTheSceneAtSendTime'),
      observation.title,
      t('contextStoredOnlyOnThisDevice'),
    );
    return envelope;
  }
}
