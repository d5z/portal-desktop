import { CONNECTOR_NETWORK_ROUTES } from '../desktop/shared/home/api';

// Only the resources used by Web settings and chat cards. Package downloads and local installation stay in Desktop.
const routes = (
  [
    'catalog',
    'legacy-catalog',
    'installations',
    'app-detail',
    'installation',
    'lifecycle',
    'remove-account',
    'get-being-access',
    'tools',
    'set-tool',
    'detail',
    'preview',
    'confirm',
    'state',
    'advance',
  ] as const
).map((key) => {
  const { path, method } = CONNECTOR_NETWORK_ROUTES[key];
  return {
    method,
    pattern: new RegExp('^' + path.slice(1).replace(/:\w+/g, '[A-Za-z0-9_-]+') + '$'),
  };
});

export function appMethods(path: string) {
  if (/^api\/v1\/me\/kit-installations\/[A-Za-z0-9_-]+\/connector-tools\/enable-all$/.test(path))
    return ['POST'] as const;
  return routes.filter((route) => route.pattern.test(path)).map((route) => route.method);
}

export function computerMethod(path: string) {
  if (/^api\/v1\/me\/computer(?:\/browser|\/operations\/[A-Za-z0-9_-]+)?$/.test(path)) return 'GET';
  if (/^api\/v1\/me\/computer\/(ensure|stop|desktop-ticket|browser\/reset)$/.test(path))
    return 'POST';
}
