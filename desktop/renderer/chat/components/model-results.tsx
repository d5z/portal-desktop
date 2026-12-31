import { useEffect, useRef, type ReactNode } from 'react';
import { t } from '../../locales/chat';
import { t as commonText } from '../../shared/locales/common';
import { EmptyResults } from '../../shared/components/empty-results';
import type { ChatState } from '../models/chat';
import type { CatalogModel, useModelCatalog } from '../hooks/use-model-catalog';

export function capabilities(model?: CatalogModel) {
  if (!model) return '';
  const context = model.context
    ? t('context', {
        size:
          model.context >= 1048576
            ? Math.round(model.context / 1048576) + 'M'
            : Math.round(model.context / 1024) + 'K',
      })
    : '';
  return [
    model.reasoning === true && t('reasoning'),
    context,
    model.tool_call === true && t('toolCalls'),
  ]
    .filter(Boolean)
    .join(' · ');
}

export function ModelResults({
  catalog: { routeId, name, list, slow, loading, refresh },
  listId,
  history,
  query,
  setQuery,
  selected,
  onSelect,
  busy,
  disabled,
  onApply,
  children,
}: {
  catalog: ReturnType<typeof useModelCatalog>['catalog'];
  listId: string;
  history: ChatState['config']['history'];
  query: string;
  setQuery(value: string): void;
  selected: CatalogModel | null;
  onSelect(model: CatalogModel): void;
  busy: boolean;
  disabled: boolean;
  onApply?: (id?: string) => void;
  children: ReactNode;
}) {
  const searchInput = useRef<HTMLInputElement>(null);
  const confirmation = useRef<HTMLDivElement>(null);
  useEffect(() => {
    searchInput.current?.focus();
  }, [routeId]);
  useEffect(() => {
    if (selected) confirmation.current?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  const tokens = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const matches = list.models.filter((model) =>
    tokens.every((token) => `${model.id} ${model.name || ''}`.toLocaleLowerCase().includes(token)),
  );
  const recentIds = [
    ...new Set(
      (history || []).filter((item) => item.provider === routeId).map((item) => item.model),
    ),
  ].slice(0, 3);
  const recent = recentIds.flatMap((modelId) => matches.find((item) => item.id === modelId) || []);
  const rest = matches.filter((item) => !recent.includes(item));

  return (
    <>
      <input
        ref={searchInput}
        type="search"
        className="field-input"
        aria-label={t('searchModels')}
        placeholder={t('searchByNameOrModelId')}
        value={query}
        disabled={busy}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            document
              .getElementById(listId)
              ?.querySelector<HTMLButtonElement>('.llm-model-row')
              ?.focus();
          } else if (event.key === 'Enter' && !disabled && matches.length === 1) {
            event.preventDefault();
            onSelect(matches[0]);
          }
        }}
      />
      {loading && slow && (
        <p className="hint" role="status">
          {t('thisRouteIsSlowLoadingModels')}
        </p>
      )}
      {list.reason && (
        <p className="hint" role="status">
          {list.reason}
        </p>
      )}
      <div
        id={listId}
        className="llm-model-list"
        aria-label={t('models')}
        aria-busy={loading}
        onKeyDown={(event) => {
          if (
            !['ArrowDown', 'ArrowUp'].includes(event.key) ||
            !(event.target instanceof HTMLElement) ||
            !event.target.classList.contains('llm-model-row')
          )
            return;
          event.preventDefault();
          const rows = Array.from(
            event.currentTarget.querySelectorAll<HTMLButtonElement>('.llm-model-row'),
          );
          const index = rows.indexOf(event.target as HTMLButtonElement);
          rows[
            Math.max(0, Math.min(rows.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))
          ]?.focus();
        }}
      >
        {loading ? (
          <p className="model-empty" role="status">
            {t('loadingModel')}
          </p>
        ) : !matches.length ? (
          tokens.length && list.models.length ? (
            <EmptyResults
              compact
              title={t('noMatchingModels')}
              description={t('tryADifferentNameOrModel')}
              action={{
                label: commonText('clearSearch'),
                onClick: () => {
                  setQuery('');
                  searchInput.current?.focus();
                },
              }}
            />
          ) : (
            <div className="model-empty">
              {t('thisRouteReturnedNoModels')}
              <button
                type="button"
                className="llm-custom-link"
                disabled={disabled}
                onClick={() => refresh()}
              >
                {commonText('retry')}
              </button>
            </div>
          )
        ) : (
          (
            [
              [t('recent'), recent],
              [commonText('all'), rest],
            ] as const
          ).map(([label, models]) => (
            <div key={label}>
              {models.length > 0 && recent.length > 0 && (
                <div className="provider-group-label">{label}</div>
              )}
              {models.map((model) => (
                <div key={model.id}>
                  <button
                    type="button"
                    className={`llm-model-row${selected?.id === model.id ? ' selected' : ''}`}
                    disabled={disabled}
                    aria-pressed={selected?.id === model.id}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && selected?.id === model.id && onApply) {
                        event.preventDefault();
                        void onApply(model.id);
                      }
                    }}
                    onClick={() => {
                      onSelect(model);
                    }}
                  >
                    <span className="model-option-name">{model.name || model.id}</span>
                    {capabilities(model) && (
                      <span className="llm-model-caps">{capabilities(model)}</span>
                    )}
                    {(routeId !== 'self-hosted' ||
                      model.release_date ||
                      model.source === 'catalog') && (
                      <span className="llm-model-meta">
                        {routeId !== 'self-hosted' && <span>{model.id}</span>}
                        <span>
                          {model.release_date?.slice(0, 7)}
                          {model.source === 'catalog' ? t('unverified') : ''}
                        </span>
                      </span>
                    )}
                  </button>
                  {selected?.id === model.id && (
                    <div ref={confirmation} className="llm-confirm">
                      <p>
                        {t('switchTo')} {model.name || model.id} · {name}
                      </p>
                      <button
                        type="button"
                        className="btn-apply"
                        disabled={disabled || !onApply}
                        onClick={() => void onApply?.()}
                      >
                        {busy ? t('testingConnection') : t('testAndSwitch')}
                      </button>
                      {children}
                    </div>
                  )}
                </div>
              ))}
            </div>
          ))
        )}
      </div>
      {selected && !list.models.some((model) => model.id === selected.id) && (
        <div ref={confirmation} className="llm-confirm">
          <p>
            {t('switchTo')} {selected.name || selected.id}
          </p>
          <button
            type="button"
            className="btn-apply"
            disabled={disabled || !onApply}
            onClick={() => void onApply?.()}
          >
            {t('testAndSwitch')}
          </button>
          {children}
        </div>
      )}
    </>
  );
}
