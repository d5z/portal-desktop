import { CONNECTOR_NETWORK_ROUTES } from '../desktop/shared/home/api';

// Only the resources used by Web settings. Package downloads and local installation stay in Desktop.
const routes = (
  [
    'catalog',
    'legacy-catalog',
    'installations',
    'app-detail',
    'installation',
    'get-being-access',
    'tools',
    'set-tool',
  ] as const
).map((key) => {
  const { path, method } = CONNECTOR_NETWORK_ROUTES[key];
  return {
    method,
    pattern: new RegExp('^' + path.slice(1).replace(/:\w+/g, '[A-Za-z0-9_-]+') + '$'),
  };
});

export function appMethods(path: string) {
  return routes.filter((route) => route.pattern.test(path)).map((route) => route.method);
}
