import { t } from '../locales/chat';
import { ENVIRONMENT, HEART_ORIGIN, otherHeartEnvironment } from '../../shared/environment';
export interface Connection {
  endpoint: string;
  being: string;
  token: string;
  relaySecret: string;
  relayEndpoint?: string;
  link: string;
  authMode?: 'loom_token' | 'relay_header';
  homeAccountId?: string;
}

export function parseConnection(input: string): Connection {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new Error(t('enterTheCompleteBeingLink'));
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new Error(t('httpsRequired'));
  }
  if (url.username || url.password || !/^\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname)) {
    throw new Error(t('useTheFormatHttpsHostBeing'));
  }
  if (otherHeartEnvironment(url.hostname)) throw new Error(t('otherHeartEnvironment'));
  const token = url.searchParams.get('token') || '';
  // Portal parses token verbatim rather than URL-decoding it. Restrict to URL-safe tokens.
  if (!/^[a-zA-Z0-9._~-]{1,2048}$/.test(token)) throw new Error(t('theLinkNeedsAValidToken'));
  const being = url.pathname.replaceAll('/', '');
  const endpoint = `${url.origin}/${being}`;
  const relaySecret =
    url.searchParams.get('relay_secret') || url.searchParams.get('secret') || token;
  if (/[\r\n]/.test(relaySecret)) throw new Error(t('invalidRelaySecret'));
  return { endpoint, being, token, relaySecret, link: `${endpoint}/?token=${token}` };
}

// Validate the transport boundary without deriving an identity or rewriting
// the directory. The original escaping and trailing slash also identify IPC calls.
export function cnHeartDirectory(endpoint: string) {
  const prefix = HEART_ORIGIN + '/';
  if (!endpoint.startsWith(prefix) || !endpoint.endsWith('/')) return false;
  return endpoint
    .slice(prefix.length, -1)
    .split('/')
    .every((part) => {
      if (!/^[A-Za-z0-9._~%-]+$/.test(part)) return false;
      try {
        const decoded = decodeURIComponent(part);
        return decoded !== '.' && decoded !== '..' && !/[\p{Cc}\/\\?#%]/u.test(decoded);
      } catch {
        return false;
      }
    });
}

export function supportsHomePortal(connection: Connection | null | undefined) {
  if (!connection?.homeAccountId) return false;
  if (connection.authMode === 'relay_header')
    return (
      !!connection.relaySecret &&
      (ENVIRONMENT === 'cn'
        ? cnHeartDirectory(connection.endpoint)
        : connection.endpoint === HEART_ORIGIN + '/' + connection.being) &&
      connection.relayEndpoint === instanceRelayEndpoint(connection.being)
    );
  return (
    ENVIRONMENT !== 'cn' &&
    connection.authMode === 'loom_token' &&
    /^[a-zA-Z0-9._~-]+$/.test(connection.token)
  );
}

function instanceRelayEndpoint(being: string) {
  if (ENVIRONMENT === 'cn') return `wss://${new URL(HEART_ORIGIN).host}/${being}/_relay`;
}

export function homeConnection(
  value: Record<string, unknown>,
  accountId: string,
): Connection | undefined {
  const { auth_mode: authMode, credential } = value;
  const heart =
    ENVIRONMENT === 'cn'
      ? (value.heart as
          { endpoint?: unknown; heart_id?: unknown; relay_endpoint?: unknown } | undefined)
      : undefined;
  const endpoint = heart?.endpoint ?? value.endpoint;
  const being = heart?.heart_id ?? value.heart_being_id;
  if (
    typeof endpoint !== 'string' ||
    typeof being !== 'string' ||
    !/^[a-zA-Z0-9_-]+$/.test(being) ||
    typeof credential !== 'string' ||
    !/^[!-~]{1,2048}$/.test(credential) ||
    (authMode !== 'loom_token' && authMode !== 'relay_header')
  )
    return;
  let base = endpoint;
  let relayEndpoint: string | undefined;
  if (ENVIRONMENT === 'cn') {
    // Home flattens the provisioning result in being_connection. Reject conflicting
    // fields when the original Heart record is also supplied.
    const expected = instanceRelayEndpoint(being);
    const advertised = heart?.relay_endpoint ?? value.relay_endpoint ?? expected;
    if (
      authMode !== 'relay_header' ||
      !cnHeartDirectory(endpoint) ||
      (value.endpoint != null && value.endpoint !== endpoint) ||
      (value.heart_being_id != null && value.heart_being_id !== being) ||
      typeof advertised !== 'string' ||
      advertised !== expected ||
      (value.relay_endpoint != null && value.relay_endpoint !== advertised)
    )
      return;
    relayEndpoint = advertised;
  } else {
    if (!URL.canParse(endpoint)) return;
    const url = new URL(endpoint);
    if (
      url.protocol !== 'https:' ||
      otherHeartEnvironment(url.hostname) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.pathname !== '/' + being && url.pathname !== '/' + being + '/')
    )
      return;
    base = url.origin + '/' + being;
  }
  return {
    endpoint: base,
    relayEndpoint,
    being,
    authMode,
    homeAccountId: accountId,
    token: authMode === 'loom_token' ? credential : '',
    relaySecret: authMode === 'relay_header' ? credential : '',
    link: authMode === 'loom_token' ? base + '/?token=' + encodeURIComponent(credential) : base,
  };
}

export function supportsSkydive(connection: Connection | null) {
  return (
    !!connection &&
    connection.authMode !== 'relay_header' &&
    /^[A-Za-z0-9_-]{1,128}$/.test(connection.being) &&
    /^[A-Za-z0-9._~-]{16,2048}$/.test(connection.token)
  );
}

export function redact(text: string, secrets: string[] = []): string {
  let safe = text.replace(/\u001b\[[0-9;]*m/g, '');
  for (const secret of secrets
    .filter(Boolean)
    .flatMap((value) => [value, encodeURIComponent(value)])
    .sort((a, b) => b.length - a.length))
    safe = safe.split(secret).join('[redacted]');
  return safe.replace(/((?:token|secret|api_key)=)[^\s&"']+/gi, '$1[redacted]');
}

/** Scrub credential fields in external log text before it is embedded in JSON or archived. */
export function redactLog(text: string, secrets: string[]): string {
  return redact(text, secrets)
    .replace(
      /((?:authorization|x-relay-secret)\s*[":=]+\s*["']?)(?:bearer\s+)?[^\s,"'}]+/gi,
      '$1[redacted]',
    )
    .replace(
      /(["']?(?:token|secret|password|api[_-]?key|access[_-]?token)["']?\s*[:=]\s*)("(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s,"'}]+)/gi,
      (_match, prefix: string, value: string) =>
        prefix +
        (value.startsWith('"')
          ? '"[redacted]"'
          : value.startsWith("'")
            ? "'[redacted]'"
            : '[redacted]'),
    );
}
