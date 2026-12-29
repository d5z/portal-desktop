// Only the desktop proxy sets these headers. Upstream errors keep their HTTP response.
export const chatFailureHeader = 'X-Portal-Chat-Error';
export const chatNetworkCodeHeader = 'X-Portal-Chat-Network-Code';

export function chatResponseFailure(response: Response, desktopProxy: boolean) {
  if (response.ok) return;
  const local = desktopProxy ? response.headers.get(chatFailureHeader) : null;
  if (
    local === 'network' ||
    local === 'timeout' ||
    local === 'cancelled' ||
    local === 'disconnected' ||
    local === 'client'
  )
    return local;
  return chatHttpFailure(response.status);
}

export function chatHttpFailure(status: number) {
  switch (status) {
    case 401:
      return 'credentials';
    case 403:
      return 'forbidden';
    case 408:
    case 504:
      return 'timeout';
    default:
      return 'http';
  }
}

// Electron can reject a timed-out fetch with AbortError. The signal owns the cause.
// Keep only the network error code, never a message (which may contain the full URL).
export function chatNetworkFailure(error: unknown, signal: AbortSignal) {
  const reason = signal.aborted ? signal.reason : error;
  if (reason instanceof Error && reason.name === 'TimeoutError')
    return { failure: 'timeout', code: 'TimeoutError' } as const;
  if (signal.aborted) return { failure: 'cancelled' } as const;
  const code =
    reason instanceof Error ? /^net::(ERR_[A-Z_]+)\b/.exec(reason.message)?.[1] : undefined;
  const timeout = code === 'ERR_TIMED_OUT' || code === 'ERR_CONNECTION_TIMED_OUT';
  return { failure: timeout ? 'timeout' : 'network', code } as const;
}
