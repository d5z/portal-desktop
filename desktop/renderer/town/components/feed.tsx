import { localeTag } from '../../../shared/i18n';
import { t } from '../../locales/town';
import { t as commonText } from '../../shared/locales/common';
import { EmptyResults } from '../../shared/components/empty-results';
import { SegmentedTabs } from '../../shared/components/segmented-tabs';
import { SmallMenuDetails } from '../../shared/components/small-menu-details';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  feedMessages,
  feedDisplayName,
  filterMessages,
  newFeedFilters,
  type FeedFilters,
  type FeedMessage,
} from '../models/feed';
import { type TownModel } from '../models/town';
import { list, str, type Data } from '../models/data';
import { sceneExcerpt } from '../../shared/models/scene';
import { collectMentionNames } from '../models/mentions';
import { useMessageMenu } from '../../shared/components/message-menu';
import { TownMessage } from './message';
const messageKey = (message: FeedMessage) =>
  str(
    message.entry.id ||
      message.entry.seq ||
      `${message.authorId}:${message.rawDate}:${message.index}`,
  );
export function TownFeed({
  town,
  data,
  filterKey,
  heading,
}: {
  town: TownModel;
  data: Data;
  filterKey: string;
  heading?: import('react').ReactNode;
}) {
  const [filters, setFilters] = useState<FeedFilters>(
    () => town.feedFilters[filterKey] || newFeedFilters(),
  );
  const [selected, setSelected] = useState('');
  const messageMenu = useMessageMenu((text) => town.api.copyText(text), filterKey);
  const more = useRef<HTMLDetailsElement>(null);
  const me = town.me || (typeof data.being === 'string' ? data.being : '');
  const mail = town.view === 'mail' ? (town.tab as 'all' | 'inbox' | 'sent') : undefined;
  const normalize = useMemo(() => {
    const cache = new WeakMap<Data, FeedMessage>();
    return (entry: Data, index: number) => {
      const cached = cache.get(entry);
      if (cached?.index === index) return cached;
      const message = { ...feedMessages([entry], { me, mail })[0], index };
      cache.set(entry, message);
      return message;
    };
  }, [me, mail]);
  const messages = useMemo(() => list(data, 'messages').map(normalize), [data, normalize]);
  const onSelect = useCallback(
    (message: FeedMessage) => {
      const id = messageKey(message);
      setSelected(id);
      town.choose({
        id: 'message:' + id,
        title: t('postsBy', { author: message.author }),
        author: message.authorId || message.author,
        revision: str(message.entry.revised_at || message.rawDate),
        excerpt: sceneExcerpt(message.content),
        private: Boolean(town.view === 'firesides' || mail),
      });
    },
    [town, mail],
  );
  const onJumpReply = useCallback((message: FeedMessage, domId: string) => {
    setSelected(messageKey(message));
    requestAnimationFrame(() => {
      const node = document.getElementById(domId);
      node?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      node?.focus({ preventScroll: true });
    });
  }, []);
  const messageLocations = useMemo(() => {
    const locations = new Map<string, { message: FeedMessage; domId: string }>();
    for (const message of messages) {
      const key = str(mail ? message.entry.id : message.entry.seq);
      if (key) locations.set(key, { message, domId: `town-message-${message.index}` });
    }
    return locations;
  }, [mail, messages]);
  const mentionNames = useMemo(
    () =>
      collectMentionNames(
        [...list(data, 'messages'), { town_id: town.me, display: town.live?.display }],
        town.mentionNames,
      ),
    [data, town.mentionNames, town.me, town.live?.display],
  );
  const language = localeTag;
  const authors = useMemo(
    () =>
      [
        ...new Map(
          messages.map((message) => [
            message.authorId || message.author,
            feedDisplayName(message.author, message.authorId),
          ]),
        ).entries(),
      ].sort((a, b) => a[1].localeCompare(b[1], language)),
    [messages, language],
  );
  const relation = !mail && me && filters.relation === 'about' ? 'about' : 'all';
  const effective = {
    ...filters,
    relation,
    author: authors.some(([id]) => id === filters.author) ? filters.author : '',
  };
  const query = town.search.trim();
  const hasFilters =
    effective.relation !== 'all' || effective.days !== 'all' || Boolean(effective.author);
  const filtered = filterMessages(messages, effective, town.search);
  const countLabel =
    filtered.length === messages.length
      ? t('loadedCount', { length: messages.length })
      : t('matchCount', { length: filtered.length, length2: messages.length });
  const serialized = JSON.stringify({ ...effective, search: town.search });
  useEffect(() => {
    if (!town.visible) return;
    town.feedFilters[filterKey] = JSON.parse(serialized);
    town.scenes.update({
      count: filtered.length,
      filters: { tab: town.tab, ...JSON.parse(serialized) },
      scope: t('unconfirmedRead', { countLabel }),
    });
  }, [town, town.visible, filterKey, serialized, filtered.length, countLabel, town.tab]);
  useEffect(() => {
    const outside = (event: Event) => {
      if (more.current && !more.current.contains(event.target as Node)) more.current.open = false;
    };
    document.addEventListener('click', outside);
    return () => document.removeEventListener('click', outside);
  }, []);
  const select = (label: string, values: [string, string][], key: 'order' | 'days' | 'author') => (
    <label className="feed-select">
      {label}
      <select
        aria-label={label}
        value={effective[key]}
        onChange={(event) => setFilters({ ...effective, [key]: event.target.value })}
      >
        {values.map(([value, caption]) => (
          <option value={value} key={value}>
            {caption}
          </option>
        ))}
      </select>
    </label>
  );
  const summary = (
    <div className="feed-summary" role="status">
      {`${countLabel}${me ? '' : t('pairToIdentifyMentions')}`}
    </div>
  );
  return (
    <div className="social-feed">
      <div className="feed-header">
        {heading}
        <div className="feed-controls">
          {!mail && (
            <SegmentedTabs
              choice
              className="feed-relations"
              label={t('messageFilter')}
              value={relation}
              options={[
                { value: 'all', label: commonText('all') },
                { value: 'about', label: t('aboutMe'), disabled: !me },
              ]}
              onChange={(relation) => setFilters({ ...effective, relation })}
            />
          )}
          {summary}
          <SmallMenuDetails
            className="feed-options"
            surfaceClassName="feed-selectors"
            summary={
              effective.order !== 'newest' || effective.days !== 'all' || effective.author
                ? t('filtersActive')
                : t('filters')
            }
            ref={more}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.stopPropagation();
                // Let the native picker close before dismissing its filter panel.
                if (event.target instanceof Element && event.target.closest('select:open')) return;
                event.preventDefault();
                event.currentTarget.open = false;
                event.currentTarget.querySelector('summary')?.focus();
              }
            }}
          >
            {select(
              t('sort'),
              [
                ['newest', t('newestFirst')],
                ['oldest', t('oldestFirst')],
              ],
              'order',
            )}
            {select(
              t('time'),
              [
                ['all', t('anyTime')],
                ['1', t('last24Hours')],
                ['7', t('last7Days')],
                ['30', t('last30Days')],
              ],
              'days',
            )}
            {select(t('author'), [['', t('allAuthors')], ...authors], 'author')}
          </SmallMenuDetails>
        </div>
      </div>
      <div className="social-messages">
        {filtered.map((message) => {
          const id = messageKey(message);
          const location = messageLocations.get(str(mail ? message.entry.id : message.entry.seq));
          const replyTarget = messageLocations.get(str(message.entry.reply_to));
          return (
            <TownMessage
              key={id}
              openMenu={messageMenu.openMenu}
              {...{ message, town, mail, mentionNames }}
              domId={location?.domId || `town-message-${message.index}`}
              replyTarget={replyTarget?.message}
              replyDomId={replyTarget?.domId}
              onJumpReply={onJumpReply}
              selected={selected === id}
              onSelect={onSelect}
              canReply={town.live?.phase === 'connected'}
            />
          );
        })}
        {!filtered.length && (
          <EmptyResults
            title={
              query || hasFilters
                ? t('noMatchingMessages')
                : mail === 'inbox'
                  ? t('inboxEmpty')
                  : mail === 'sent'
                    ? t('noSentMessages')
                    : t('noMessages')
            }
            description={
              query || hasFilters
                ? t('onlyLoadedMessagesAreSearchedTry')
                : t('newMessagesAppearHere')
            }
            icon={
              query || hasFilters
                ? undefined
                : mail
                  ? 'rail-mail'
                  : town.view === 'firesides'
                    ? 'rail-firesides'
                    : 'rail-bonfire'
            }
            action={
              query || hasFilters
                ? {
                    label: hasFilters
                      ? query
                        ? t('clearSearchAndFilters')
                        : commonText('clearFilters')
                      : commonText('clearSearch'),
                    onClick: () => {
                      if (hasFilters) setFilters({ ...newFeedFilters(), order: effective.order });
                      if (query) town.setSearch('');
                    },
                  }
                : undefined
            }
          />
        )}
      </div>
      {messageMenu.menu}
    </div>
  );
}
