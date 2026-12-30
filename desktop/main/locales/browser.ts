import { translator } from '../../shared/i18n';

export const messages = {
  title: { en: 'Browser', zh: '浏览器' },
  loadFailed: {
    en: 'Could not load this page. Refresh or open it in your default browser.',
    zh: '网页未能加载，请刷新重试或在系统浏览器打开。',
  },
  progressing: { en: 'Downloading…', zh: '正在下载…' },
  completed: { en: 'Download complete', zh: '下载完成' },
  cancelled: { en: 'Download cancelled', zh: '下载已取消' },
  interrupted: { en: 'Download failed', zh: '下载失败' },
  opening: { en: 'Opening page', zh: '正在打开网页' },
  invalidLayout: { en: 'Invalid browser layout.', zh: '无效的浏览器布局。' },
  unsupportedAction: { en: 'Unsupported browser action.', zh: '不支持的浏览器操作。' },
  openExternalFailed: {
    en: 'Could not open the default browser. Check your system settings.',
    zh: '无法打开系统浏览器，请检查系统设置。',
  },
  invalidUrl: { en: 'Enter a valid URL.', zh: '请输入有效的网址。' },
  enterUrl: { en: 'Enter a URL.', zh: '请输入网址。' },
  unsupportedProtocol: {
    en: 'The built-in browser only supports HTTP and HTTPS pages.',
    zh: '内置浏览器仅支持 HTTP 或 HTTPS 网页。',
  },
} as const;

declare module '../../shared/i18n' {
  interface LocaleNamespaceMap {
    'main.browser': typeof messages;
  }
}

export const t = translator(messages, 'main.browser');
