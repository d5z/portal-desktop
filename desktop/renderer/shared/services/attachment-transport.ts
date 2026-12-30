import { CHANNEL_ATTACHMENTS_ENABLED } from '../../../shared/environment';

// One chat frame owns one connection. Only the host adapter knows how to authorize requests.
type BrowserAttachments = {
  endpoint: string;
  readOnly?: boolean;
  request(path: string, init: RequestInit): Promise<Response>;
};
let browser: BrowserAttachments | undefined;
export function bindBrowserAttachments(adapter: BrowserAttachments) {
  browser = adapter;
}
export function hasBrowserAttachments(capability: 'read' | 'write' = 'read') {
  return !!browser && (capability === 'read' || !browser.readOnly);
}
// File encoding and delivery must agree about whether the channel gateway is available.
export function usesAttachmentGateway(desktop: boolean, params: URLSearchParams) {
  return desktop
    ? CHANNEL_ATTACHMENTS_ENABLED && !params.has('home_session')
    : hasBrowserAttachments('write');
}
export function attachmentFetch(endpoint: string, path: string, init: RequestInit = {}) {
  if (browser) {
    if (browser.endpoint !== endpoint)
      return Promise.reject(new Error('Attachment connection changed'));
    if (browser.readOnly && (init.method ?? 'GET') !== 'GET')
      return Promise.reject(new Error('Attachment connection is read-only'));
    return browser.request(path, init);
  }
  const headers = new Headers(init.headers);
  headers.set('X-Portal-Being-Endpoint', endpoint);
  return fetch('beings://chat' + path, { ...init, headers });
}
export function attachmentContentPath(id: string, inline = false, artifact?: string) {
  return (
    '/api/attachments/' +
    encodeURIComponent(id) +
    (artifact ? '/artifacts/' + encodeURIComponent(artifact) : '') +
    '/content' +
    (inline ? '?inline=true' : '')
  );
}

export function downloadBlob(name: string, blob: Blob) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
