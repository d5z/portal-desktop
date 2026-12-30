import { HOME_DEV } from './api';
import { feedbackMethod } from './feedback';

export const initialLetterEnabled = false;

export const homeChatMethods: Record<string, string> = {
  '/api/status': 'GET',
  '/api/history': 'GET',
  '/api/chat/stream': 'POST',
  '/api/stream/active': 'GET',
  '/api/stop': 'POST',
};
export const accountMethods: Record<string, string> = {
  '/v1/me': 'GET',
  '/v1/me/eligibility': 'GET',
  '/v1/me/onboarding': 'GET',
  '/v1/me/first-use': 'GET',
  '/v1/me/initial-letter': 'GET',
  '/v1/me/initial-letter/read': 'POST',
  '/v1/me/invitations/redeem': 'POST',
};
export function accountMethod(path: string) {
  return accountMethods[path] ?? (HOME_DEV ? feedbackMethod(path) : undefined);
}
export type Access =
  | { stage: 'restricted'; reason?: string; redeem: boolean; paused: boolean }
  | { stage: 'waiting' | 'failed' | 'account'; position?: number; order?: string; error?: string }
  | {
      stage: 'letter' | 'ready';
      being: string;
      name: string;
      version: string;
      readAt: number | null;
    };
export type AccountRequest = (path: string, body?: object) => Promise<unknown>;
function record(data: unknown): Record<string, unknown> {
  if (!data || typeof data !== 'object') throw Error('Invalid Home response');
  return data as Record<string, unknown>;
}
function required(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw Error('Missing Home field');
  return value;
}
export function invitation(value: string) {
  const code = value.trim().toUpperCase();
  return /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/.test(code) &&
    /[A-Z]/.test(code) &&
    /\d/.test(code)
    ? code
    : '';
}
export async function accountAccess(
  user: string,
  me: unknown,
  request: AccountRequest,
): Promise<Access> {
  const profile = record(me);
  if (required(record(profile.user).id) !== user) throw Error('Account changed');
  const eligibility = record(await request('/v1/me/eligibility'));
  const state = required(eligibility.state);
  if (typeof eligibility.can_redeem !== 'boolean') throw Error('Invalid eligibility');
  if (['none', 'ended', 'paused'].includes(state))
    return {
      stage: 'restricted',
      paused: state === 'paused',
      redeem: state !== 'paused' && eligibility.can_redeem,
      reason: typeof eligibility.public_reason === 'string' ? eligibility.public_reason : undefined,
    };
  if (state !== 'active') throw Error('Unknown eligibility');
  const progress = record(await request('/v1/me/onboarding'));
  const status = required(progress.status);
  if (['not_created', 'not_requested'].includes(status)) return { stage: 'account' };
  if (['pending', 'queued', 'provisioning', 'failed'].includes(status))
    return {
      stage: status === 'failed' ? 'failed' : 'waiting',
      position: typeof progress.position === 'number' ? progress.position : undefined,
      order: typeof progress.provision_id === 'string' ? progress.provision_id : undefined,
      error: typeof progress.error_code === 'string' ? progress.error_code : undefined,
    };
  const being = record(profile.being);
  const id = required(being.being_id);
  if (!['linked', 'ready'].includes(status) || progress.being_id !== id)
    throw Error('Being changed');
  const identity = {
    being: id,
    name: typeof being.display_name === 'string' ? being.display_name : id,
  };
  if (!initialLetterEnabled) return { stage: 'ready', ...identity, version: '', readAt: null };
  const first = record(await request('/v1/me/first-use'));
  if (
    first.being_id !== id ||
    typeof first.requires_read !== 'boolean' ||
    (first.read_at != null && !validDate(first.read_at))
  )
    throw Error('Invalid first use');
  return {
    stage: first.requires_read && !first.read_at ? 'letter' : 'ready',
    readAt: first.read_at == null ? null : Date.parse(first.read_at),
    ...identity,
    version: required(first.version),
  };
}
function validDate(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}
export function letterContent(data: unknown, being: string, version: string) {
  const letter = record(data);
  if (letter.being_id !== being || letter.version !== version) throw Error('Letter changed');
  return { zh: required(letter.zh_cn), en: required(letter.en) };
}
export function checkRead(data: unknown, being: string, version: string) {
  const receipt = record(data);
  if (receipt.being_id !== being || receipt.version !== version || !validDate(receipt.read_at))
    throw Error('Invalid read receipt');
}
