import { Icon, type IconName } from '../icons/icon';
import styles from './file-type-icon.module.scss';

export function FileTypeIcon({
  path,
  className = '',
  glyph,
  compact = false,
}: {
  path: string;
  className?: string;
  glyph?: IconName;
  compact?: boolean;
}) {
  const extension = path.split('/').pop()!.split('.').slice(1).pop()?.toLowerCase() || '';
  const kind =
    compact && ['html', 'htm'].includes(extension)
      ? 'web'
      : ['ppt', 'pptx', 'odp'].includes(extension)
        ? 'slides'
        : ['xls', 'xlsx', 'csv', 'tsv', 'ods'].includes(extension)
          ? 'sheet'
          : extension === 'pdf'
            ? 'pdf'
            : ['doc', 'docx', 'odt', 'txt', 'md', 'markdown', 'rtf'].includes(extension)
              ? 'document'
              : ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg'].includes(extension)
                ? 'image'
                : compact && ['mp4', 'mov', 'webm', 'mp3', 'wav', 'm4a'].includes(extension)
                  ? 'media'
                  : [
                        'html',
                        'htm',
                        'json',
                        'js',
                        'ts',
                        'tsx',
                        'jsx',
                        'css',
                        'py',
                        'rs',
                        'sh',
                        'sql',
                        'xml',
                        'yaml',
                        'yml',
                        'toml',
                      ].includes(extension)
                    ? 'code'
                    : 'generic';
  const icon: IconName =
    kind === 'slides'
      ? 'file-slides'
      : kind === 'sheet'
        ? 'file-sheet'
        : kind === 'image'
          ? 'image-rounded'
          : kind === 'web'
            ? 'file-web'
            : kind === 'media'
              ? 'chat-audio'
              : kind === 'code'
                ? 'terminal'
                : 'file';
  const size = compact ? 17 : glyph ? 24 : 28;
  return (
    <span
      className={`${styles.fileIcon} ${styles[kind]} ${compact ? styles.compact : ''} ${className}`}
      data-format={extension}
      aria-hidden="true"
    >
      <Icon
        name={glyph ?? icon}
        width={size}
        height={size}
        fill="none"
        stroke="currentColor"
        strokeWidth={glyph || compact ? 1.8 : 1.5}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </span>
  );
}
