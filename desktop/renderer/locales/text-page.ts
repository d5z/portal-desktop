import { translator } from '../../shared/i18n';

export const messages = {
  previousPage: { en: 'Previous page', zh: '上一页' },
  nextPage: { en: 'Next page', zh: '下一页' },
  pageNumber: { en: 'Page number (1–{count})', zh: '页码（1–{count}）' },
  readFailed: {
    en: 'Unable to read this page. Refresh the preview to reload the file.',
    zh: '无法读取此页，请刷新预览以重新加载文件。',
  },
} as const;

declare module '../../shared/i18n' {
  interface LocaleNamespaceMap {
    'renderer.textPage': typeof messages;
  }
}

export const t = translator(messages, 'renderer.textPage');
