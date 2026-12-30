export interface WebSearchResult {
  query: string;
  loading: boolean;
  error: string;
  entries: { id: string; text: string; sceneId: string; role?: string; at?: string }[];
}

export function searchView(query: string, result?: WebSearchResult) {
  if (!query.trim()) return { status: 'prompt', entries: [] } as const;
  if (result?.query !== query) return { status: 'loading', entries: [] } as const;
  const { entries, loading, error } = result;
  if (error) return { status: 'partial', entries, error } as const;
  if (loading) return { status: 'loading', entries } as const;
  return { status: entries.length ? 'matches' : 'empty', entries } as const;
}
