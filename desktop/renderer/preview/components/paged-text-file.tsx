import { useEffect, useState } from 'react';
import type { TextPreviewEncoding } from '../../../shared/files/text-preview';
import { t as previewText } from '../../locales/preview';
import { t } from '../../locales/text-page';
import { IconButton } from '../../shared/components/icon-button';
import { Icon } from '../../shared/icons/icon';
import { readTextPage, textPageBytes } from '../lib/text-page';
import { TextFile } from './file-preview-content';
import styles from './paged-text-file.module.scss';

type TextPreview = {
  id: string;
  size: number;
  blob?: Blob;
  encoding?: TextPreviewEncoding;
  extension: string;
  source: boolean;
  fileLinks?: ReadonlyMap<string, string>;
};

function TextPage({
  id,
  size,
  blob,
  encoding,
  page,
  extension,
  source,
  fileLinks,
}: TextPreview & { page: number }) {
  const [text, setText] = useState<string | null>();
  useEffect(() => {
    let active = true;
    void readTextPage(
      size,
      page,
      async (offset, length) =>
        blob
          ? new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer())
          : window.beings.readLocalFileChunk!(id, offset, length),
      encoding,
    ).then(
      (value) => active && setText(value),
      () => active && setText(null),
    );
    return () => {
      active = false;
    };
  }, [id, size, blob, page, encoding]);
  if (text === undefined) return <div role="status">{previewText('readingLocalFile')}</div>;
  if (text === null) return <div role="alert">{t('readFailed')}</div>;
  // A page of JSON or CSV can start in the middle of a string or quoted field.
  return (
    <TextFile
      extension={extension}
      text={text}
      source={source || extension === 'json' || extension === 'csv'}
      fileLinks={fileLinks}
    />
  );
}

export function PagedTextFile(props: TextPreview) {
  const [page, setPage] = useState(0);
  const count = Math.ceil(props.size / textPageBytes);
  return (
    <>
      <div className="client-file-body" key={page} tabIndex={0}>
        <TextPage {...props} page={page} />
      </div>
      <div className={styles.pager}>
        <IconButton
          className="file-preview-icon"
          label={t('previousPage')}
          disabled={page === 0}
          onClick={() => setPage(page - 1)}
        >
          <Icon name="chevron-left-20" />
        </IconButton>
        <input
          key={page}
          type="number"
          inputMode="numeric"
          aria-label={t('pageNumber', { count })}
          min={1}
          max={count}
          defaultValue={page + 1}
          onFocus={(event) => event.currentTarget.select()}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
          }}
          onBlur={({ currentTarget }) => {
            const value = currentTarget.valueAsNumber;
            if (Number.isInteger(value) && value >= 1 && value <= count) setPage(value - 1);
            else currentTarget.value = String(page + 1);
          }}
        />
        <span>/ {count}</span>
        <IconButton
          className="file-preview-icon"
          label={t('nextPage')}
          disabled={page + 1 === count}
          onClick={() => setPage(page + 1)}
        >
          <Icon name="chevron-right-20" />
        </IconButton>
      </div>
    </>
  );
}
