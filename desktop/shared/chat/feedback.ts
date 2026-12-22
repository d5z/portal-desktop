/** A Being reply can propose only editable fields, never a submission or account data. */
export type FeedbackDraft = {
  type: 'being.feedback';
  version: 1;
  description: string;
  category: 'bug' | 'feature_request' | 'other';
};

export function isFeedbackText(text: string) {
  return (
    /^\s*(?:```(?:json|being\.feedback)?\s*)?\{/.test(text) &&
    /"type"\s*:\s*"being\.feedback"/.test(text)
  );
}

export function parseFeedbackDraft(text: string): FeedbackDraft | undefined {
  if (text.length > 64 * 1024 || !isFeedbackText(text)) return;
  const fence = /^\s*```(?:json|being\.feedback)?\s*\n([\s\S]*?)\n```\s*$/.exec(text);
  let value: unknown;
  try {
    value = JSON.parse(fence?.[1] ?? text);
  } catch {
    return;
  }
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 4) return;
  const { type, version, description, category } = value as Record<string, unknown>;
  if (
    type !== 'being.feedback' ||
    version !== 1 ||
    typeof description !== 'string' ||
    description.length > 65535 ||
    (category !== 'bug' && category !== 'feature_request' && category !== 'other')
  )
    return;
  return { type, version, description: description.trim(), category };
}
