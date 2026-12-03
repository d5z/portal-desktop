export async function readLlmResponse<T>(response: Response): Promise<Partial<T> & { error?: string }> {
  const text = await response.text();
  const empty: Partial<T> = {};
  try {
    return text ? JSON.parse(text) : empty;
  } catch {
    return { ...empty, error: text };
  }
}
