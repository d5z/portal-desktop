import { translator } from '../../shared/i18n';
export const messages = {
  manage: { zh: '云端数据管理', en: 'Manage cloud data' },
  permission: {
    zh: '请重新登录 Home 并授予所需权限。',
    en: 'Sign in to Home again and grant the required permissions.',
  },
  changed: {
    zh: '资源状态已变化，请刷新并重新确认。',
    en: 'Resources changed. Refresh and confirm again.',
  },
  receiptUnsaved: {
    zh: 'Home 已受理，回执暂未保存到本机。请刷新重试保存，无需重复提交。',
    en: 'Home accepted the request. Refresh to retry saving the receipt locally. No need to submit again.',
  },
  unknown: {
    zh: '结果尚未确认，请先刷新查看状态。',
    en: 'Result unknown. Refresh to check the current state first.',
  },
  wrongPassword: { zh: '密码验证失败，请重新输入。', en: 'Incorrect password. Enter it again.' },
  mismatch: {
    zh: '存储归属异常，请联系管理员核对。',
    en: 'Storage ownership mismatch. Contact your administrator.',
  },
  importing: {
    zh: '连接器正在导入，请稍后再删除。',
    en: 'Wait for the connector import to finish before deleting.',
  },
  tooMany: {
    zh: '一次最多删除 1,000 项，请按子目录分批删除。',
    en: 'Delete up to 1,000 items at once. Select smaller subfolders.',
  },
  busy: { zh: '操作仍在处理中，请稍后刷新。', en: 'An operation is in progress. Refresh later.' },
  remove: { zh: '永久删除', en: 'Delete permanently' },
  removeMessage: {
    zh: '删除后无法从回收站恢复。',
    en: 'This item cannot be recovered from the trash.',
  },
  recursive: {
    zh: '文件夹非空，确认永久删除其中所有文件和子文件夹？',
    en: 'This folder is not empty. Permanently delete all files and subfolders?',
  },
  removing: { zh: '正在删除…', en: 'Deleting…' },
  removed: { zh: '已删除 {count} 项', en: 'Items deleted: {count}' },
  usagePending: {
    zh: '已删除 {count} 项，用量稍后更新。',
    en: 'Items deleted: {count}. Storage usage will update later.',
  },
  reset: { zh: '清除浏览器数据', en: 'Clear browser data' },
  resetMessage: {
    zh: '清除云端 Chrome 的登录状态、网站数据和浏览记录？这会结束接管并重启浏览器，保留普通文件和连接器授权。',
    en: 'Clear cloud Chrome sign-in state, site data, and browsing history? This ends manual control and restarts Chrome. Regular files and connector authorizations are kept.',
  },
  resetPending: {
    zh: '已预约清理，开机或唤醒后生效。',
    en: 'Cleanup scheduled for the next start or wake.',
  },
  resetting: { zh: '正在清理浏览器数据', en: 'Clearing browser data' },
  unavailable: {
    zh: '浏览器暂不可用，请刷新查看状态。',
    en: 'Browser unavailable. Refresh to check its state.',
  },
  cleared: { zh: '已清除浏览器数据', en: 'Browser data cleared' },
  needHome: {
    zh: '请先在「电脑」中登录 Home 并关联当前 Being。',
    en: 'Sign in to Home under Computer and link this Being.',
  },
  noPreview: { zh: '当前没有可用的操作预览。', en: 'No action preview is available.' },
  resourceStatus: { zh: '资源状态', en: 'Resource status' },
  manageResources: { zh: '管理资源', en: 'Manage resources' },
  keepFiles: { zh: '是否保留普通文件？', en: 'Keep your files?' },
  retained: {
    zh: '注销后仍保留 Home 账号和 Being 关联。',
    en: 'Your Home account and Being link are kept.',
  },
  closeComputer: { zh: '注销云电脑', en: 'Close cloud computer' },
  closeFilesystem: { zh: '注销文件系统', en: 'Close file system' },
  reopenComputer: { zh: '重开云电脑', en: 'Reopen cloud computer' },
  reopenFilesystem: { zh: '重开文件系统', en: 'Reopen file system' },
  keep: { zh: '保留普通文件，清除浏览器资料。', en: 'Keep files and erase the browser profile.' },
  erase: {
    zh: '同时注销云电脑并清空文件。请先备份。清理期间无法开机或读写文件。',
    en: 'Close the computer and erase files. Back up first. Startup and file access are disabled during cleanup.',
  },
  empty: {
    zh: '创建空白存储。旧文件无法恢复，云电脑需单独重开。',
    en: 'Create empty storage. Old files cannot be restored. Reopen the computer separately.',
  },
  start: {
    zh: '恢复使用权限，之后可在「电脑」中开机。',
    en: 'Restore access, then start it under Computer when needed.',
  },
  password: { zh: '当前 Home 密码', en: 'Current Home password' },
  tooLong: { zh: '密码不能超过 512 字节。', en: 'Password must be at most 512 bytes.' },
  irreversible: { zh: '此操作不可撤销。', en: 'This action cannot be undone.' },
  willClose: { zh: '关闭', en: 'Close' },
  willErase: { zh: '清除', en: 'Erase' },
  willKeep: { zh: '保留', en: 'Keep' },
  none: { zh: '无', en: 'None' },
  computer: { zh: '云电脑', en: 'Cloud computer' },
  filesystem: { zh: '文件系统', en: 'File system' },
  privateHome: { zh: '私有目录', en: 'Private home' },
  work: { zh: '工作目录', en: 'Work directory' },
  workspace: { zh: '工作区', en: 'Workspace' },
  browser: { zh: '浏览器资料', en: 'Browser profile' },
  account: { zh: 'Home 账号', en: 'Home account' },
  being: { zh: 'Being 关联', en: 'Being link' },
  grants: { zh: '外部授权', en: 'External grants' },
  backups: { zh: '备份', en: 'Backups' },
  enabled: { zh: '已开通', en: 'Enabled' },
  closed: { zh: '已注销', en: 'Closed' },
  closing: { zh: '注销中', en: 'Closing' },
  opening: { zh: '重开中', en: 'Reopening' },
  blocked: { zh: '清理受阻', en: 'Blocked' },
  unprovisioned: { zh: '尚未创建', en: 'Not created yet' },
  pending: { zh: '处理中', en: 'In progress' },
  succeeded: { zh: '已完成', en: 'Completed' },
  failed: { zh: '操作失败', en: 'Failed' },
  check: { zh: '刷新状态', en: 'Refresh status' },
  confirm: { zh: '确认{action}', en: 'Confirm: {action}' },
} as const;
declare module '../../shared/i18n' {
  interface LocaleNamespaceMap {
    'renderer.privacy': typeof messages;
  }
}

export const t = translator(messages, 'renderer.privacy');
