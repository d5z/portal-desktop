// Local desktop route, never forwarded to Home.
export const feedbackLogArchive = '/feedback/log-archive';
export const feedbackUploads = '/v1/me/feedback/uploads';
export const feedbackTickets = '/v1/me/feedbacks';
export const recoveryEmail = '/v1/me/recovery-email';
export const feedbackId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export const feedbackFileLimit = 1024 ** 3;
export const feedbackImageLimit = 5;

export function feedbackMethod(path: string) {
  if (path === recoveryEmail || path === feedbackLogArchive) return 'GET';
  if (path === feedbackTickets || path === feedbackUploads) return 'POST';
  if (
    path.startsWith(feedbackTickets + '/') &&
    feedbackId.test(path.slice(feedbackTickets.length + 1))
  )
    return 'GET';
  if (!path.startsWith(feedbackUploads + '/')) return;
  const [id, action, ...rest] = path.slice(feedbackUploads.length + 1).split('/');
  if (rest.length || !feedbackId.test(id)) return;
  if (action === 'parts' || action === 'complete') return 'POST';
  // Local, opaque handle to an OSS PUT signed by Home.
  if (action === 'content') return 'PUT';
}
