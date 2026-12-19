export interface EnvelopeActions {
  letter: { zh: string; en: string };
  english: boolean;
  reread: boolean;
  confirm: () => Promise<void>;
  complete: () => void;
  refresh: () => void;
  close?: () => void;
  manage: () => void;
  logout: () => void;
}
export function mountEnvelope(root: ShadowRoot, actions: EnvelopeActions): () => void;
