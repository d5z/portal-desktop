// Display labels must not change the identity used for history or scene routing.
export function resolveBeingName(
  id: string | undefined,
  heartName: string | undefined,
  ...names: unknown[]
) {
  // Heart may explicitly name the Being "Being" or use its ID as its name.
  const current = heartName?.trim();
  if (current) return current;
  const fallback = id?.trim();
  for (const value of names) {
    if (typeof value !== 'string') continue;
    const name = value.trim();
    if (name && name !== fallback && !/^(?:my )?being$/i.test(name)) return name;
  }
  return fallback || 'Being';
}
