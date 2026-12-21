import { translator } from '../../../shared/i18n';

export const messages = {
  account: { en: 'Account', zh: '用户中心' },
  signOut: { en: 'Sign out', zh: '退出登录' },
  backToChat: { en: 'Back to chat', zh: '返回对话' },
  confirmFailed: { en: 'Unable to confirm. Please retry.', zh: '暂时无法确认，请重试。' },
  accessUnavailable: { en: 'Unable to confirm access', zh: '暂时无法确认' },
  accessPaused: { en: 'Access paused', zh: '资格已暂停' },
  invitationRequired: { en: 'Invitation required', zh: '需要邀请资格' },
  checkProfile: {
    en: 'Check your profile or link a Being',
    zh: '请在用户中心核对档案或关联 Being',
  },
  preparingBeing: { en: 'Preparing your Being', zh: '正在准备你的 Being' },
  setupFailed: { en: 'Setup failed', zh: '开通未成功' },
  invalidInvitation: {
    en: 'Enter a valid six-character invitation code.',
    zh: '请输入包含字母和数字的六位有效邀请码。',
  },
  invitationCode: { en: 'Invitation code', zh: '邀请码' },
  invitationPlaceholder: { en: 'Invitation code', zh: '六位邀请码' },
  redeem: { en: 'Redeem', zh: '兑换邀请码' },
  queuePosition: { en: 'Queue position', zh: '排队位置' },
  syncReadingStatus: { en: 'Syncing reading status…', zh: '正在同步阅读状态…' },
  loadingLetter: { en: 'Loading your letter…', zh: '正在取信…' },
  loadLetterFailed: {
    en: 'Could not load your letter. Please retry.',
    zh: '暂时无法取信，请重试。',
  },
  retryLetter: { en: 'Retry', zh: '重新取信' },
  firstLetter: { en: 'Your first letter from Being', zh: '来自 Being 的第一封信' },
  unreadLetter: { en: 'Unread · Open letter', zh: '未读 · 拆开来信' },
  readAgain: { en: 'Read again', zh: '重读来信' },
  readLater: { en: 'Read later', zh: '稍后再读' },
  skipAnimation: { en: 'Skip animation', zh: '跳过动画' },
  openLetter: { en: 'Pull left or click to open', zh: '向左撕开封条或点按拆信' },
  welcome: { en: 'Welcome', zh: '初次见面' },
  letterTitle: { en: 'Your letter', zh: '初始来信' },
  fold: { en: 'Fold', zh: '收起' },
  closeLetter: { en: 'Close letter', zh: '收起信件' },
  closeAndMarkRead: { en: 'Close and mark as read', zh: '收起并标为已读' },
  keepPulling: { en: 'Keep pulling left', zh: '继续向左撕开' },
  pullLeft: { en: 'Pull the strip to the left', zh: '向左撕开封条' },
  envelopeColors: { en: 'Envelope colors', zh: '信封配色' },
  ivory: { en: 'Ivory · Vermilion', zh: '暖白 · 朱砂' },
  lake: { en: 'Misty blue · Apricot', zh: '雾蓝 · 杏橙' },
  sage: { en: 'Sage · Chestnut', zh: '鼠尾草 · 栗棕' },
  poppy: { en: 'Persimmon · Mulberry', zh: '柿红 · 深莓' },
} as const;

declare module '../../../shared/i18n' {
  interface LocaleNamespaceMap {
    'renderer.shared.homeAccess': typeof messages;
  }
}

export const t = translator(messages, 'renderer.shared.homeAccess');
