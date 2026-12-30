import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { Links } from 'marked';
import { lexFileMarkdown } from '../../../shared/files/markdown';

export const MarkdownReferences = createContext<Links>({});

/** Preserve document-level image/link definitions when an answer is split around artifacts. */
export function MarkdownReferenceScope({ text, children }: { text: string; children: ReactNode }) {
  const inherited = useContext(MarkdownReferences);
  const references = useMemo(
    () => ({ ...inherited, ...lexFileMarkdown(text).links }),
    [text, inherited],
  );
  return <MarkdownReferences.Provider value={references}>{children}</MarkdownReferences.Provider>;
}
