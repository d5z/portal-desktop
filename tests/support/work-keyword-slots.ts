/**
 * SPEC-S6b 6.1. The words in 「什么时候先问你」 are data: a person or the Being typed them, and the task service ships a
 * first set. A scan for wording the page must not use reads the page's own words, so it leaves out what a word block
 * holds: the word itself (`<span data-slot="keyword">`) and the same word where the block's own button says it again
 * (`aria-label="删掉「…」"`, the button that follows the word in the same block).
 *
 * Nothing else is left out. The title of the kind, the box that adds a word, the form that asks why a word goes, the
 * list of the last changes and every other line of the panel are read as they are, the word in them included.
 */
export const withoutKeywordSlots = (html: string) =>
  html.replace(/(<span data-slot="keyword">)([^<]*)(<\/span><button\b[^>]*\saria-label="删掉「)([^"]*)(」")/g,
    (whole, open: string, word: string, between: string, echoed: string, close: string) => echoed === word ? `${open}${between}${close}` : whole);
