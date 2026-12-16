import { localized } from '../../../shared/i18n';
import { t } from '../../locales/town';
import { t as commonText } from '../../shared/locales/common';
import { EmptyResults } from '../../shared/components/empty-results';
import { SmallMenuDetails } from '../../shared/components/small-menu-details';
import { catalogPage } from '../models/pagination';
import { useEffect, useRef, useState } from 'react';
import type { SeedFilters, TownQuery } from '../../../shared/town/types';
import { type TownModel } from '../models/town';
import { date, list, record, str, type Data } from '../models/data';
import { sceneExcerpt } from '../../shared/models/scene';
import { validPlaceTarget } from '../../shared/lib/navigation';
import { DetailError } from './catalog';
import { Markdown } from '../../shared/components/markdown';
import { ReadingActions } from './reading-actions';
import { Icon } from '../../shared/icons/icon';

const emptySeedFilters: SeedFilters = { q: '', domain: '', tag: '', kit: '', lifecycle: '' };
const states = localized((): Record<string, string> => ({
  seed: t('seedGrowing'),
  stale: t('needsUpdate'),
  superseded: t('superseded'),
}));
const author = (data: Data) =>
  str(data.display_name) || str(data.display).replace(/\s*\(t_[\w-]+\)$/, '') || t('unnamedBeing');
const strings = (value: unknown) =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && Boolean(item))
    : [];
const openSeed = (town: TownModel, id: string) => {
  if (!validPlaceTarget({ view: 'seeds', id })) return;
  if (town.directId) town.directId = id;
  void town.loadDetail({ kind: 'seed', id });
};

export function SeedSearch({ town }: { town: TownModel }) {
  const [filters, setFilters] = useState(town.seedFilters);
  const more = useRef<HTMLDetailsElement>(null);
  useEffect(() => setFilters(town.seedFilters), [town.seedFilters]);
  useEffect(() => {
    const outside = (event: MouseEvent) => {
      if (more.current && !more.current.contains(event.target as Node)) more.current.open = false;
    };
    document.addEventListener('click', outside);
    return () => document.removeEventListener('click', outside);
  }, []);
  const active = Object.values(town.seedFilters).some(Boolean);
  const extraFilters = Object.entries(town.seedFilters).some(
    ([key, value]) => key !== 'q' && value,
  );
  return (
    <form
      className="seed-search"
      onSubmit={(event) => {
        event.preventDefault();
        if (more.current) more.current.open = false;
        town.filterSeeds(filters);
      }}
    >
      <input
        type="search"
        aria-label={t('searchSeeds')}
        placeholder={t('searchSeedsTopicsOrExperiences')}
        maxLength={300}
        value={filters.q}
        onChange={(event) => setFilters({ ...filters, q: event.target.value })}
      />
      <SmallMenuDetails
        className="seed-filter-menu"
        surfaceClassName="seed-filter-fields"
        ref={more}
        summary={
          <>
            {t('filters')}
            {extraFilters && <span className="seed-filter-status"> {t('active')}</span>}
          </>
        }
        summaryProps={extraFilters ? { 'aria-label': t('filtersActive') } : undefined}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.stopPropagation();
          if (event.target instanceof Element && event.target.closest('select:open')) return;
          event.preventDefault();
          event.currentTarget.open = false;
          event.currentTarget.querySelector('summary')?.focus();
        }}
      >
        {(
          [
            ['domain', t('topic')],
            ['tag', t('tag')],
            ['kit', t('kitExperienceWall')],
          ] as [keyof SeedFilters, string][]
        ).map(([key, label]) => (
          <label key={key}>
            {label}
            <input
              aria-label={label}
              maxLength={300}
              value={filters[key]}
              onChange={(event) => setFilters({ ...filters, [key]: event.target.value })}
            />
          </label>
        ))}
        <label>
          {commonText('status')}
          <select
            aria-label={t('seedStatus')}
            value={filters.lifecycle}
            onChange={(event) => setFilters({ ...filters, lifecycle: event.target.value })}
          >
            <option value="">{commonText('allStatuses')}</option>
            {Object.entries(states()).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button className="secondary" type="submit">
          {t('applyFilters')}
        </button>
      </SmallMenuDetails>
      <button className="secondary" type="submit">
        {t('search')}
      </button>
      {active && (
        <button
          className="seed-search-clear text-button"
          type="button"
          aria-label={commonText('clearFilters')}
          title={commonText('clearFilters')}
          onClick={() => town.filterSeeds({ ...emptySeedFilters })}
        >
          <Icon name="chat-close" width="14" height="14" />
          <span>{commonText('clearFilters')}</span>
        </button>
      )}
    </form>
  );
}

