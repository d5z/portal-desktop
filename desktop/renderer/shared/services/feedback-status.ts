// Only a durable Being reply identifies a card. Local row IDs change on reload.
export function feedbackCardKey(
  account: string | undefined,
  being: string,
  epoch: string | null,
  scene: string | undefined,
  seq: number | undefined,
) {
  if (!account || !scene || !seq) return;
  return 'beings:feedback:v1:' + JSON.stringify([account, being, epoch, scene, seq]);
}

const submitted = new Set<string>();

export function feedbackSubmitted(key: string) {
  if (submitted.has(key)) return true;
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

export function markFeedbackSubmitted(key: string) {
  submitted.add(key);
  try {
    localStorage.setItem(key, '1');
  } catch {
    // Storage may be full. The same server key still protects subsequent attempts.
  }
}
