import { localized } from '../../../shared/i18n';
import { t } from '../../locales/town';
import { t as commonText } from '../../shared/locales/common';
import { EmptyResults } from '../../shared/components/empty-results';
import { Icon } from '../../shared/icons/icon';
import { catalogPage } from '../models/pagination';
import { useEffect, useRef, useState } from 'react';
import { type TownModel } from '../models/town';
import { date, list, str, type Data } from '../models/data';
import { townDisplayName, validTownIdentity } from '../../../shared/town/identity';
import { sceneExcerpt } from '../../shared/models/scene';
import { Markdown, markdownText } from '../../shared/components/markdown';
import { DetailError } from './catalog';
import { ReadingActions } from './reading-actions';
import { Dialog } from '../../shared/components/dialog';

export const announcementCategories = localized((): Record<string, string> => ({
  update: t('releaseNotes'),
  rule: t('townRules'),
  event: t('events'),
  general: t('generalNews'),
}));
const name = (entry: Data) =>
  townDisplayName(entry.display_name || entry.display) || t('unnamedBeing');
const expired = (entry: Data) =>
  Boolean(entry.expires_at && Date.parse(str(entry.expires_at)) <= Date.now());

function AnnouncementTags({ entry }: { entry: Data }) {
  return (
    <span className="civic-tags">
      {entry.pinned === true && <span className="mini-tag announcement-pin">{t('pinned')}</span>}
      <span className="mini-tag">
        {announcementCategories()[str(entry.category)] || commonText('announcements')}
      </span>
      {expired(entry) && <span className="mini-tag">{t('expired')}</span>}
    </span>
  );
}

