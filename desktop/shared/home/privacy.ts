import type { HomeComputer } from './api';

export const privacyRoutes = {
  delete_file: ['/v1/me/files/content', 'DELETE', 'files:write'],
  delete_directory: ['/v1/me/files/directories', 'DELETE', 'files:write'],
  reset_browser: ['/v1/me/computer/browser/reset', 'POST', 'computer:write'],
  close_computer: ['/v1/me/computer/close', 'POST', 'account:write'],
  reopen_computer: ['/v1/me/computer/reopen', 'POST', 'account:write'],
  close_filesystem: ['/v1/me/filesystem/close', 'POST', 'account:write'],
  reopen_filesystem: ['/v1/me/filesystem/reopen', 'POST', 'account:write'],
} as const;
export type PrivacyAction = keyof typeof privacyRoutes;
export type ResourceAction = Extract<PrivacyAction, `close_${string}` | `reopen_${string}`>;
export function privacyRoute(path: string) {
  return (Object.keys(privacyRoutes) as PrivacyAction[]).find(
    (action) => privacyRoutes[action][0] === path,
  );
}
export interface ResourceProgress {
  id: string;
  action: ResourceAction;
  phase: string;
  status: string;
  error_code: string | null;
}
export interface ResourceImpact {
  action: ResourceAction;
  will_close: string[];
  will_erase: string[];
  will_keep: string[];
  irreversible: boolean;
}
export interface ResourceLifecycle {
  revision: string;
  computer: string;
  filesystem: string;
  allowed_actions: ResourceAction[];
  impacts: ResourceImpact[];
  operation: ResourceProgress | null;
}
export const uuidPattern = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
export function impactFor(lifecycle: ResourceLifecycle | null | undefined, action: ResourceAction) {
  if (
    !lifecycle ||
    !uuidPattern.test(lifecycle.revision) ||
    !Array.isArray(lifecycle.allowed_actions) ||
    !lifecycle.allowed_actions.includes(action) ||
    !Array.isArray(lifecycle.impacts)
  )
    return;
  const impact = lifecycle.impacts.find((item) => item?.action === action);
  if (
    impact &&
    typeof impact.irreversible === 'boolean' &&
    [impact.will_close, impact.will_erase, impact.will_keep].every(
      (items) =>
        Array.isArray(items) && items.every((item) => typeof item === 'string' && item.length),
    )
  )
    return impact;
}
export function browserBlocked(computer: HomeComputer | undefined) {
  return (
    !!computer?.browser_reset_pending ||
    (computer?.browser_reset_state !== undefined && computer.browser_reset_state !== 'idle')
  );
}
export function computerAvailable(lifecycle?: ResourceLifecycle | null) {
  // An unprovisioned computer can be created by ensure. A closed one requires explicit reopening.
  return (
    !lifecycle ||
    (lifecycle.filesystem === 'enabled' &&
      (lifecycle.computer === 'enabled' || lifecycle.computer === 'unprovisioned'))
  );
}
