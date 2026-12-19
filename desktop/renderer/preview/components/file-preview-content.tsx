import { t } from '../../locales/preview';
import { useEffect, useState } from 'react';
import { Markdown } from '../../shared/components/markdown';
import { csvRows } from '../lib/file-preview-data';

function JsonValue({
  value,
  label,
  depth = 0,
}: {
  value: unknown;
  label?: string;
  depth?: number;
}) {
  if (depth >= 12)
    return (
      <pre>
        {label}: {JSON.stringify(value)}
      </pre>
    );
  if (value !== null && typeof value === 'object')
    return (
      <details open>
        <summary>
          {label && `${label}: `}
          {Array.isArray(value)
            ? t('arrayLength', { length: value.length })
            : t('objectLength', { length: Object.keys(value).length })}
        </summary>
        <div className="file-json-children">
          {Object.entries(value)
            .slice(0, 100)
            .map(([key, v]) => (
              <JsonValue key={key} label={key} value={v} depth={depth + 1} />
            ))}
          {Object.keys(value).length > 100 && <p>{t('itemLimitHint')}</p>}
        </div>
      </details>
    );
  return (
    <div>
      {label && <strong>{label}: </strong>}
      <span>{JSON.stringify(value)}</span>
    </div>
  );
}
export function TextFile({
  fileLinks,
  extension,
  text,
  source,
}: {
  fileLinks?: ReadonlyMap<string, string>;
  extension: string;
  text: string;
  source: boolean;
}) {
  if (source) return <pre>{text}</pre>;
  if (extension === 'md' || extension === 'markdown')
    return <Markdown fileLinks={fileLinks} content={text} intelligentUI={false} />;
  if (extension === 'json') {
    try {
      return (
        <div className="file-json">
          <JsonValue value={JSON.parse(text)} />
        </div>
      );
    } catch {
      return (
        <>
          <p>{t('incompleteJsonShowingRawText')}</p>
          <pre>{text}</pre>
        </>
      );
    }
  }
  if (extension === 'csv') {
    const rows = csvRows(text);
    return (
      <>
        <table>
          <tbody>
            {rows.slice(0, 200).map((row, i) => (
              <tr key={i}>
                {row.map((value, j) =>
                  i === 0 ? <th key={j}>{value}</th> : <td key={j}>{value}</td>,
                )}
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length > 200 && <p>{t('lineLimitHint')}</p>}
      </>
    );
  }
  return <pre>{text}</pre>;
}
export function FileImage({ blob, name }: { blob: Blob; name: string }) {
  const [url, setURL] = useState('');
  useEffect(() => {
    const next = URL.createObjectURL(blob);
    setURL(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  return (
    <div className="client-file-body file-preview-image">{url && <img src={url} alt={name} />}</div>
  );
}
