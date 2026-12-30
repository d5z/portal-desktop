import { replyFailure } from './document-failure';

const prefix = /^LLM API error 429\b(?:\s+Too Many Requests\b)?[:\s]*/i;

export type ModelLimitTitle =
  'modelQuotaInsufficient' | 'modelRateLimited' | 'modelRequestRejected';

function modelLimitTitle(reason: string, code?: unknown): ModelLimitTitle {
  if (code === 'insufficient_quota' || /\binsufficient_quota\b/i.test(reason))
    return 'modelQuotaInsufficient';
  if (code === 'rate_limit_exceeded') return 'modelRateLimited';
  if (
    /\binsufficient quota\b|\bquota (?:has been |is )?(?:exceeded|exhausted)\b|\bexceeded your (?:current )?quota\b|(?:额度|配额)(?:已经?)?(?:用尽|耗尽|不足)/i.test(
      reason,
    )
  )
    return 'modelQuotaInsufficient';
  if (
    /\brate_limit_exceeded\b|\brate (?:limit exceeded|exceeded|limited)\b|\bretry after \d+|请求(?:过于|太)?频繁|暂时限流|临时限流/i.test(
      reason,
    )
  )
    return 'modelRateLimited';
  return 'modelRequestRejected';
}

export function streamLimitTitle(message: string, code?: unknown) {
  if (typeof message !== 'string') return;
  if (prefix.test(message)) return modelLimitTitle(message.replace(prefix, ''), code);
  if (code === 'insufficient_quota' || code === 'rate_limit_exceeded')
    return modelLimitTitle('', code);
}

export function httpLimit(body: string) {
  let message = body;
  let code: unknown;
  try {
    const data = JSON.parse(body);
    const error = data?.error ?? data;
    code = error?.code;
    message = typeof error?.message === 'string' ? error.message : '';
  } catch {
    // Servers can also return a plain-text reason.
  }
  return {
    title: modelLimitTitle(message.replace(prefix, ''), code),
    detail: replyFailure(message, 'send', '', 'HTTP 429'),
  };
}
