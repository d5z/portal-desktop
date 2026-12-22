import { t } from '../locales/chat';
export function storageOrigin(raw: string) {
  const url = new URL(raw);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  )
    throw new Error(t('theAttachmentServiceRequiresAnHttps'));
  return url.origin;
}
export function objectGrant(grant: any, method: string) {
  const url = new URL(grant?.url);
  const custom = (process.env.PORTAL_ATTACHMENT_OSS_ORIGINS || '')
    .split(',')
    .filter(Boolean)
    .map((x) => storageOrigin(x.trim()));
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    (url.port && !custom.includes(url.origin)) ||
    grant.method !== method ||
    (!/^[a-z0-9-]+\.oss-[a-z0-9-]+\.aliyuncs\.com$/.test(url.hostname) &&
      !custom.includes(url.origin))
  )
    throw new Error(t('untrustedAttachmentStorageAddress'));
  const headers = new Headers(grant.headers || {});
  for (const key of headers.keys())
    if (!/^(content-type|content-md5|content-length|range|x-oss-[a-z0-9-]+)$/.test(key))
      throw new Error(t('invalidObjectStorageRequestHeader'));
  return { url: url.href, headers };
}
