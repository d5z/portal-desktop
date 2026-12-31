/** Heart API resources shared by the chat frame, desktop shell and protocol handler. */
export const llmPaths = {
  config: '/api/llm/config',
  routes: '/api/llm/routes',
  models: '/api/llm/models',
  keys: '/api/llm/keys',
} as const;

export const llmMethods: Readonly<Record<string, readonly string[]>> = {
  [llmPaths.config]: ['GET', 'PATCH'],
  [llmPaths.routes]: ['GET'],
  [llmPaths.models]: ['GET'],
  [llmPaths.keys]: ['POST'],
};

export function llmCatalogPath(route: string) {
  return `${llmPaths.models}?route=${encodeURIComponent(route)}`;
}

export interface Preset {
  base_url?: string;
  api?: string;
  id: string;
  label: string;
  model: string;
  provider: string;
  has_key?: boolean;
}
export interface LlmHistoryEntry {
  provider: string;
  model: string;
  base_url?: string;
}
export interface LlmConfig {
  history?: LlmHistoryEntry[];
  has_api_key?: boolean;
  oauth_connected?: boolean;
  enabled?: boolean;
  base_url?: string;
  api?: string;
  model?: string;
  provider?: string;
  presets?: Preset[];
  thinking?: string;
  temperature?: number;
  sbs_enabled?: boolean;
}
export interface ConfigResult {
  ok?: boolean;
  needs_key?: boolean;
  error?: string;
  config?: LlmConfig;
  rolled_back?: boolean;
  http_status?: number;
  route?: string;
  model?: string;
  base_url?: string;
  candidates?: string[];
}