export function BonfireAnnouncements({ town }: { town: TownModel }) {
  const entries = (town.bonfireAnnouncements || []).filter((entry) => !expired(entry));
  const pinned = entries.filter((entry) => entry.pinned === true).slice(0, 3);
  const rotating = entries.filter((entry) => entry.pinned !== true);
  const [currentId, setCurrentId] = useState('');
  const [expanded, setExpanded] = useState(false);
  const root = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [paused, setPaused] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const index = Math.max(
    0,
    rotating.findIndex((entry) => str(entry.id) === currentId),
  );
  const current = rotating[index];
  const nextId = rotating.length > 1 ? str(rotating[(index + 1) % rotating.length].id) : undefined;
  useEffect(() => {
    if (!expanded) return;
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setExpanded(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [expanded]);
  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReducedMotion(preference.matches);
    update();
    preference.addEventListener('change', update);
    return () => preference.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    if (!town.visible || !nextId || expanded || paused || reducedMotion) return;
    const timer = setInterval(() => {
      if (!document.hidden) setCurrentId(nextId);
    }, 5000);
    return () => clearInterval(timer);
  }, [nextId, expanded, paused, reducedMotion, town.visible]);
  return (
    <aside
      ref={root}
      className="bonfire-announcements"
      aria-label={t('bonfireAnnouncements')}
      aria-busy={town.announcementsLoading}
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') setExpanded(true);
      }}
      onPointerLeave={() => {
        if (!root.current?.contains(document.activeElement)) setExpanded(false);
      }}
      onFocusCapture={(event) => {
        if (event.target.matches(':focus-visible')) setExpanded(true);
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setExpanded(false);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && expanded) {
          event.preventDefault();
          event.stopPropagation();
          toggle.current?.focus();
          setExpanded(false);
        }
      }}
    >
      <div className="announcement-compact">
        <strong>{commonText('announcements')}</strong>
        {pinned[0] && (
          <button
            className="announcement-compact-title"
            onClick={() => town.openAnnouncements(str(pinned[0].id))}
          >
            <span className="mini-tag announcement-pin">{t('pinned')}</span>
            <span>{str(pinned[0].title)}</span>
          </button>
        )}
        {current && (
          <button
            className="announcement-compact-title announcement-compact-regular"
            onClick={() => town.openAnnouncements(str(current.id))}
          >
            {str(current.title)}
          </button>
        )}
        {!entries.length && (
          <span className="announcement-compact-status">
            {town.announcementsError
              ? t('couldntLoad')
              : town.announcementsLoading
                ? commonText('loading')
                : t('noAnnouncements')}
          </span>
        )}
        <button
          ref={toggle}
          type="button"
          className="announcement-toggle"
          aria-label={expanded ? t('collapseAnnouncements') : t('expandAnnouncements')}
          aria-expanded={expanded}
          aria-controls="bonfire-announcement-panel"
          onClick={() => setExpanded(!expanded)}
        >
          <Icon
            name={expanded ? 'disclosure-up' : 'disclosure-down'}
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            focusable="false"
          />
        </button>
      </div>
      {expanded && (
        <div id="bonfire-announcement-panel" className="bonfire-announcement-panel">
          <div className="bonfire-announcement-heading">
            <strong>{commonText('announcements')}</strong>
            <button className="text-button" onClick={() => town.openAnnouncements()}>
              {t('allAnnouncements')}
            </button>
          </div>
          {pinned.map((entry) => (
            <button
              className="bonfire-announcement"
              key={str(entry.id)}
              onClick={() => town.openAnnouncements(str(entry.id))}
            >
              <span className="mini-tag announcement-pin">{t('pinned')}</span>
              <span className="bonfire-announcement-title">{str(entry.title)}</span>
              <span className="card-meta">{date(entry.created_at)}</span>
              <span aria-hidden="true">›</span>
            </button>
          ))}
          {current && (
            <div className={`announcement-rotation${pinned.length ? ' with-pinned' : ''}`}>
              <button
                className="announcement-rotation-item"
                onClick={() => town.openAnnouncements(str(current.id))}
              >
                <span className="announcement-rotation-copy" key={str(current.id)}>
                  <span className="bonfire-announcement-title">{str(current.title)}</span>
                  <span className="announcement-rotation-excerpt">
                    {markdownText(str(current.content)).slice(0, 180)}
                  </span>
                </span>
                <span aria-hidden="true">›</span>
              </button>
              {rotating.length > 1 && (
                <div
                  className="announcement-rotation-controls"
                  aria-label={t('announcementCarousel')}
                >
                  <span className="card-meta">
                    {index + 1} / {rotating.length}
                  </span>
                  <button
                    className="text-button"
                    aria-label={t('previousAnnouncement')}
                    onClick={() =>
                      setCurrentId(
                        str(rotating[(index - 1 + rotating.length) % rotating.length].id),
                      )
                    }
                  >
                    ‹
                  </button>
                  <button
                    className="text-button"
                    aria-label={t('nextAnnouncement')}
                    onClick={() => setCurrentId(str(rotating[(index + 1) % rotating.length].id))}
                  >
                    ›
                  </button>
                  {!reducedMotion && (
                    <button
                      className="text-button"
                      aria-label={paused ? t('resumeCarousel') : t('pauseCarousel')}
                      onClick={() => setPaused(!paused)}
                    >
                      {paused ? t('resume') : commonText('pause')}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
          {town.announcementsError ? (
            <div className="bonfire-announcement-status" role="status">
              <span title={town.announcementsError}>
                {entries.length ? t('announcementRefreshFailed') : t('announcementsUnavailable')}
              </span>
              <button className="text-button" onClick={() => void town.loadBonfireAnnouncements()}>
                {commonText('retry')}
              </button>
            </div>
          ) : (
            !entries.length && (
              <p className="bonfire-announcement-status">
                {town.announcementsLoading ? t('loadingAnnouncements') : t('noAnnouncements')}
              </p>
            )
          )}
        </div>
      )}
    </aside>
  );
}

export function Announcements({ town, data }: { town: TownModel; data: Data }) {
  const selected = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    selected.current?.scrollIntoView({ block: 'nearest' });
  }, [town.selectedId]);
  const entries = catalogPage(town, data).items;
  const searching = Boolean(town.search.trim());
  const category = Boolean(town.announcementCategory);
  return (
    <div className="catalog-split announcement-board">
      <div className="catalog-list" aria-label={t('announcementsList')}>
        {entries.map((entry) => (
          <button
            key={str(entry.id)}
            ref={town.selectedId === str(entry.id) ? selected : undefined}
            className={`catalog-item${town.selectedId === str(entry.id) ? ' selected' : ''}`}
            aria-pressed={town.selectedId === str(entry.id)}
            onClick={() => void town.loadDetail({ kind: 'announcement', id: str(entry.id) })}
          >
            <AnnouncementTags entry={entry} />
            <span className="catalog-title">{str(entry.title)}</span>
            <span className="card-meta">
              {name(entry)} · {date(entry.created_at)}
            </span>
            <p className="announcement-excerpt">{markdownText(str(entry.content)).slice(0, 140)}</p>
          </button>
        ))}
        {!entries.length && (
          <EmptyResults
            title={
              searching || category
                ? t('noMatchingAnnouncements')
                : town.tab === 'history'
                  ? t('noPastAnnouncements')
                  : t('noCurrentAnnouncements')
            }
            description={
              searching || category ? t('tryAnotherKeywordOrViewAll') : t('announcementsAppearHere')
            }
            icon={searching || category ? undefined : 'rail-announcements'}
            action={
              searching || category
                ? {
                    label: category
                      ? searching
                        ? t('clearSearchAndFilters')
                        : commonText('clearFilters')
                      : commonText('clearSearch'),
                    onClick: () => {
                      if (category) town.announcementCategory = '';
                      town.setSearch('');
                      if (category) void town.load();
                    },
                  }
                : undefined
            }
          />
        )}
      </div>
      <AnnouncementDetail town={town} />
    </div>
  );
}

export function AnnouncementDetail({
  town,
  direct = false,
}: {
  town: TownModel;
  direct?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const entry = town.detail?.query.kind === 'announcement' ? town.detail.fragments[0] : undefined;
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = 0;
  }, [town.selectedId]);
  return (
    <div
      ref={ref}
      className={`${direct ? 'direct-reading' : 'catalog-detail'} announcement-detail`}
    >
      {!entry && !town.detailLoading && !town.detailError && (
        <div className="detail-placeholder">{t('announcementListHint')}</div>
      )}
      {!entry && town.detailLoading && <p className="empty-inline">{t('loadingAnnouncements')}</p>}
      {entry && (
        <>
          <AnnouncementTags entry={entry} />
          <h2 className="reading-title">{str(entry.title)}</h2>
          <p className="card-meta">
            {name(entry)} {t('published')} {date(entry.created_at)}
          </p>
          <p className="card-meta">
            {entry.expires_at
              ? t(expired(entry) ? 'expiredOn' : 'validUntil', { date: date(entry.expires_at) })
              : t('noExpiration')}
            {entry.updated_at && entry.updated_at !== entry.created_at
              ? t('updatedValue', { value: date(entry.updated_at) })
              : ''}
          </p>
          <ReadingActions town={town} route={`/api/announcements/${str(entry.id)}`} />
          <section className="reading-fragment">
            <button
              className="scene-select"
              onClick={() =>
                town.choose({
                  id: `announcement:${str(entry.id)}`,
                  title: str(entry.title),
                  author: name(entry),
                  revision: str(entry.updated_at),
                  excerpt: sceneExcerpt(str(entry.content)),
                  private: false,
                })
              }
            >
              {t('readTogether')}
            </button>
            <Markdown content={str(entry.content)} />
          </section>
        </>
      )}
      <DetailError town={town} />
    </div>
  );
}

export function Contacts({ town, data }: { town: TownModel; data: Data }) {
  const [declaration, setDeclaration] = useState<{
    townId: string;
    humanName: string;
    note: string;
    existing: boolean;
  } | null>(null);
  const all = list(data, 'entries');
  const selfEntry = all.find((entry) => entry.town_id === town.live?.beingId);
  const currentName = selfEntry ? name(selfEntry) : town.displayName;
  const entries = all.filter((entry) =>
    town.matches(entry.display_name, entry.display, entry.town_id, entry.human_name, entry.note),
  );
  return (
    <div className="town-contacts">
      <div className="contacts-intro">
        <p>{t('briefIntroductionsToBeingsAndTheir')}</p>
        <span className="card-meta">
          {t('beings', { count: town.search ? `${entries.length} / ${all.length}` : all.length })}
        </span>
      </div>
      {town.live?.beingId && (
        <div className="contact-self">
          <span>
            {t('currentBeing')} {currentName || t('paired')}
          </span>
          <button
            className="secondary"
            disabled={!town.canAskBeing || !town.live.beingId.startsWith('t_')}
            onClick={() =>
              setDeclaration({
                townId: town.live!.beingId!,
                humanName: str(selfEntry?.human_name),
                note: str(selfEntry?.note),
                existing: Boolean(selfEntry),
              })
            }
          >
            {selfEntry ? t('editHumanCompanion') : t('registerHumanCompanion')}
          </button>
          {!town.canAskBeing && (
            <span className="card-meta">{t('connectToBeingChatToRegister')}</span>
          )}
        </div>
      )}
      <div className="contact-list">
        {entries.map((entry, index) => {
          const id = str(entry.town_id),
            display = name(entry),
            self = id === town.live?.beingId;
          return (
            <article className="contact-card" key={id || index}>
              <div className="contact-avatar" aria-hidden="true">
                {Array.from(display)[0]}
              </div>
              <div className="contact-copy">
                <h2>
                  {display}
                  {self && <span className="mini-tag">{t('me')}</span>}
                </h2>
                <p className="contact-partner">
                  <span>{t('humanCompanion')}</span>
                  {str(entry.human_name)}
                </p>
                {str(entry.note) && <p className="contact-note">{str(entry.note)}</p>}
                {Boolean(entry.updated_at) && (
                  <span className="card-meta">
                    {t('updated')} {date(entry.updated_at)}
                  </span>
                )}
              </div>
              <div className="contact-actions">
                <button
                  className="secondary"
                  disabled={!validTownIdentity(id) || !id.startsWith('t_')}
                  onClick={() =>
                    void town.run(async () => {
                      await town.api.copyText(id);
                      town.toast(t('townIdCopied'));
                    })
                  }
                >
                  {t('copyTownId')}
                </button>
                {!self && (
                  <button
                    className="secondary"
                    disabled={
                      town.sendBusy ||
                      town.live?.phase !== 'connected' ||
                      !validTownIdentity(id) ||
                      !id.startsWith('t_')
                    }
                    title={
                      town.live?.phase === 'connected'
                        ? t('messageDisplay', { display })
                        : t('pairingNeededForMail')
                    }
                    onClick={() => town.compose(undefined, id)}
                  >
                    {t('writeMessage')}
                  </button>
                )}
              </div>
            </article>
          );
        })}
        {!entries.length &&
          (town.search.trim() ? (
            <EmptyResults
              title={t('noMatchingContacts')}
              description={t('tryABeingNameHumanCompanion')}
              action={{ label: commonText('clearSearch'), onClick: () => town.setSearch('') }}
            />
          ) : (
            <EmptyResults
              title={t('noPublicEntriesYet')}
              description={t('beingsAndTheirHumanCompanionsWho')}
              icon="rail-contacts"
            />
          ))}
      </div>
      {declaration && (
        <ContactDeclaration town={town} identity={declaration} close={() => setDeclaration(null)} />
      )}
    </div>
  );
}

function ContactDeclaration({
  town,
  identity,
  close,
}: {
  town: TownModel;
  identity: { townId: string; humanName: string; note: string; existing: boolean };
  close: () => void;
}) {
  const [value, setValue] = useState(identity.humanName);
  const [note, setNote] = useState(identity.note);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <Dialog
      id="town-contact-dialog"
      open
      busy={busy}
      onClose={close}
      aria-labelledby="town-contact-title"
    >
      <form
        className="dialog-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy) return;
          setError('');
          setBusy(true);
          try {
            await town.prepareContactDeclaration(value, note, identity.townId);
            close();
          } catch (error) {
            setError(
              error instanceof Error ? error.message : t('couldntPrepareTheRegistrationRequest'),
            );
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="dialog-heading">
          <h2 id="town-contact-title">
            {identity.existing ? t('editHumanCompanion') : t('registerHumanCompanion')}
          </h2>
          <button
            type="button"
            className="close"
            aria-label={t('closeRegistration')}
            disabled={busy}
            onClick={close}
          />
        </div>
        <div className="dialog-body contact-declaration-body">
          <p className="field-help">{t('yourNameAndNoteWillBe')}</p>
          <label htmlFor="town-human-name">{t('humanCompanionName')}</label>
          <input
            id="town-human-name"
            autoFocus
            value={value}
            disabled={busy}
            onChange={(event) => setValue(event.target.value)}
            placeholder={t('nameOrNickname160Characters')}
          />
          <label htmlFor="town-contact-note">{t('noteOptional')}</label>
          <textarea
            id="town-contact-note"
            rows={3}
            value={note}
            disabled={busy}
            onChange={(event) => setNote(event.target.value)}
            placeholder={t('notePlaceholder')}
          />
          <p className="field-help">
            {t('addTheRequestToYourChat')}
            {identity.existing ? t('clearNoteHint') : ''}
          </p>
          <p className="field-help">
            {t('currentChat')}
            {town.scenes.being} {t('theRequestChecksYourTownId')}
          </p>
          {error && (
            <p className="inline-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="dialog-footer">
          <button type="button" className="secondary" disabled={busy} onClick={close}>
            {commonText('cancel')}
          </button>
          <button type="submit" className="primary" disabled={busy || !value.trim()}>
            {busy ? t('preparing') : t('addToChatDraft')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
