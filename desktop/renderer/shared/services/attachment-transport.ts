// One chat frame owns one connection. Only the host adapter knows how to authorize requests.
type BrowserAttachments = {
  endpoint: string;
  request(path: string, init: RequestInit): Promise<Response>;
};
let browser: BrowserAttachments | undefined;
export function bindBrowserAttachments(adapter: BrowserAttachments) {
  browser = adapter;
}
export function hasBrowserAttachments() {
  return !!browser;
}
export function attachmentFetch(endpoint: string, path: string, init: RequestInit = {}) {
  if (browser) {
    if (browser.endpoint !== endpoint)
      return Promise.reject(new Error('Attachment connection changed'));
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
