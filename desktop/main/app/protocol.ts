import { t } from '../locales/app';
import { localeTag } from '../../shared/i18n';
import { protocol, session } from 'electron';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { connectorResourceMethods } from '../../shared/home/connectors';
import { HOME_CHAT_PATH } from '../../shared/home/api';
import { llmMethods } from '../../shared/llm';
import { officialPluginPathPrefix, pluginWorkAccessHeader } from '../../shared/plugins/manifest';

import type { AttachmentDownloads } from '../chat/downloads';
import type { ChatProxy } from '../chat/proxy';
import { remoteImage } from '../chat/remote-image';
import type { HomeChat } from '../home/chat';
import type { ConnectorNetwork } from '../home/network';
import type { DshPluginManager } from '../plugins/dsh/manager';
import type { PluginRegistry } from '../plugins/registry';
import type { SubagentModelNetwork } from '../subagent/network';
import type { TownClient } from '../../shared/town/client';
import type { WorkNetwork } from '../work/network';
import { HTML_PREVIEW_RUNTIME, htmlPreviewPolicy } from './html-preview';
import type { LocalFilePreviews } from './local-file-preview';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ttf': 'font/ttf',
};

const CHAT_CONTENT_SECURITY_POLICY =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src https: data: blob:; media-src 'self' blob:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-src beings://chat/iui-runtime.html";
const CHAT_ASSETS = new Set([
  'loom.html',
  'chat.js',
  'highlight.css',
  'chat.css',
  'client-context.html',
  'client-context.js',
  'iui-runtime.html',
  'chat-fonts.css',
  'NotoSansSC.ttf',
]);

interface LocalProtocolServices {
  plugins?: PluginRegistry;
  downloads?: AttachmentDownloads;
  localFiles?: LocalFilePreviews;
  dshPlugins?: DshPluginManager;
  connectors?: ConnectorNetwork;
  subagent?: SubagentModelNetwork;
  shellURL?: () => string;
  work?: WorkNetwork;
  town?: TownClient;
  installOfficialPlugin?: (id: string) => Promise<Response>;
  homeChat?: () => HomeChat | undefined;
}

