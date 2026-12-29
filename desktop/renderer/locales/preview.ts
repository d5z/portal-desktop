import { translator } from '../../shared/i18n';

export const messages = {
  workResultFile: { en: 'Work result file', zh: '事项成果文件' },
  originalMatches: {
    en: 'Project file · Matches the accepted snapshot',
    zh: '项目原件 · 与已验收快照一致',
  },
  originalChanged: {
    en: 'Project file · Differs from the accepted snapshot',
    zh: '项目原件 · 与已验收快照不同',
  },
  originalUnverified: {
    en: 'Unable to verify the project file',
    zh: '无法核对项目原件',
  },
  acceptedSnapshot: { en: 'Accepted snapshot', zh: '已验收快照' },
  snapshotMismatch: {
    en: 'The archived file differs from the acceptance record. Restore the snapshot and try again.',
    zh: '归档文件与验收记录不一致。请恢复快照后重试。',
  },
  snapshotUnverified: {
    en: 'Unable to verify the archived snapshot.',
    zh: '无法核对归档快照。',
  },
  viewAcceptedSnapshot: { en: 'View accepted snapshot', zh: '查看验收快照' },
  localPreviewUnavailable: {
    en: 'Local file preview is unavailable in this client.',
    zh: '当前客户端不支持本地文件预览。',
  },
  localReadFailed: {
    en: 'The file changed or could not be read. Refresh the preview.',
    zh: '文件已变化或无法继续读取，请刷新预览。',
  },
  fileMissingUnreadableOrUnsupported: {
    en: 'File missing, unreadable, or unsupported.',
    zh: '文件已不存在、无法读取或不支持预览。',
  },
  conversationClosed: { en: 'Conversation closed', zh: '对话已关闭' },
  showInFolder: { en: 'Show in folder', zh: '打开所在文件夹' },
  contentPreviewOriginalFormattingMayDiffer: {
    en: 'Content preview · Original formatting may differ',
    zh: '内容预览 · 不保留原版排版',
  },
  wordTrackedChanges: {
    en: 'This document has pending tracked changes. The preview shows the edited text. Open the original to review the changes.',
    zh: '文档含有待审修订。预览显示修改后的内容，请打开原件审阅。',
  },
  archiveEntries: { en: 'Archive contents', zh: '压缩包文件清单' },
  originalFilePreview: { en: 'Original file preview', zh: '原文件预览' },
  previewUnsaved: {
    en: 'Changes in this preview won’t be saved. To save your input, open the original in a browser.',
    zh: '预览不会保存输入。需要保存时，请用浏览器打开原文件。',
  },
  reopenContainingFolder: { en: 'Reopen containing folder', zh: '重新打开所在文件夹' },
  readingLocalFile: { en: 'Reading local file…', zh: '正在读取本地文件…' },
  retry: { en: 'Retry', zh: '重试读取' },
  htmlPreview: { en: 'HTML preview', zh: 'HTML 文件预览' },
  arrayLength: { en: 'Array ({length})', zh: '数组 ({length})' },
  objectLength: { en: 'Object ({length})', zh: '对象 ({length})' },
  itemLimitHint: {
    en: 'First 100 items shown. Open the original to see all.',
    zh: '仅显示前 100 项，请打开原件查看全部。',
  },
  incompleteJsonShowingRawText: {
    en: 'Incomplete JSON. Showing raw text.',
    zh: 'JSON 格式不完整，以下显示原文。',
  },
  lineLimitHint: {
    en: 'First 200 lines shown. Open the original to see all.',
    zh: '仅展示前 200 行，请打开原文件查看全部内容。',
  },
  filePreviewName: { en: 'File preview: {name}', zh: '文件预览：{name}' },
  resizeAttachmentPreview: { en: 'Resize attachment preview', zh: '调整附件预览宽度' },
  restoreChat: { en: 'Restore chat', zh: '恢复对话' },
  expandAll: { en: 'Expand all', zh: '展开全部' },
  closeFilePreview: { en: 'Close file preview', zh: '关闭文件预览' },
  fileView: { en: 'File view', zh: '文件显示方式' },
  pageUnavailableOpenTheOriginalFile: {
    en: 'Page unavailable. Open the original file.',
    zh: '此页无法显示，请打开原文件查看。',
  },
  pdfPagePage: { en: 'PDF page {page}', zh: 'PDF 第 {page} 页' },
  pdfUnavailable: {
    en: 'Unable to preview PDF. The file may be encrypted or damaged. Open the original.',
    zh: 'PDF 无法预览（文件可能加密或损坏），请打开原文件。',
  },
  continuousPdfPages: { en: 'Continuous PDF pages', zh: 'PDF 连续页面' },
  loadingPages: { en: 'Loading pages…', zh: '正在加载页面…' },
  slidePreview: { en: 'Slide preview', zh: '幻灯片预览' },
  previousSlide: { en: 'Previous slide', zh: '上一张' },
  nextSlide: { en: 'Next slide', zh: '下一张' },
  slideThumbnails: { en: 'Slide thumbnails', zh: '幻灯片缩略图' },
  loadingSlides: { en: 'Loading slides…', zh: '正在加载幻灯片…' },
  slideNumber: { en: 'Slide {number}', zh: '第 {number} 张幻灯片' },
  hiddenSlide: { en: 'Hidden slide', zh: '隐藏页' },
  viewHiddenSlide: { en: 'View hidden slide {number}', zh: '查看隐藏的第 {number} 张幻灯片' },
  skipHiddenSlides: {
    en: 'Next skips hidden slides and goes to slide {number}',
    zh: '将跳过隐藏页，前往第 {number} 张',
  },
  remainingSlidesHidden: { en: 'All remaining slides are hidden', zh: '后续幻灯片均已隐藏' },
  allSlidesHidden: { en: 'All slides are hidden', zh: '所有幻灯片均已隐藏' },
  slidePreviewFailed: {
    en: 'Unable to preview slides. Open the original file.',
    zh: '幻灯片无法预览，请打开原文件。',
  },
  workbookPreviewTimeout: {
    en: 'Workbook timed out. Open it in a desktop app.',
    zh: '工作簿读取超时，请使用系统应用打开',
  },
  workbookPreviewTooLarge: {
    en: 'Workbook too large. Open it in a desktop app.',
    zh: '工作簿过大，请使用系统应用打开',
  },
  tooManySheetsOpenTheWorkbook: {
    en: 'Too many sheets. Open the workbook in a desktop app.',
    zh: '工作表数量过多，请使用系统应用打开',
  },
  workbookInvalid: {
    en: 'Unable to read workbook. The file may be damaged or encrypted. Open it in a desktop app.',
    zh: '工作簿无法读取，文件可能损坏或加密，请使用系统应用打开',
  },
  noVisibleSheets: { en: 'No visible sheets', zh: '没有可显示的工作表' },
  workbookPreviewFailed: {
    en: 'Workbook preview unavailable. Open it in a desktop app.',
    zh: '工作簿无法预览，请使用系统应用打开',
  },
  unableToReadWorkbook: { en: 'Unable to read workbook.', zh: '无法读取工作簿' },
  readingWorkbook: { en: 'Reading workbook…', zh: '正在读取工作簿…' },
  rowNumber: { en: 'Row number', zh: '行号' },
  partialSheet: {
    en: 'Only some rows and columns are shown. Open the original to see all.',
    zh: '仅预览部分行列，完整内容请打开原文件。',
  },
  sheets: { en: 'Sheets', zh: '工作表' },
  attachmentTimedOutCloseThePreview: {
    en: 'Attachment timed out. Close the preview and try again.',
    zh: '附件操作超时，请关闭预览后重试',
  },
  unableToReadAttachmentResponseTry: {
    en: 'Unable to read attachment response. Try again.',
    zh: '无法读取附件响应，请重试',
  },
  browser: { en: 'Browser', zh: '浏览器' },
  builtInBrowser: { en: 'Built-in browser', zh: '内置浏览器' },
  resizeBrowser: { en: 'Resize browser', zh: '调整浏览器宽度' },
  openInDefaultBrowser: { en: 'Open in default browser', zh: '在系统浏览器打开' },
  closeBrowser: { en: 'Close browser', zh: '关闭浏览器' },
  back: { en: 'Back', zh: '后退' },
  forward: { en: 'Forward', zh: '前进' },
  stopLoading: { en: 'Stop loading', zh: '停止加载' },
  reloadPage: { en: 'Reload page', zh: '刷新网页' },
  webAddress: { en: 'Web address', zh: '网页地址' },
  enterUrl: { en: 'Enter URL', zh: '输入网址' },
  go: { en: 'Go', zh: '前往' },
  loadingPage: { en: 'Loading page…', zh: '正在加载网页…' },
  browserHint: {
    en: 'Enter a URL to open a page.',
    zh: '输入网址即可打开网页。',
  },
} as const;

declare module '../../shared/i18n' {
  interface LocaleNamespaceMap {
    'renderer.preview': typeof messages;
  }
}

export const t = translator(messages, 'renderer.preview');
