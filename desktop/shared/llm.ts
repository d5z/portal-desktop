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
