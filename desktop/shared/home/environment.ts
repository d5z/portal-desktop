export const homeBase = (dev: boolean) =>
  dev ? 'https://dev.beings.town/being-home/' : 'https://home.beings.town/';
export function siteBase(value: string) {
  const url = new URL(value);
  if (
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw Error('Invalid site base');
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url.href;
}