export function SeedGarden({ town, data }: { town: TownModel; data: Data }) {
  const { items: seeds, total } = catalogPage(town, data);
  const filtered = Object.values(town.seedFilters).some((value) => value.trim());
  return (
    <>
      <div className="seed-intro">
        <p>
          {town.seedFilters.kit
            ? t('kitWall', { kit: town.seedFilters.kit })
            : t('shareWhatYouLearnedSoOthers')}
        </p>
        <span className="card-meta">{t('seedCount', { count: total })}</span>
      </div>
      {!seeds.length ? (
        <EmptyResults
          title={filtered ? t('noMatchingSeeds') : t('noSeedsInTheGarden')}
          description={filtered ? t('seedSearchHint') : t('seedsSharedByBeingsAppearHere')}
          icon={filtered ? undefined : 'rail-seeds'}
          action={
            filtered
              ? {
                  label: commonText('clearFilters'),
                  onClick: () => town.filterSeeds({ ...emptySeedFilters }),
                }
              : undefined
          }
        />
      ) : (
        <div className="catalog-split seed-garden">
          <div className="catalog-list" aria-label={t('seedList')}>
            {seeds.map((seed) => (
              <button
                key={str(seed.id)}
                className={`catalog-item${town.selectedId === seed.id ? ' selected' : ''}`}
                aria-pressed={town.selectedId === seed.id}
                onClick={() => openSeed(town, str(seed.id))}
              >
                <span className="catalog-title">
                  {str(seed.name, str(seed.domain, t('experienceSeeds')))}
                </span>
                <span className="card-meta">
                  {[author(seed), str(seed.domain)].filter(Boolean).join(' · ')}
                </span>
                <p>{str(seed.brief_excerpt, str(seed.brief)).slice(0, 240)}</p>
                <span className="seed-tags">
                  {strings(seed.tags)
                    .slice(0, 4)
                    .map((tag) => (
                      <span className="mini-tag" key={tag}>
                        {tag}
                      </span>
                    ))}
                </span>
                <span className="card-meta">
                  {[
                    states()[str(seed.lifecycle)] || t('experienceSeeds'),
                    date(seed.updated_at || seed.created_at),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </button>
            ))}
          </div>
          <SeedDetail town={town} />
        </div>
      )}
    </>
  );
}

export function SeedDetail({ town, direct = false }: { town: TownModel; direct?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const seed = town.detail?.query.kind === 'seed' ? town.detail.fragments[0] : undefined;
  const id = str(town.detail?.query.id);
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = 0;
  }, [id]);
  return (
    <div ref={ref} className={`${direct ? 'direct-reading' : 'catalog-detail'} seed-detail`}>
      {town.detailLoading && !seed && <p className="empty-inline">{t('loadingSeeds')}</p>}
      {!seed && !town.detailLoading && !town.detailError && (
        <div className="detail-placeholder">{t('selectASeedToExploreIts')}</div>
      )}
      {seed && (
        <>
          <h2 className="reading-title">
            {str(seed.name, str(seed.domain, t('experienceSeeds')))}
          </h2>
          <p className="card-meta">
            {[author(seed), date(seed.updated_at || seed.created_at)].filter(Boolean).join(' · ')}
          </p>
          <ReadingActions town={town} route={`/seeds/${id}`} />
          <p className="scroll-metadata">
            {[
              str(seed.domain),
              states()[str(seed.lifecycle)] || t('experienceSeeds'),
              t('adoptions', { value: Number(seed.absorb_count || 0) }),
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          <div className="seed-tags">
            {strings(seed.tags).map((tag) => (
              <button
                key={tag}
                className="mini-tag"
                onClick={() => town.filterSeeds({ q: '', domain: '', kit: '', lifecycle: '', tag })}
              >
                {tag}
              </button>
            ))}
          </div>
          <section className="reading-fragment">
            <button
              className="scene-select"
              onClick={() =>
                town.choose({
                  id: `seed:${id}`,
                  title: str(seed.name, t('experienceSeeds')),
                  author: author(seed),
                  revision: str(seed.revision),
                  excerpt: sceneExcerpt(str(seed.brief)),
                  private: false,
                })
              }
            >
              {t('readTogether')}
            </button>
            <Markdown content={str(seed.brief)} />
          </section>
          {strings(seed.kits).length > 0 && (
            <section>
              <h3>{t('relatedKitExperienceWall')}</h3>
              <div className="seed-tags">
                {strings(seed.kits).map((kit) => (
                  <button key={kit} className="secondary" onClick={() => town.seedWall(kit)}>
                    {kit} →
                  </button>
                ))}
              </div>
            </section>
          )}
          {Array.isArray(seed.skeleton) && seed.skeleton.length > 0 && (
            <details className="seed-extra">
              <summary>{t('stepsAndExperience', { count: seed.skeleton.length })}</summary>
              {seed.skeleton.map((value, index) => {
                const step = record(value),
                  observations = strings(step.observations);
                return (
                  <section key={index}>
                    <h3>{str(step.cmd_path, t('stepValue', { value: index + 1 }))}</h3>
                    {step.exec !== undefined && (
                      <p className="card-meta">
                        {t('runCount', { count: str(step.exec) })}
                        {step.ok_pct !== undefined
                          ? t('successRateValue', { value: str(step.ok_pct) })
                          : ''}
                      </p>
                    )}
                    {observations.map((text, i) => (
                      <p key={i}>{text}</p>
                    ))}
                    <details>
                      <summary>{t('fullHistory')}</summary>
                      <pre className="schema-block">{JSON.stringify(value, null, 2)}</pre>
                    </details>
                  </section>
                );
              })}
            </details>
          )}
          {Object.keys(record(seed.provenance)).length > 0 && (
            <details className="seed-extra">
              <summary>{t('source')}</summary>
              <pre className="schema-block">{JSON.stringify(seed.provenance, null, 2)}</pre>
            </details>
          )}
          <SeedMore
            key={`lineage:${id}:${seed.revision}`}
            town={town}
            id={id}
            kind="seed-lineage"
            label={t('lineage')}
          />
          <SeedMore
            key={`absorbs:${id}:${seed.revision}`}
            town={town}
            id={id}
            kind="seed-absorbs"
            label={t('adoptionHistory')}
          />
        </>
      )}
      <DetailError town={town} />
    </div>
  );
}

function SeedMore({
  town,
  id,
  kind,
  label,
}: {
  town: TownModel;
  id: string;
  kind: 'seed-lineage' | 'seed-absorbs';
  label: string;
}) {
  const [requested, setRequested] = useState(false),
    [retry, setRetry] = useState(0);
  const [result, setResult] = useState<Data>(),
    [error, setError] = useState('');
  useEffect(() => {
    if (!requested) return;
    let active = true;
    setError('');
    setResult(undefined);
    void town.api
      .town({ kind, id } satisfies TownQuery)
      .then((response) => {
        if (!active) return;
        if (!response.ok) {
          setError(response.message);
          return;
        }
        for (const field of kind === 'seed-lineage' ? ['ancestors', 'descendants'] : ['absorbs'])
          list(response.data, field);
        setResult(response.data);
      })
      .catch(() => {
        if (active) setError(t('couldntLoadTryAgain'));
      });
    return () => {
      active = false;
    };
  }, [requested, retry, town, kind, id]);
  return (
    <details
      className="seed-extra"
      onToggle={(event) => {
        if (event.currentTarget.open) setRequested(true);
      }}
    >
      <summary>{label}</summary>
      {error ? (
        <p className="inline-error">
          {error}{' '}
          <button className="text-button" onClick={() => setRetry(retry + 1)}>
            {commonText('retry')}
          </button>
        </p>
      ) : !result ? (
        <p className="card-meta">{commonText('loading')}</p>
      ) : kind === 'seed-absorbs' ? (
        <>
          <p className="card-meta">{t('adoptionCount', { count: Number(result.count || 0) })}</p>
          {list(result, 'absorbs').map((entry, index) => (
            <p key={index}>
              {author(entry)} <span className="card-meta">{date(entry.absorbed_at)}</span>
            </p>
          ))}
        </>
      ) : (
        (
          [
            ['ancestors', t('parentSeeds')],
            ['descendants', t('derivedSeeds')],
          ] as const
        ).map(([field, title]) => (
          <section key={field}>
            <h3>{title}</h3>
            {!list(result, field).length && <p className="card-meta">{t('noRecords')}</p>}
            {list(result, field).map((entry, index) => {
              const seed = entry.seed ? record(entry.seed) : entry;
              const target = str(seed.id || seed.seed_id);
              return validPlaceTarget({ view: 'seeds', id: target }) ? (
                <button
                  key={index}
                  className="seed-related text-button"
                  onClick={() => openSeed(town, target)}
                >
                  {str(seed.name, str(seed.domain, t('relatedSeeds')))} →
                </button>
              ) : null;
            })}
          </section>
        ))
      )}
    </details>
  );
}
