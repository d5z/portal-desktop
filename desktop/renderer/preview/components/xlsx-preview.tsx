import { t } from '../../locales/preview';
import { useEffect, useState, useId } from 'react';
import { SegmentedTabs } from '../../shared/components/segmented-tabs';
import type { SheetPreview } from '../lib/xlsx-data';
// Keep the workbook parser in a worker; importing types must not load it in the shell.
function columnName(index: number) {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}
export function XlsxPreview({ blob, cover }: { blob: Blob; cover?: (count: number) => void }) {
  const panelId = useId();
  const [sheets, setSheets] = useState<SheetPreview[]>([]),
    [active, setActive] = useState(0),
    [error, setError] = useState(''),
    [selected, setSelected] = useState<{ row: number; column: number } | null>(null);
  useEffect(() => {
    setSheets([]);
    setActive(0);
    setSelected(null);
    setError('');
    const worker = new Worker(new URL('./xlsx-worker.ts', import.meta.url), { type: 'module' });
    let disposed = false;
    const fail = (message: string) => {
      if (!disposed) {
        setError(message);
        cover?.(0);
      }
      worker.terminate();
    };
    const timer = setTimeout(() => fail(t('workbookPreviewTimeout')), 30000);
    worker.onmessage = (e) => {
      if (disposed) return;
      clearTimeout(timer);
      if (e.data.error)
        fail(
          e.data.error === 'size'
            ? t('workbookPreviewTooLarge')
            : e.data.error === 'sheets'
              ? t('tooManySheetsOpenTheWorkbook')
              : t('workbookInvalid'),
        );
      else {
        setSheets(e.data.sheets);
        cover?.(e.data.count);
        if (!e.data.sheets.length) setError(t('noVisibleSheets'));
        worker.terminate();
      }
    };
    worker.onerror = () => {
      clearTimeout(timer);
      fail(t('workbookPreviewFailed'));
    };
    void blob
      .arrayBuffer()
      .then((data) => {
        if (!disposed) worker.postMessage(cover ? { data } : data, [data]);
      })
      .catch(() => fail(t('unableToReadWorkbook')));
    return () => {
      disposed = true;
      clearTimeout(timer);
      worker.terminate();
    };
  }, [blob, cover]);
  const sheet = sheets[active],
    cell = selected && sheet?.rows[selected.row]?.[selected.column];
  if (cover)
    return sheet ? (
      <table>
        <tbody>
          {sheet.rows.map((row, r) => (
            <tr key={r}>
              {row.map((cell, c) => (
                <td key={c}>{cell.text}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    ) : null;
  return (
    <div className="xlsx-preview">
      {error ? (
        <p role="alert">{error}</p>
      ) : !sheet ? (
        <p role="status">{t('readingWorkbook')}</p>
      ) : (
        <>
          {selected && cell && (
            <div className="xlsx-cell-value">
              <strong>
                {columnName(selected.column)}
                {selected.row + 1}
              </strong>
              <span>
                {cell.formula ? `=${cell.formula} · ` : ''}
                {cell.text}
              </span>
            </div>
          )}
          <div
            className="xlsx-grid"
            key={active}
            role="tabpanel"
            id={`${panelId}-panel`}
            aria-labelledby={`${panelId}-tab-${active}`}
            tabIndex={0}
          >
            <table aria-label={sheet.name}>
              <colgroup>
                <col style={{ width: 42 }} />
                {sheet.widths.map((width, i) => (
                  <col key={i} style={{ width }} />
                ))}
              </colgroup>
              <thead>
                <tr>
                  <th aria-label={t('rowNumber')} />
                  {sheet.widths.map((_, i) => (
                    <th scope="col" key={i}>
                      {columnName(i)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sheet.rows.map((row, r) => (
                  <tr key={r}>
                    <th scope="row">{r + 1}</th>
                    {row.map((value, c) => (
                      <td key={c}>
                        <button
                          title={value.text}
                          aria-label={`${columnName(c)}${r + 1}: ${value.text}`}
                          onClick={() => setSelected({ row: r, column: c })}
                        >
                          {value.text}
                        </button>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {sheet.truncated && <p className="xlsx-limit">{t('partialSheet')}</p>}
          <SegmentedTabs
            className="xlsx-tabs"
            label={t('sheets')}
            value={active}
            options={sheets.map((sheet, value) => ({
              value,
              label: sheet.name,
              id: `${panelId}-tab-${value}`,
              controls: `${panelId}-panel`,
            }))}
            onChange={(value) => {
              setActive(value);
              setSelected(null);
            }}
          />
        </>
      )}
    </div>
  );
}
