import type { TownAPI, TownPost } from '../../../shared/town/types';
import { t } from '../../locales/town';
import { t as commonText } from '../../shared/locales/common';
import { list, record, str, type Data } from './data';
import { normalizeTownIdentity, validTownIdentity } from '../../../shared/town/identity';

export type MailTab = 'all' | 'inbox' | 'sent';
export type SendTarget = {
  kind: TownPost['kind'];
  recipient?: string;
  firesideId?: string;
  generation: number;
  beingId: string;
  reply?: FeedReply;
};

export interface FeedFilters {
  relation: string;
  order: string;
  days: string;
  author: string;
}
export interface FeedReply {
  id: string | number;
  author: string;
  preview: string;
  content: string;
  context?: string;
  recipient?: string;
  recipientName?: string;
  recipientIsName?: boolean;
}
export const newFeedFilters = (): FeedFilters => ({
  relation: 'all',
  order: 'newest',
  days: 'all',
  author: '',
});
const identity = (value: unknown) => {
  const item = record(value);
  return str(
    item.town_id || item.townId || item.being_id || item.beingId || item.id || item.name || value,
  ).trim();
};
const displayName = (value: unknown): string => {
  const item = record(value);
  return (
    str(item.display || item.display_name || item.displayName || item.name || value) ||
    (item.being !== undefined ? displayName(item.being) : '') ||
    (item.identity !== undefined ? displayName(item.identity) : '') ||
    ''
  );
};
const firstText = (...values: unknown[]) => {
  for (const value of values) {
    const name = displayName(value);
    if (name) return name;
  }
  return '';
};