export function registerLocalProtocol(
  assets: string,
  proxy: ChatProxy,
  services: LocalProtocolServices = {},
) {
  const {
    plugins,
    downloads,
    localFiles,
    dshPlugins,
    connectors,
    subagent,
    work,
    town,
    installOfficialPlugin,
    homeChat,
  } = services;
  const shellOrigin = () => {
    const url = new URL(services.shellURL?.() ?? 'beings://desktop/');
    return `${url.protocol}//${url.host}`;
  };
  if (downloads)
    proxy.onAttachmentUploaded = (token, endpoint, id, checksum) =>
      downloads.bindSource(token, endpoint, id, checksum);
  protocol.handle('beings', async (request) => {
    const url = new URL(request.url);
    if (url.hostname === 'chat' && url.pathname.startsWith(HOME_CHAT_PATH + '/api/')) {
      return homeChat?.()?.handle(request) ?? new Response(null, { status: 503 });
    }
    if (request.headers.has(pluginWorkAccessHeader)) {
      const cors = {
        'Access-Control-Allow-Origin': shellOrigin(),
        Vary: 'Origin',
        'Cache-Control': 'no-store',
      };
      const grant = await plugins?.authorizeWorkRequest(request);
      if (!work || !grant)
        return Response.json(
          { error: t('thePluginsTaskAccessExpired') },
          { status: 403, headers: cors },
        );
      const headers = new Headers(request.headers);
      headers.delete(pluginWorkAccessHeader);
      headers.delete('X-Work-Scene');
      headers.set('X-Being-Endpoint', grant.endpoint);
      const response = await work.handle(
        new Request(request.url, {
          headers,
          method: request.method,
          body: grant.body,
          signal: AbortSignal.any([request.signal, grant.signal]),
        }),
      );
      if (grant.isCurrent()) return response;
      await response.body?.cancel();
      return Response.json(
        { error: t('thePluginSessionOrBeingChanged') },
        { status: 409, headers: cors },
      );
    }
    const methods = url.hostname === 'chat' && llmMethods[url.pathname];
    if (methods) {
      const origin = shellOrigin();
      const source = request.headers.get('Origin');
      if (source && source !== origin && source !== 'beings://chat')
        return new Response(null, { status: 403 });
      const headers = { 'Access-Control-Allow-Origin': source || origin, Vary: 'Origin' };
      if (request.method === 'OPTIONS')
        return new Response(null, {
          status: 204,
          headers: {
            ...headers,
            'Access-Control-Allow-Methods': methods.join(', '),
            'Access-Control-Allow-Headers': 'Content-Type, X-Portal-Being-Endpoint',
          },
        });
      const response = await proxy.handle(request);
      const resultHeaders = new Headers(response.headers);
      for (const [key, value] of Object.entries(headers)) resultHeaders.set(key, value);
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: resultHeaders,
      });
    }
    if (work?.nativeHost(url.hostname)) return work.native(request);
    if (url.hostname === 'desktop' && work?.matches(url.pathname)) return work.handle(request);
    if (
      url.hostname === 'desktop' &&
      url.pathname.startsWith(officialPluginPathPrefix) &&
      !url.search &&
      installOfficialPlugin
    ) {
      const origin = shellOrigin();
      const source = request.headers.get('Origin');
      if (source && source !== origin)
        return Response.json({ error: t('installPluginsFromTheClientTool') }, { status: 403 });
      const headers = {
        'Access-Control-Allow-Origin': origin,
        Vary: 'Origin',
        'Cache-Control': 'no-store',
      };
      if (request.method !== 'POST')
        return new Response(null, { status: 405, headers: { ...headers, Allow: 'POST' } });
      const response = await installOfficialPlugin(
        url.pathname.slice(officialPluginPathPrefix.length),
      );
      const resultHeaders = new Headers(response.headers);
      for (const [key, value] of Object.entries(headers)) resultHeaders.set(key, value);
      return new Response(response.body, { status: response.status, headers: resultHeaders });
    }
    if (url.hostname === 'desktop' && url.pathname === '/api/contacts' && !url.search && town) {
      const origin = shellOrigin();
      const source = request.headers.get('Origin');
      if (source && source !== origin) return new Response(null, { status: 403 });
      const headers = new Headers({ 'Access-Control-Allow-Origin': origin, Vary: 'Origin' });
      if (request.method !== 'GET') return new Response(null, { status: 405, headers });
      try {
        const response = await town.contactDirectory(request.signal);
        const contentType = response.headers.get('Content-Type');
        if (contentType) headers.set('Content-Type', contentType);
        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      } catch {
        return new Response('Town directory request failed', { status: 502, headers });
      }
    }
    if (url.hostname === 'desktop' && subagent?.matches(url.pathname))
      return subagent.handle(request);
    if (
      url.hostname === 'desktop' &&
      (url.pathname.startsWith('/api/v1/me/') ||
        url.pathname.startsWith('/api/v1/local-kit-bundles/') ||
        connectorResourceMethods(url.pathname)) &&
      connectors
    )
      return connectors.handle(request);
    if (url.hostname === 'desktop' && dshPlugins?.matches(url.pathname))
      return dshPlugins.resource(request);
    if (url.hostname === 'chat' && url.pathname === '/api/remote-image')
      return remoteImage(request);
    if (url.hostname === 'preview' && url.pathname === '/runtime.html' && request.method === 'GET')
      return new Response(HTML_PREVIEW_RUNTIME, {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': htmlPreviewPolicy(),
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
        },
      });
    if (url.hostname === 'preview' && localFiles) return localFiles.resource(request);
    if (url.hostname === 'chat' && url.pathname === '/api/local-downloads')
      return downloads?.handle(request, proxy) ?? new Response(null, { status: 404 });
    if (url.hostname === 'plugins' && request.method === 'GET' && plugins)
      return plugins.document(url);
    if (url.hostname === 'chat' && (url.pathname.startsWith('/api/') || url.pathname === '/health'))
      return proxy.handle(request);
    if (!['desktop', 'chat'].includes(url.hostname) || request.method !== 'GET')
      return new Response('Not found', { status: 404 });

    const relative =
      url.hostname === 'chat'
        ? url.pathname === '/'
          ? 'loom.html'
          : url.pathname.slice(1)
        : url.pathname === '/'
          ? 'index.html'
          : url.pathname.slice(1);
    if (url.hostname === 'chat' && !CHAT_ASSETS.has(relative))
      return new Response('Not found', { status: 404 });

    const file = path.resolve(assets, relative);
    if (!file.startsWith(assets + path.sep)) return new Response('Forbidden', { status: 403 });
    try {
      const headers: Record<string, string> = {
        'Content-Type': MIME_TYPES[path.extname(file)] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      };
      if (url.hostname === 'chat')
        headers['Content-Security-Policy'] =
          relative === 'iui-runtime.html'
            ? "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; worker-src blob:; connect-src 'none'; base-uri 'none'; form-action 'none'"
            : CHAT_CONTENT_SECURITY_POLICY;
      if (relative === 'loom.html') {
        const html = await readFile(file, 'utf8');
        return new Response(html.replace('lang="zh-CN"', 'lang="' + localeTag + '"'), { headers });
      }
      return new Response(await readFile(file), { headers });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

export function configureLocalSession(
  shellURL: () => string = () => 'beings://desktop/',
  notificationsAllowed: () => boolean = () => false,
) {
  const trusted = (url: string | undefined) => {
    try {
      const actual = new URL(url || ''),
        expected = new URL(shellURL());
      return (
        actual.protocol === expected.protocol &&
        actual.host === expected.host &&
        actual.pathname === expected.pathname
      );
    } catch {
      return false;
    }
  };
  const allow = (
    contents: Electron.WebContents | null,
    permission: string,
    details: { isMainFrame: boolean; requestingUrl?: string },
  ) =>
    permission === 'notifications' &&
    details.isMainFrame &&
    trusted(details.requestingUrl) &&
    trusted(contents?.getURL()) &&
    notificationsAllowed();
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(allow(contents, permission, details)),
  );
  session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) =>
    allow(contents, permission, details),
  );
}
