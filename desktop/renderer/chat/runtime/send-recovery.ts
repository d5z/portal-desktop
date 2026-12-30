import type { ChatState, Message } from '../models/chat';

interface Draft {
  id: string;
  text: string;
  after: number;
  epoch: string | null;
  edited: boolean;
}

// A tab-local checkpoint, never an outbox entry. No protocol fields are added.
export function createSendRecovery(state: ChatState) {
  const scope = state.params.get('chat_cache_scope') || state.params.get('history_scope');
  const scene = state.currentScene.sceneId;
  const key =
    !state.desktop && scope && scene
      ? 'beings:timeout-draft:' + JSON.stringify([scope, scene])
      : undefined;
  const composer = state.composer;
  let draft: Draft | undefined;
  let local: Message | undefined;

  function persist() {
    if (!key) return;
    try {
      if (draft) sessionStorage.setItem(key, 'v2:' + JSON.stringify(draft));
      else sessionStorage.removeItem(key);
    } catch {
      // Retain in-memory recovery when storage is blocked.
    }
  }

  function edit(text: string) {
    if (!draft || text === draft.text) return;
    draft = text ? { ...draft, text, edited: true } : undefined;
    persist();
  }

  function restore(id?: string) {
    if (!draft || draft.id !== id || composer.text) return;
    composer.text = draft.text;
    composer.saveRecovery = edit;
  }

  if (key) {
    try {
      const raw = sessionStorage.getItem(key);
      if (raw) {
        const saved = raw.startsWith('v2:')
          ? JSON.parse(raw.slice(3))
          : { id: crypto.randomUUID(), text: raw, edited: true, after: 0, epoch: null };
        if (
          typeof saved?.id === 'string' &&
          typeof saved.text === 'string' &&
          Number.isSafeInteger(saved.after) &&
          typeof saved.edited === 'boolean' &&
          (saved.epoch === null || typeof saved.epoch === 'string')
        ) {
          draft = saved;
          restore(saved.id);
        }
      }
    } catch {
      // An unavailable or invalid checkpoint must not prevent startup.
    }
  }

  function begin(text: string, after: number, message?: Message | null) {
    if (!key || !text.trim()) return;
    composer.saveRecovery = undefined;
    local = message ?? undefined;
    draft = { id: crypto.randomUUID(), text, after, epoch: state.historyEpoch, edited: false };
    persist();
    return draft.id;
  }

  function confirm(id?: string) {
    if (!draft || id !== draft.id || draft.edited) return;
    if (composer.saveRecovery === edit) {
      composer.saveRecovery = undefined;
      composer.text = '';
    }
    draft = undefined;
    local = undefined;
    persist();
  }

  function reconcile() {
    const saved = draft;
    if (!saved || saved.edited || (saved.epoch && saved.epoch !== state.historyEpoch)) return;
    // On reload the local bubble no longer exists. Only a newer user row in
    // this scene can confirm the untouched checkpoint.
    if (
      state.items.some(
        (item) =>
          item.kind === 'message' &&
          item.role === 'user' &&
          item.sceneId === scene &&
          (item.historySeq ?? 0) > saved.after &&
          (local ? item === local : item.text.trim() === saved.text.trim()),
      )
    ) {
      confirm(saved.id);
      state.changed();
    }
  }

  function isRetry(text: string) {
    return draft && !draft.edited && draft.text === text && composer.saveRecovery === edit;
  }
  function retry(text: string) {
    if (local && !local.historySeq && isRetry(text)) return local;
  }
  function timeout(messageId?: string) {
    if (local && local.id === messageId && !local.historySeq) restore(draft?.id);
  }
  return { isRetry, timeout, begin, restore, confirm, reconcile, retry };
}
