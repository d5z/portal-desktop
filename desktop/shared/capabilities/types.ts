export interface CapabilityArguments {
  operation?: string;
  input?: Record<string, unknown>;
  id?: string;
}

/** The Portal supplies policy constraints separately from model arguments. */
export interface CapabilityCall extends CapabilityArguments {
  capability?: string;
  command?: string;
  supervised: boolean;
  allowExec: boolean;
}

export interface ClientCommandRequest {
  readonly endpoint: string;
  readonly sceneId?: string;
  readonly verb: string;
  readonly args: string;
}

// Long-running operations return a resource-owned receipt and a read-only lookup.
// Immediate domain responses keep their existing payloads.
export type CapabilityReceipt = {
  status: 'accepted' | 'pending_approval' | 'pending' | 'unknown';
  request_id: string;
  suggested_call: { capability: string; operation: string; input: Record<string, unknown> };
};
