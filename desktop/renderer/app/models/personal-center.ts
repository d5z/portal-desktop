import { useEffect, useState } from 'react';
import type { ConnectorAccess, ConnectorContext } from '../../../shared/connector-resources';

export interface Profile { id: string; being_id: string; display_name: string; bio: string }
export interface Me {
  user: { id: string }; username: string | null; being: Profile | null;
  storage: { capacity_bytes: number; delivery_quota?: { used_bytes: number | null; limit_bytes: number; checked_time: string | null } } | null;
}
export interface Connection {
  id: string; provider: string; display_name: string | null; account_id: string | null; status: string; grant_status: string;
}
export interface Impact {
  connection_id: string; management: 'kit' | 'legacy';
  kits: { installation_id: string; kit_id: string; installation_status: string; being_enabled: boolean }[];
  legacy_action_count: number; legacy_computer_access: boolean; disconnect_blocks_new_calls: boolean; upstream_oauth_revoked: boolean;
}
export interface Usage {
  window: { period: '7d' | '30d'; from: string; to: string };
  kit_requests: { total: number; failed: number; kits: { kit_id: string | null; total: number; failed: number; unknown: number }[] };
  user_requests: number | null; model_calls: number | null;
  tokens: { total: number | null; input: number | null; output: number | null; missing_calls: number } | null;
  coverage: { source: string; metric: string; status: string }[];
}

export class PersonalClient {
  constructor(private access: ConnectorAccess, private context: ConnectorContext, private lifetime: AbortSignal) {}
  async request<T>(path: string, method = 'GET', body?: object, cancel?: AbortSignal): Promise<T> {
    const signal = cancel ? AbortSignal.any([cancel, this.lifetime]) : this.lifetime;
    const key = await this.access.access();
    signal.throwIfAborted();
    const response = await fetch('beings://desktop/api/v1/me' + path, {
      method, signal, cache: 'no-store', credentials: 'omit',
      headers: { 'X-Connector-Access': key, 'X-Home-Session': String(this.context.session),
        'X-Home-Endpoint': this.context.endpoint, ...(body ? {'Content-Type':'application/json'} : {}) },
      ...(body ? {body: JSON.stringify(body)} : {}),
    });
    if (!response.ok) {
      const value = await response.json().catch(() => ({}));
      throw Object.assign(new Error(value.error || `HTTP ${response.status}`), {status: response.status});
    }
    const result = await response.json();
    signal.throwIfAborted();
    return result;
  }
}

export function usePersonalRead<T>(client: PersonalClient, path: string) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{ path: string; revision: number; data?: T; error?: Error & { status?: number } }>();
  useEffect(() => {
    const controller = new AbortController();
    client.request<T>(path, 'GET', undefined, controller.signal).then(data => {
      if (!controller.signal.aborted) setState({path, revision, data});
    }).catch(error => { if (!controller.signal.aborted) setState({path, revision, error}); });
    return () => controller.abort();
  }, [client, path, revision]);
  const current = state?.path === path && state.revision === revision ? state : undefined;
  return {data: current?.data, error: current?.error, reload: () => setRevision(n => n + 1)};
}
