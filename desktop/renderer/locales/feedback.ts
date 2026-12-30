import { translator } from '../../shared/i18n';
export const messages = {
  signIn: {
    zh: '登录 Home 后即可提交反馈。',
    en: 'Sign in to Home to send feedback.',
  },
  login: { zh: '登录 Home', en: 'Sign in to Home' },
  email: { zh: '联系邮箱（必填）', en: 'Contact email (required)' },
  emailHint: { zh: '用于接收回复', en: 'For replies' },
  commandHint: {
    zh: '让 Being 根据对话起草问题反馈',
    en: 'Draft feedback from this conversation',
  },
  draftRequest: {
    zh: '请将最近讨论的客户端问题直接整理成反馈正文，无需追问。',
    en: 'Draft feedback about the most recent client issue we discussed, without follow-up questions.',
  },
  editFeedback: { zh: '编辑反馈', en: 'Edit feedback' },
  drafting: { zh: 'Being 正在整理反馈…', en: 'Being is preparing your draft…' },
  drafted: {
    zh: 'Being 已拟好草稿，请核对后提交。',
    en: 'Review Being’s draft before submitting.',
  },
  manual: {
    zh: '暂未收到草稿，可直接填写。',
    en: 'No draft yet. You can enter your own feedback.',
  },
  useDraft: { zh: '使用 Being 草稿', en: 'Use Being’s draft' },
  description: { zh: '问题描述', en: 'Description' },
  describe: {
    zh: '当时在做什么？发生了什么？你期望看到什么？',
    en: 'What were you doing? What happened, and what did you expect?',
  },
  conversation: { zh: '关于这条消息的反馈', en: 'Feedback on this message' },
  quote: {
    zh: '相关消息\n{message}\n\n',
    en: 'Related message\n{message}\n\n',
  },
  category: { zh: '分类（选填）', en: 'Category (optional)' },
  categoryHint: { zh: '请选择', en: 'Select' },
  bug: { zh: '功能异常', en: 'Bug' },
  feature: { zh: '功能建议', en: 'Feature request' },
  other: { zh: '其他', en: 'Other' },
  retryUpload: { zh: '上传授权已过期，请重试。', en: 'Upload authorization expired. Try again.' },
  cancelUpload: { zh: '取消上传', en: 'Cancel upload' },
  cancelled: { zh: '上传已取消，填写内容已保留。', en: 'Upload cancelled. Your draft is here.' },
  images: { zh: '添加图片', en: 'Add images' },
  additionalImages: { zh: '补充图片', en: 'Additional images' },
  imageLimit: {
    zh: '最多添加 5 张图片，超出的图片未添加。',
    en: 'You can add up to 5 images. Extra images were skipped.',
  },
  screenshot: { zh: '窗口截图', en: 'Window screenshot' },
  capture: { zh: '截取当前窗口', en: 'Capture window' },
  retake: { zh: '重拍', en: 'Retake' },
  removeShot: { zh: '移除截图', en: 'Remove screenshot' },
  preview: { zh: '放大查看 {name}', en: 'Enlarge {name}' },
  captureFailed: {
    zh: '暂时无法截取窗口。可以重试，或手动添加图片。',
    en: 'Could not capture this window. Try again or add an image.',
  },
  remove: { zh: '移除 {name}', en: 'Remove {name}' },
  log: { zh: '附上脱敏日志', en: 'Include redacted log' },
  logHint: {
    zh: '上传与「收集日志」相同的脱敏 ZIP，包含客户端、Portal 和安装日志。可能含本地路径等信息。',
    en: 'Attaches the redacted ZIP from Collect logs, including client, Portal and installer logs. Local paths may still appear.',
  },
  collecting: { zh: '正在收集日志…', en: 'Collecting logs…' },
  logFailed: {
    zh: '未能收集日志，请重试或取消勾选后提交。',
    en: 'Could not collect logs. Retry or turn off the log attachment to submit.',
  },
  privacy: {
    zh: '反馈会附带版本和系统信息。提交前请检查截图中是否有隐私内容。',
    en: 'Version and system info are included. Check your screenshot for private details before sending.',
  },
  invalid: {
    zh: '请填写有效的联系邮箱和问题描述。',
    en: 'Enter a valid email address and a description.',
  },
  invalidFile: {
    zh: '请选择非空的 PNG、JPEG、GIF 或 WebP 图片。',
    en: 'Choose nonempty PNG, JPEG, GIF or WebP images.',
  },
  limit: {
    zh: '单个附件不超过 1 GiB，含截图和日志合计不超过 2 GiB。',
    en: 'Up to 1 GiB per file and 2 GiB total, including the screenshot and log.',
  },
  sending: { zh: '正在提交…', en: 'Sending…' },
  uploading: { zh: '正在上传 {index}/{count}', en: 'Uploading {index}/{count}' },
  submit: { zh: '提交反馈', en: 'Send feedback' },
  conflict: {
    zh: '原稿已提交，当前修改尚未确认保存。请核对内容，或将修改稿作为新反馈另交。',
    en: 'The original was sent. Your changes are unconfirmed. Review them or send a new report.',
  },
  separate: { zh: '作为新反馈另交', en: 'Send as a new report' },
  success: { zh: '反馈已提交', en: 'Feedback sent' },
  syncing: { zh: '正在同步消息…', en: 'Syncing message…' },
  permission: {
    zh: '请确认 Home 登录状态和账号权限。',
    en: 'Check your Home sign-in and account permissions.',
  },
  busy: { zh: '请求过于频繁，请稍后再试。', en: 'Too many requests. Try again later.' },
  unavailable: {
    zh: '反馈服务暂不可用，请稍后重试。',
    en: 'Feedback is unavailable. Try again later.',
  },
  changed: { zh: '附件已失效，请重试上传。', en: 'The attachment expired. Retry to upload again.' },
  failed: {
    zh: '提交未确认，填写内容已保留。请检查网络后重试。',
    en: 'Delivery unconfirmed. Your draft is here. Check your connection and retry.',
  },
  badRequest: {
    zh: '请检查邮箱、描述和附件后重试。',
    en: 'Check your email, description and attachments, then retry.',
  },
} as const;
declare module '../../shared/i18n' {
  interface LocaleNamespaceMap {
    'renderer.feedback': typeof messages;
  }
}
export const t = translator(messages, 'renderer.feedback');
