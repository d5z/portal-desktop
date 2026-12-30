import { t } from '../../locales/chat-runtime';

const documentRead =
  /(?:读取|访问|打开).{0,16}文档|文档.{0,16}(?:读取|访问|打开)|(?:read|fetch|get|open)[ _.-]*(?:the )?(?:document|docx|doc)(?![a-z])|(?:document|docx|doc|portal_file)[ _.-](?:read|fetch|not_found|access|permission|forbidden)|feishu_app_scope_required/i;
const failure =
  /失败|无法|错误|无权|权限不足|不存在|超时|fail|error|denied|forbidden|not[ _-]?found|timeout|unauthorized|scope_required|EACCES|ENOENT|permission_required|"(?:ok|success)"\s*:\s*false/i;
const diagnostic =
  /\{|\b\w+_\w+\b|错误码|错误代码|\b\w*Error:|\n\s*at |Traceback|\bHTTP\s+[45]\d\d|\b[A-Z]+\d{3,}\b|\bE(?:ACCES|NOENT|PERM|TIMEDOUT)\b/i;

function recoveryKey(detail: string) {
  if (/feishu_app_scope_required/i.test(detail)) return 'feishuAppPermissions';
  if (/reauth|unauthorized|token_expired|授权失效|\b401\b/i.test(detail))
    return 'documentReconnect';
  if (/forbidden|permission|denied|EACCES|无权|权限|\b403\b/i.test(detail))
    return 'documentPermission';
  if (/not[ _-]?found|ENOENT|不存在|\b404\b/i.test(detail)) return 'documentMissing';
  return 'documentRetry';
}

export function documentHint(detail: string, source?: 'tool' | 'stream' | 'send') {
  const reason = recoveryKey(detail);
  // Only log event metadata. History/search rendering can run repeatedly.
  if (source)
    console.warn('[chat] document read failed', { source, reason, length: detail.length });
  return t(reason);
}

// Live and archived replies can echo the failure, even inside an incomplete code fence.
export function documentReply(text: string) {
  if (!diagnostic.test(text) || !documentRead.test(text)) return text;
  // A successful read may quote a JSON document that itself discusses errors.
  const prefix = text.split(/[`{]/, 1)[0];
  if (/已(?:经)?(?:成功)?读取|读取成功|successfully read/i.test(prefix)) return text;
  return failure.test(text) ? documentHint(text) : text;
}

export function replyFailure(
  message: unknown,
  source: 'stream' | 'send',
  request = '',
  fallback?: string,
) {
  const text = typeof message === 'string' ? message.trim() : '';
  if (documentRead.test(text) || (diagnostic.test(text) && documentRead.test(request)))
    return documentHint(text, source);
  if (!text || diagnostic.test(text)) {
    console.warn('[chat] reply failure', { source, length: text.length });
    return fallback ?? t('replyRetry');
  }
  return text;
}

// A failed Web POST attaches a warning to the original question. Only display
// trusted recovery text here, even if the server returned an unfamiliar format.
export function documentReadNotice(request: string, warning: string) {
  if (!warning.startsWith('⚠') || !documentRead.test(request)) return;
  const text = warning.replace(/^⚠\uFE0F?\s*/u, '');
  for (const key of [
    'documentPermission',
    'documentReconnect',
    'documentMissing',
    'feishuAppPermissions',
  ] as const) {
    if (text === t(key)) return text;
  }
  return t('documentRetry');
}
