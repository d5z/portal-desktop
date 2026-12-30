import { t } from '../locales/common';
import type { DesktopAPI } from '../../../shared/types';
import {
  localFileUnavailableReasons,
  type LocalFileCheckResult,
} from '../../../shared/files/local';

export type LocalFileAvailability = LocalFileCheckResult | null;

export function readLocalFileAvailability(value: unknown): LocalFileAvailability {
  if (value && typeof value === 'object') {
    const { reason, sizeBytes, limitBytes } = value as Record<string, unknown>;
    if (
      reason === 'too-large' &&
      typeof sizeBytes === 'number' &&
      typeof limitBytes === 'number' &&
      Number.isSafeInteger(sizeBytes) &&
      Number.isSafeInteger(limitBytes) &&
      sizeBytes > limitBytes &&
      limitBytes > 0
    )
      return { reason, sizeBytes, limitBytes };
    return null;
  }
  return typeof value === 'boolean' ||
    localFileUnavailableReasons.includes(value as (typeof localFileUnavailableReasons)[number])
    ? (value as LocalFileCheckResult)
    : null;
}

export function localFileUnavailableMessage(value: LocalFileAvailability) {
  if (value && typeof value === 'object')
    return t('filePreviewSizeDetails', {
      size: value.sizeBytes.toLocaleString(),
      limit: value.limitBytes / (1024 * 1024),
      limitBytes: value.limitBytes.toLocaleString(),
    });
  switch (value) {
    case 'missing':
      return t('fileMissingOnThisComputerCheck');
    case 'permission':
      return t('fileReadDenied');
    case 'invalid-path':
      return t('invalidFilePathHint');
    case 'unsupported':
      return t('unsupportedPreviewHint');
    case 'too-large':
      return t('fileExceedsPreviewSizeLimit');
    case null:
      return t('unableToCheckLocalFileTry');
    default:
      return t('previewUnavailableTryAgainOrCheck');
  }
}

/** null means the bridge is not ready, not that the file is missing. */
export async function checkLocalFiles(
  api: Pick<DesktopAPI, 'checkLocalFiles' | 'previewLocalFile' | 'releaseLocalFilePreview'>,
  paths: string[],
): Promise<LocalFileAvailability[]> {
  if (api.checkLocalFiles) {
    try {
      const result = await api.checkLocalFiles(paths);
      return paths.map((_, i) => readLocalFileAvailability(result[i]));
    } catch {
      /* A refreshed renderer may still have an older main process. */
    }
  }
  if (!api.previewLocalFile || !api.releaseLocalFilePreview) return paths.map(() => null);
  // Compatibility with clients that already support preview but not metadata
  // checks. Bound concurrency and release every temporary capability immediately.
  const result: LocalFileAvailability[] = [];
  for (let start = 0; start < paths.length; start += 4) {
    result.push(
      ...(await Promise.all(
        paths.slice(start, start + 4).map(async (path) => {
          try {
            const file = await api.previewLocalFile!(path);
            if (file === 'unsupported') return file;
            await api.releaseLocalFilePreview!(file.id);
            return true;
          } catch (error) {
            const message = error instanceof Error ? error.message : '';
            // Legacy IPC serializes the message without preserving the error code.
            return /不存在|无法读取|不支持此文件格式|文件过大|无效的本地文件路径|不能预览文件夹|EACCES|ENOENT|file missing or unreadable|can't preview this file format|file too large|exceeds the preview size limit|invalid local path|folders cannot be previewed/i.test(
              message,
            )
              ? false
              : null;
          }
        }),
      )),
    );
  }
  return result;
}
