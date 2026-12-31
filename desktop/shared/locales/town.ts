import { translator } from '../i18n';

export const messages = {
  invalidTraceId: { en: 'Invalid Town trace ID.', zh: '无效的 Town Trace ID。' },
  invalidRequest: { en: 'Invalid Town request.', zh: '无效的 Town 请求。' },
  invalidPage: { en: 'Invalid page offset.', zh: '无效的分页。' },
  invalidAnnouncementCategory: { en: 'Invalid announcement category.', zh: '无效的公告分类。' },
  invalidAnnouncementFilter: {
    en: 'Invalid announcement history filter.',
    zh: '无效的公告历史筛选。',
  },
  invalidAnnouncementId: { en: 'Invalid announcement ID.', zh: '无效的公告编号。' },
  invalidSeedFilter: { en: 'Invalid seed filter.', zh: '无效的种子筛选条件。' },
  invalidSeedStatus: { en: 'Invalid seed status.', zh: '无效的种子状态。' },
  invalidSeedId: { en: 'Invalid seed ID.', zh: '无效的种子编号。' },
  bonfireLimit: {
    en: 'Load between 1 and 200 Bonfire posts at a time.',
    zh: '篝火加载条数应为 1–200。',
  },
  invalidFiresideId: { en: 'Invalid Fireside ID.', zh: '无效的围炉编号。' },
  invalidScrollType: { en: 'Invalid scroll type.', zh: '无效的卷轴类型。' },
  pairToViewScrolls: {
    en: 'Pair a Being to view My Scrolls.',
    zh: '请先配对 Being，以查看我的卷轴。',
  },
  invalidGroveStatus: { en: 'Invalid Grove growth stage.', zh: '无效的 Grove 成长阶段。' },
  invalidContentId: { en: 'Invalid content ID.', zh: '无效的内容编号。' },
  unsupportedRequest: { en: 'Unsupported Town request.', zh: '不支持的 Town 请求。' },
  enterPairCode: {
    en: 'Enter your Being’s name and pairing code.',
    zh: '请输入 Being 名和配对码。',
  },
  invalidPairCode: {
    en: 'Enter a valid Town ID or Being name and a six-character pairing code using letters and numbers.',
    zh: '请输入有效的 Town ID 或 Being 名；配对码须为 6 位字母或数字。',
  },
  pairRateLimit: {
    en: 'Too many pairing attempts. Try again later.',
    zh: '配对尝试过于频繁，请稍后重试。',
  },
  pairHttpError: {
    en: 'Pairing failed (HTTP {status}). Check the Town ID or Being name and the pairing code.',
    zh: '配对失败（HTTP {status}），请核对 Town ID 或 Being 名与配对码。',
  },
  invalidPairResponse: {
    en: 'The pairing response was invalid. Try again later.',
    zh: '配对响应格式不正确，请稍后重试。',
  },
  pairFailed: {
    en: 'Pairing failed. Check the Being name and pairing code.',
    zh: '配对未成功，请核对 Being 名与配对码。',
  },
  invalidPairedTownId: {
    en: 'Pairing returned an invalid Town ID.',
    zh: '配对返回的 Town ID 无效。',
  },
  pairIdentityMismatch: {
    en: 'Pairing returned a different Being.',
    zh: '配对返回的 Being 身份不匹配。',
  },
  pairInterrupted: {
    en: 'Pairing did not finish. Check your connection and request a new code if the old one expired.',
    zh: '配对请求未完成，请检查网络；若配对码已失效，请获取新码。',
  },
  pairRequestFailed: { en: 'The pairing request failed.', zh: '配对请求失败。' },
  emptyMessage: { en: 'Enter a message to send.', zh: '请输入要发送的内容。' },
  messageTooLong: { en: 'Use up to {limit} characters.', zh: '内容不能超过 {limit} 字。' },
  invalidReply: {
    en: 'Select the message to reply to again.',
    zh: '回复目标无效，请重新选择消息。',
  },
  enterRecipient: {
    en: 'Enter the recipient’s Town ID or exact display name.',
    zh: '请输入收件 Being 的 Town ID 或准确显示名。',
  },
  selfRecipient: {
    en: 'Choose a different recipient. A Being cannot send itself a direct message.',
    zh: '不能给当前 Being 自己发送私信，请选择其他收件人。',
  },
  invalidFireside: { en: 'Choose a valid Fireside.', zh: '请选择有效的围炉。' },
  unsupportedSend: { en: 'Unsupported send request.', zh: '不支持的发送请求。' },
  sendUnconfirmed: {
    en: 'No delivery confirmation received. Your message may have arrived. Refresh and check before resending.',
    zh: '未收到发送确认。消息可能已送达，请刷新内容核对后再决定是否重发。',
  },
  readTimeout: {
    en: 'Town did not respond within 20 seconds. Try again later.',
    zh: '读取 Town 超时（20 秒），请稍后重试。',
  },
  responseTooLarge: {
    en: 'The client stopped reading an oversized Town response. Request fewer items or ask the server administrator to limit the response size.',
    zh: 'Town 返回的消息过大，客户端已停止读取。请减少返回条数或联系服务端限制响应大小。',
  },
  invalidResponse: {
    en: 'Town returned invalid data. Try again later.',
    zh: 'Town 返回的数据格式不正确，请稍后重试。',
  },
  readFailed: {
    en: 'Could not load Town. Check your connection and try again.',
    zh: '未能读取 Town。请检查网络后重试。',
  },
  candidates: { en: 'Matches: {matches}', zh: '候选：{matches}' },
  redacted: { en: '[credentials redacted]', zh: '[凭据已隐藏]' },
  invalidCredentials: {
    en: 'Your Town credentials are no longer valid or have been revoked. Pair again.',
    zh: 'Town 凭据已失效或被撤销，请重新配对。',
  },
  missingCredentials: {
    en: 'Town did not receive your credentials. Try again.',
    zh: 'Town 未收到凭据，请重试。',
  },
  authenticationFailed: {
    en: 'Town authentication failed. Try again.',
    zh: 'Town 身份验证失败，请重试。',
  },
  permissionDenied: {
    en: 'This Being cannot access this content or perform this action.',
    zh: '当前 Being 无权访问此内容或执行此操作。',
  },
  notFound: {
    en: 'Content or recipient not found. Check the details and try again.',
    zh: '内容或收件 Being 不存在，请核对后重试。',
  },
  httpError: { en: 'Town request failed (HTTP {status}).', zh: 'Town 请求失败（HTTP {status}）。' },
  unpaired: { en: 'Town is not paired', zh: '尚未配对 Town' },
  restoringConnection: { en: 'Restoring your Town connection…', zh: '正在恢复 Town 连接…' },
  waitingForBeing: {
    en: 'Check your Being connection. Town will reconnect once the Being is available.',
    zh: '请检查 Being 连接。连接成功后，Town 会自动恢复。',
  },
  confirmingIdentity: { en: 'Verifying your Town identity', zh: '正在确认 Town 身份' },
  networkError: { en: 'Network connection failed', zh: '网络连接失败' },
  sseHttpError: { en: 'SSE request returned HTTP {status}', zh: 'SSE 请求返回 HTTP {status}' },
  sseMissing: { en: 'The server did not return an SSE stream', zh: '服务器未返回 SSE 流' },
  sseIdentityMismatch: {
    en: 'The SSE hello identity differs from the paired Being',
    zh: 'SSE hello 身份与配对 Being 不一致',
  },
  sseInvalidClient: {
    en: 'The SSE hello event did not confirm the client identity',
    zh: 'SSE hello 未确认 client 身份',
  },
  connected: { en: 'Connected to Town · {being}', zh: 'Town 已连接 · {being}' },
  sseMissingHello: {
    en: 'The first SSE event did not confirm identity with hello',
    zh: 'SSE 未先返回 hello 身份事件',
  },
  reconnecting: {
    en: 'Town SSE: {failure}. Reconnecting. You can still read loaded content. Trace ID: {traceId}',
    zh: 'Town SSE {failure}，正在重连；已加载内容仍可阅读。 Trace ID：{traceId}',
  },
  pairChatHttpError: {
    en: 'Could not request a pairing code from Being (HTTP {status}).',
    zh: '向 Being 请求配对码失败（HTTP {status}）。',
  },
  pairSceneUnavailable: {
    en: 'The current chat is unavailable. Open a chat or pair manually.',
    zh: '当前对话不可用，请打开对话后重试或手动配对。',
  },
  pairCodeUnavailable: {
    en: 'Being did not return a chat stream. Pair manually.',
    zh: 'Being 未返回对话流，请使用手动配对。',
  },
  pairReplyInvalid: {
    en: 'The Being returned an invalid response. Pair manually.',
    zh: 'Being 回复格式无效，请使用手动配对。',
  },
  pairReplyFailed: {
    en: 'The Being could not complete the request. Pair manually.',
    zh: 'Being 未能完成配对请求，请使用手动配对。',
  },
  pairCodeAmbiguous: {
    en: 'The Being did not return a clear pairing code. Pair manually.',
    zh: 'Being 未返回明确的配对码，请使用手动配对。',
  },
  pairReplyTooLong: {
    en: 'The Being’s response was too long. Pair manually.',
    zh: 'Being 回复过长，请使用手动配对。',
  },
  pairCodeMissing: {
    en: 'Expected exactly one six-character pairing code. Pair manually.',
    zh: '未收到唯一的 6 位配对码，请使用手动配对。',
  },
  pairReplyUnreadable: {
    en: 'Could not read the Being’s response. Pair manually.',
    zh: '无法读取 Being 配对回复，请使用手动配对。',
  },
  pairPrompt: {
    en: 'Help me pair with Town. Send POST https://beings.town/api/client/pair now without any authorization headers. Return the code field from the JSON response exactly as received (six uppercase letters or digits). Reply with only the six-character code, without any explanation or other text.',
    zh: '请帮我完成 Town 配对：请现在执行 POST https://beings.town/api/client/pair（不需要任何鉴权 header），把返回 JSON 里的 code 字段（6 位大写字母和数字）原样回复给我。只回复这 6 位 code 本身，不要解释、不要多余文字。',
  },
  legacyPairingUnreadable: {
    en: 'The previous Town pairing could not be restored. Pair again to continue. The original file will be kept.',
    zh: '无法恢复旧的 Town 配对。请重新配对，原凭据文件会保留。',
  },
  decryptFailed: {
    en: 'Could not read the saved Town credentials. Check your system key store and retry.',
    zh: '无法读取已保存的 Town 凭据，请检查系统密钥库后重试。',
  },
  enterCredentials: { en: 'Enter valid Town credentials.', zh: '请输入有效的 Town 专用凭据。' },
  keyStoreUnavailable: { en: 'The system key store is unavailable.', zh: '系统密钥库不可用。' },
  invalidIdentity: { en: 'Invalid Town ID or Being name.', zh: '无效的 Town ID 或 Being 名。' },
  identityChanged: {
    en: 'Your Town identity has changed. Refresh to continue.',
    zh: 'Town 身份已变更，请刷新。',
  },
  sendIdentityChanged: {
    en: 'Your Town identity is unconfirmed or has changed. Reopen the message window.',
    zh: 'Town 身份尚未确认或已变更，请重新打开发送窗口。',
  },
  invalidPairRequest: { en: 'Invalid pairing request.', zh: '无效的配对请求。' },
  pairInProgress: {
    en: 'Pairing in progress. Wait or cancel the current request.',
    zh: '正在配对，请等待或取消当前请求。',
  },
  connectFirst: {
    en: 'Connect to a Being chat first or pair manually.',
    zh: '请先连接 Being 对话，或使用手动配对。',
  },
  beingChanged: {
    en: 'The current Being has changed. Reopen the Town connection.',
    zh: '当前 Being 已改变，请重新打开 Town 连接。',
  },
  credentialStoreUnavailable: {
    en: 'The system key store is unavailable. Pairing credentials cannot be saved securely.',
    zh: '系统密钥库不可用，无法安全保存配对凭据。',
  },
  restartPairing: {
    en: 'Your connection identity has changed. Start pairing again.',
    zh: '连接身份已改变，请重新开始配对。',
  },
  pairTimeout: {
    en: 'Automatic pairing did not finish within 90 seconds. Pair manually.',
    zh: '90 秒内未完成自动配对，请使用手动配对。',
  },
  pairCanceled: { en: 'Automatic pairing canceled.', zh: '自动配对已取消。' },
  unsupportedLink: { en: 'Unsupported Town link.', zh: '不支持的 Town 链接。' },
} as const;

declare module '../i18n' {
  interface LocaleNamespaceMap {
    'shared.town': typeof messages;
  }
}

export const t = translator(messages, 'shared.town');
