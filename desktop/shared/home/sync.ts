export type SyncFailure = { since: number; repeated: boolean };

export function recordSyncFailure(previous: SyncFailure | undefined, now: number): SyncFailure {
  return { since: previous?.since ?? now, repeated: !!previous };
}

export function syncWarningDelay(since: number, now: number) {
  return Math.max(0, since + 60_000 - now);
}

export function syncPhase(
  failure: SyncFailure,
  expiredSince?: number,
): 'sync' | 'warning' | undefined {
  if (expiredSince === failure.since) return 'warning';
  return failure.repeated ? 'sync' : undefined;
}