export async function queryMail(api: Pick<TownAPI, 'town'>, tab: MailTab) {
  if (tab !== 'all') return api.town({ kind: tab });
  const [inbox, sent] = await Promise.all([
    api.town({ kind: 'inbox' }),
    api.town({ kind: 'sent' }),
  ]);
  if (!inbox.ok) {
    if (!sent.ok) return inbox;
    return {
      ...sent,
      inboxUnavailable: true,
      warnings: [t('couldntLoadInboxMessage', { message: inbox.message })],
    };
  }
  if (!sent.ok)
    return { ...inbox, warnings: [t('couldntLoadSentMessagesMessage', { message: sent.message })] };
  const messages = [...list(inbox.data, 'messages'), ...list(sent.data, 'messages')];
  const seen = new Set<string>();
  const unique = messages.filter((message) => {
    const key = str(
      message.id ||
        message.message_id ||
        message.seq ||
        `${message.sender}:${message.recipient}:${message.created_at || message.at}:${message.content || message.message}`,
    );
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return {
    ok: true as const,
    data: { ...inbox.data, messages: unique },
    fetchedAt: sent.fetchedAt > inbox.fetchedAt ? sent.fetchedAt : inbox.fetchedAt,
  };
}

export function feedMessages(entries: Data[], options: { me: string; mail?: MailTab }) {
  const me = normalizeTownIdentity(options.me);
  return entries.map((entry, index) => {
    const authorId = identity(
      options.mail
        ? entry.sender_town_id ||
            entry.sender_being_id ||
            entry.sender_beingId ||
            entry.sender_id ||
            entry.from_id ||
            entry.author_id ||
            entry.sender ||
            entry.from ||
            entry.author
        : entry.town_id || entry.being_id || entry.being,
    );
    const author =
      firstText(
        entry.sender_display,
        entry.sender_name,
        entry.sender_display_name,
        entry.speaker_name,
        entry.display_name,
        entry.display,
        entry.sender,
        entry.sender_being,
        entry.from,
        entry.author,
        entry.being,
        entry.sender_id,
        entry.sender_town_id,
        entry.from_id,
        entry.author_id,
        entry.being_id,
      ) ||
      authorId ||
      t('unknown');
    const recipientId = identity(
      entry.recipient_town_id ||
        entry.recipient_being_id ||
        entry.recipient_beingId ||
        entry.recipient_id ||
        entry.to_id ||
        entry.recipient ||
        entry.to,
    );
    const recipient =
      firstText(
        entry.recipient_display,
        entry.recipient_name,
        entry.recipient_display_name,
        entry.recipient,
        entry.recipient_being,
        entry.to,
        entry.recipient_id,
        entry.recipient_town_id,
        entry.to_id,
      ) || recipientId;
    const content = str(entry.message || entry.content);
    const mentionedIds = Array.isArray(entry.mentions)
      ? entry.mentions.map((value) => normalizeTownIdentity(identity(value)))
      : [];
    // Exact @identifier tokens avoid matching e.g. alice in @alice_work.
    const textMentions = [...content.matchAll(/@([a-zA-Z0-9_-]+)/g)].map((match) =>
      normalizeTownIdentity(match[1]),
    );
    const mentioned = Boolean(
      me && (Array.isArray(entry.mentions) ? mentionedIds.includes(me) : textMentions.includes(me)),
    );
    const mine = Boolean(me && normalizeTownIdentity(authorId) === me);
    const received = Boolean(
      options.mail === 'inbox' || (me && normalizeTownIdentity(recipientId) === me),
    );
    const sent = Boolean(options.mail === 'sent' || mine);
    const rawDate = str(entry.at || entry.created_at);
    const time = Date.parse(rawDate);
    return {
      entry,
      index,
      authorId,
      author,
      recipient,
      recipientId,
      content,
      mentioned,
      mine: sent,
      received,
      related: mentioned || sent || received,
      rawDate,
      time,
    };
  });
}
export type FeedMessage = ReturnType<typeof feedMessages>[number];
export function feedReplyAuthor(entry: Data): string {
  const name = firstText(
    entry.reply_to_display,
    entry.reply_to_sender_display,
    entry.reply_to_being,
    entry.reply_to_sender,
  );
  return name && !name.startsWith('t_') ? name : t('originalMessage');
}
export const hasFeedName = (name: string, id: string) =>
  Boolean(name) && !(name === id && id.startsWith('t_'));
export const feedDisplayName = (name: string, id: string) =>
  hasFeedName(name, id) ? name : t('unnamedBeing');
function mailAddress(entry: Data, sent: boolean) {
  const side = sent ? 'recipient' : 'sender';
  const nested = [
    entry[side],
    ...(sent ? [entry.to, entry.recipient_being] : [entry.from, entry.author, entry.sender_being]),
  ].map(record);
  // Old being_id and untyped sender/recipient strings can be internal IDs.
  // Only explicit Town IDs or explicit name fields may become a reply address.
  const townIds = [
    entry[`${side}_town_id`],
    ...nested.flatMap((value) => [value.town_id, value.townId]),
    entry[`${side}_id`],
    entry[side],
  ];
  const townId = townIds.find((value) => validTownIdentity(value) && value.startsWith('t_'));
  if (typeof townId === 'string') return { recipient: townId, recipientIsName: false };
  const names = [
    entry[`${side}_name`],
    entry[`${side}_display_name`],
    ...nested.flatMap((value) => [value.display_name, value.displayName, value.name]),
  ];
  const displays = [entry[`${side}_display`], ...nested.map((value) => value.display)];
  const name =
    firstText(...displays).replace(/\s+\(t_[a-zA-Z0-9_-]+\)$/, '') || firstText(...names);
  return { recipient: name.trim(), recipientIsName: true };
}
export function mailReply(message: FeedMessage): FeedReply | undefined {
  const id = str(message.entry.id || message.entry.message_id);
  const { recipient, recipientIsName } = mailAddress(message.entry, message.mine);
  if (
    !/^[a-zA-Z0-9_-]{1,160}$/.test(id) ||
    !recipient ||
    /^未知$/.test(recipient) ||
    recipient.length > 160 ||
    /[\u0000-\u001f]/.test(recipient)
  )
    return;
  return {
    id,
    author: feedDisplayName(message.author, message.authorId),
    preview: message.content.slice(0, 500),
    content: message.content,
    recipient,
    ...(recipientIsName ? { recipientIsName } : {}),
    ...(message.entry.reply_to != null
      ? {
          context: t('replyContext', {
            author: feedReplyAuthor(message.entry),
            preview:
              str(message.entry.reply_to_preview).slice(0, 500) ||
              t('originalMessagePreviewUnavailable'),
          }),
        }
      : {}),
    recipientName: message.mine
      ? feedDisplayName(message.recipient, message.recipientId)
      : feedDisplayName(message.author, message.authorId),
  };
}

export function feedDraft(
  { kind, reply }: SendTarget,
  input: string,
  recipient: string,
  ringTitle: string,
  draftOnly = false,
) {
  const description = input.trim();
  const content = reply?.content.trim() || '';
  const place =
    kind === 'fireside'
      ? ringTitle
        ? t('firesideRingtitle', { ringTitle })
        : commonText('fireside')
      : kind === 'dm'
        ? reply
          ? t('directMessagesWithValue', { value: reply.recipientName || reply.author })
          : t('directMessageToValue', { value: recipient.trim() })
        : commonText('bonfire');
  const quote = (value: string) =>
    value
      .slice(0, 32000)
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n');
  return (
    reply
      ? [
          draftOnly ? t('requestDraftOnly') : t('draftAReplySendItDirectly'),
          t('locationPlace', { place }),
          t('replyToAuthor', { author: reply.author }),
          reply.context ? t('threadContext', { value: quote(reply.context) }) : '',
          t('originalReplyMessage', { value: quote(content) }),
          description ? t('replyInstructions', { value: quote(description) }) : '',
        ]
      : [
          draftOnly ? t('requestDraftOnly') : t('useMyDescriptionAndTheCurrent'),
          t('currentLocationPlace', { place }),
          t('myDescriptionNValue', { value: quote(description) }),
        ]
  )
    .filter(Boolean)
    .join('\n\n')
    .slice(0, 33000);
}

export function filterMessages(messages: FeedMessage[], filters: FeedFilters, search: string) {
  const query = search.trim().toLowerCase();
  const cutoff = filters.days === 'all' ? -Infinity : Date.now() - Number(filters.days) * 86400000;
  return messages
    .filter(
      (message) =>
        (filters.relation === 'all' ||
          (filters.relation === 'about' && message.related) ||
          (filters.relation === 'mentions' && message.mentioned) ||
          (filters.relation === 'mine' && message.mine)) &&
        (!filters.author || (message.authorId || message.author) === filters.author) &&
        (cutoff === -Infinity || (Number.isFinite(message.time) && message.time >= cutoff)) &&
        (!query ||
          [message.author, message.authorId, message.recipient, message.content]
            .join(' ')
            .toLowerCase()
            .includes(query)),
    )
    .sort((a, b) => {
      const delta = (Number.isFinite(a.time) ? a.time : 0) - (Number.isFinite(b.time) ? b.time : 0);
      const tie = Number(a.entry.seq || 0) - Number(b.entry.seq || 0) || a.index - b.index;
      return (delta || tie) * (filters.order === 'newest' ? -1 : 1);
    });
}
