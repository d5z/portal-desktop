export interface EnvelopeActions {
  letter: { zh: string; en: string };
  english: boolean;
  reread: boolean;
  fromArchive: boolean;
  prepareArchive: (unread: boolean) => void;
  confirm: () => Promise<void>;
  complete: () => void;
  refresh: () => void;
  close?: () => void;
  manage: () => void;
  logout: () => void;
}
export function mountEnvelope(root: ShadowRoot, actions: EnvelopeActions): () => void;
