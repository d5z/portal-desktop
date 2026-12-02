import type { DesktopAPI } from '../../../shared/types';
import { localFileUnavailableReasons, type LocalFileCheckResult } from '../../../shared/local-file';

export type LocalFileAvailability = LocalFileCheckResult | null;

export function readLocalFileAvailability(value: unknown): LocalFileAvailability {
  return typeof value === 'boolean' || localFileUnavailableReasons.includes(value as typeof localFileUnavailableReasons[number]) ? value as LocalFileCheckResult : null;
}

export function localFileUnavailableMessage(value: LocalFileAvailability) {
  switch (value) {
    case 'missing': return '这台电脑上未找到文件，请确认保存位置。';
    case 'permission': return '没有权限读取文件，请检查文件访问权限。';
    case 'invalid-path': return '无法识别本地文件路径，请检查路径或工作目录。';
    case 'unsupported': return '文件存在，但暂不支持此格式的预览。';
    case 'too-large': return '文件存在，但超过预览大小限制。';
    case null: return '暂时无法检查本地文件，请重试。';
    default: return '文件暂时无法预览，请重试或检查文件。';
  }
}

/** null means the bridge is not ready, not that the file is missing. */
export async function checkLocalFiles(api: Pick<DesktopAPI, 'checkLocalFiles' | 'previewLocalFile' | 'releaseLocalFilePreview'>, paths: string[]): Promise<LocalFileAvailability[]> {
  if (api.checkLocalFiles) {
    try {
      const result = await api.checkLocalFiles(paths);
      return paths.map((_, i) => readLocalFileAvailability(result[i]));
    } catch { /* A refreshed renderer may still have an older main process. */ }
  }
  if (!api.previewLocalFile || !api.releaseLocalFilePreview) return paths.map(() => null);
  // Compatibility with clients that already support preview but not metadata
  // checks. Bound concurrency and release every temporary capability immediately.
  const result: LocalFileAvailability[] = [];
  for (let start = 0; start < paths.length; start += 4) {
    result.push(...await Promise.all(paths.slice(start, start + 4).map(async path => {
      try {
        const file = await api.previewLocalFile!(path);
        await api.releaseLocalFilePreview!(file.id);
        return true;
      } catch (error) {
        const message = error instanceof Error ? error.message : '';
        return /不存在|无法读取|不支持此文件格式|文件过大|无效的本地文件路径|不能预览文件夹|EACCES|ENOENT/.test(message) ? false : null;
      }
    })));
  }
  return result;
}
