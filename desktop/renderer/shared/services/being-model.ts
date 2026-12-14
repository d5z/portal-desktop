export function beingModelRequest(
  endpoint: string | undefined,
  path: string,
  init: RequestInit = {},
) {
  const headers = new Headers(init.headers);
  if (endpoint) headers.set('X-Portal-Being-Endpoint', endpoint);
  return fetch(`beings://chat${path}`, {
    ...init,
    headers,
    credentials: 'omit',
    cache: 'no-store',
  });
}

export async function readLlmResponse<T>(
  response: Response,
): Promise<Partial<T> & { error?: string }> {
  const text = await response.text();
  const empty: Partial<T> = {};
  try {
    return text ? JSON.parse(text) : empty;
  } catch {
    return { ...empty, error: text };
  }
}
