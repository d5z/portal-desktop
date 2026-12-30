import { localeTag } from '../../../shared/i18n';
import { Icon } from '../icons/icon';

function MatchText({ text, query }: { text: string; query: string }) {
  const index = text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
  return index < 0 || !query ? (
    <>{text}</>
  ) : (
    <>
      {text.slice(0, index)}
      <mark>{text.slice(index, index + query.length)}</mark>
      {text.slice(index + query.length)}
    </>
  );
}

export function SearchResultContent({
  title,
  author,
  text,
  query,
  at,
}: {
  title: string;
  author?: string;
  text: string;
  query: string;
  at?: string;
}) {
  return (
    <>
      <span className="search-result-icon" aria-hidden="true">
        <Icon name="chat-outline" />
      </span>
      <span className="search-result-copy">
        <strong>{title}</strong>
        <span>
          {author && author + ' · '}
          <MatchText text={text} query={query} />
        </span>
        {at && (
          <time>
            {Number.isNaN(Date.parse(at))
              ? ''
              : new Date(at).toLocaleString(localeTag, {
                  month: 'short',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
          </time>
        )}
      </span>
    </>
  );
}
