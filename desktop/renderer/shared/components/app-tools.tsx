import { useRef, useState, type ReactNode } from 'react';
import { t } from '../locales/common';
import { Icon } from '../icons/icon';
import { EmptyResults } from './empty-results';

export function AppToolRow({
  name,
  title,
  children,
  checked,
  disabled,
  onChange,
}: {
  name: string;
  title: string;
  children: ReactNode;
  checked: boolean;
  disabled: boolean;
  onChange: (enabled: boolean) => void;
}) {
  return (
    <label className="connector-tool">
      <span>
        <strong>{title}</strong>
        {children}
      </span>
      <input
        type="checkbox"
        role="switch"
        aria-label={name}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
    </label>
  );
}

function ConnectorToolList<T>({
  tools,
  searchText,
  renderTool,
  declared,
}: {
  tools: readonly T[];
  searchText: (tool: T) => string;
  renderTool: (tool: T) => ReactNode;
  declared?: boolean;
}) {
  const [query, setQuery] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const keywords = query
    .toLowerCase()
    .split(/[\s._-]+/)
    .filter(Boolean);
  const visibleTools = keywords.length
    ? tools.filter((tool) => {
        const text = searchText(tool).toLowerCase();
        return keywords.every((keyword) => text.includes(keyword));
      })
    : tools;

  return (
    <>
      <label className="connector-search connector-tool-search">
        <Icon className="connector-line-icon" name="search-20" aria-hidden="true" />
        <input
          type="search"
          aria-label={t('searchTools')}
          placeholder={t('searchByToolNameOrDescription')}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            if (list.current) list.current.scrollTop = 0;
          }}
        />
      </label>
      {visibleTools.length > 0 ? (
        <div className="connector-tool-list" ref={list} role={declared ? 'list' : undefined}>
          {visibleTools.map(renderTool)}
        </div>
      ) : (
        <EmptyResults
          compact
          title={keywords.length ? t('noMatchingTools') : t('noTools')}
          description={
            keywords.length ? t('tryOtherWordsFromTheTool') : t('availableToolsAppearHere')
          }
          action={
            keywords.length ? { label: t('clearSearch'), onClick: () => setQuery('') } : undefined
          }
        />
      )}
    </>
  );
}

export function AppTools<T>({
  expanded,
  onToggle,
  listId,
  tools,
  searchText,
  renderTool,
  enabledCount,
  busy,
  loading,
  error,
  warning,
  onEnableAll,
  enablingAll,
  children,
  empty,
}: {
  expanded: boolean;
  onToggle: () => void;
  listId?: string;
  tools?: readonly T[];
  searchText: (tool: T) => string;
  renderTool: (tool: T) => ReactNode;
  enabledCount?: number;
  busy?: boolean;
  loading?: boolean;
  error?: string;
  warning?: ReactNode;
  onEnableAll?: () => void;
  enablingAll?: boolean;
  children?: ReactNode;
  empty?: ReactNode;
}) {
  return (
    <section className="connector-tools-section" aria-label={t('tools')}>
      <div className="connector-section-heading">
        <h4>{t('tools')}</h4>
        {(onEnableAll || enablingAll) && (
          <div className="connector-action-row">
            <button type="button" disabled={busy || loading || enablingAll} onClick={onEnableAll}>
              {enablingAll ? t('enabling') : t('enableAll')}
            </button>
          </div>
        )}
      </div>
      {children}
      {tools?.length === 0 && empty ? (
        empty
      ) : (
        <div className="connector-tools">
          <button
            className="connector-tools-toggle"
            type="button"
            aria-expanded={expanded}
            onClick={onToggle}
          >
            <span className={!tools && !loading ? 'form-error' : undefined}>
              {tools
                ? enabledCount === undefined
                  ? t('toolCount', { count: tools.length })
                  : t('enabledCount', { length: enabledCount, length2: tools.length })
                : loading
                  ? t('loadingTools')
                  : t('loadFailed')}
            </span>
            <Icon
              className="connector-line-icon"
              name="chevron-down"
              aria-hidden="true"
              style={{ transform: expanded ? 'rotate(180deg)' : undefined }}
            />
          </button>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          {expanded && warning}
          {expanded && tools && tools.length > 0 && (
            <ConnectorToolList
              key={listId}
              tools={tools}
              declared={enabledCount === undefined}
              searchText={searchText}
              renderTool={renderTool}
            />
          )}
        </div>
      )}
    </section>
  );
}
