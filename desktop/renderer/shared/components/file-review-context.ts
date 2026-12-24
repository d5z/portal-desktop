import { createContext } from 'react';
import type { FileReview, WaitingPermission } from '../../../shared/security';
import { t } from '../locales/common';

export function waitingTitle(item: WaitingPermission) {
  if (item.copy) return t('deliveryConflict');
  if (item.approved) return t('resumeFile');
  if (item.missing && item.missing > 1) return t('reviewFiles', { count: item.missing });
  if (item.replace) return t('reviewReplace');
  if (item.append) return t('reviewAppend');
  switch (item.tool) {
    case 'portal_file_read':
      return t('reviewRead');
    case 'portal_file_list':
      return t('reviewList');
    case 'portal_search':
      return t('reviewSearch');
    case 'portal_file_copy':
      return t('reviewCopy');
    default:
      return t('reviewFile');
  }
}

export const FileReviewContext = createContext<FileReview | undefined>(undefined);
