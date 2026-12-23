// Display labels must not change the identity used for history or scene routing.
export function resolveBeingName(id: string | undefined, ...names: unknown[]) {
  const fallback = id?.trim();
  for (const value of names) {
    if (typeof value !== 'string') continue;
    const name = value.trim();
    if (name && name !== fallback && !/^(?:my )?being$/i.test(name)) return name;
  }
  return fallback || 'Being';
}

// Home-only sessions have no direct Heart credential. Their profile owns the display name.
export function resolveBeingDisplayName(input: {
  homeOnly: boolean;
  id?: string;
  chatName?: string;
  townName?: string;
  profileName?: string;
}) {
  const { homeOnly, id, chatName, townName, profileName } = input;
  return homeOnly
    ? resolveBeingName(id, profileName)
    : resolveBeingName(id, chatName, townName, profileName);
}

const palettes = ['teal', 'indigo', 'clay', 'blue'] as const;
const initials =
  typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

export function beingMonogram(name: string, id: string) {
  let hash = 2166136261;
  for (const character of id) hash = Math.imul(hash ^ character.codePointAt(0)!, 16777619);
  const palette = palettes[(hash >>> 0) % palettes.length];
  const initial =
    initials?.segment(name)[Symbol.iterator]().next().value?.segment ?? Array.from(name)[0] ?? 'B';
  return { initial, palette };
}
