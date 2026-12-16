import { localized } from '../i18n';
import { t } from '../locales/plugins';

// Plugin pages receive an inline script. Escape tag boundaries in translated text.
const literal = (value: string) => JSON.stringify(value).replaceAll('<', '\\u003c');

/** Injected into the isolated document before the author's bundle. No host globals. */
export const pluginSdk = localized(
  () => String.raw`
(() => {
  const channel = document.currentScript.dataset.channel;
  const { origin, locales } = document.currentScript.dataset;
  const root = document.documentElement;
  if (locales) root.dataset.groveLocales = locales;
  const view = document.currentScript.dataset.view;
  const command = document.currentScript.dataset.command || undefined;
  const slot = document.currentScript.dataset.slot || undefined;
  let sequence = 0;
  const pending = new Map(), themes = new Set(), deltas = new Set(), unloads = new Set(), subscriptions = new Map(), workLocations = new Set();
  let workLocation;
  const subscribe = (set, callback) => { if (typeof callback !== 'function') throw new Error('Expected a callback'); set.add(callback); return () => set.delete(callback); };
  addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'p') {
      event.preventDefault(); parent.postMessage({ type: 'grove:commands', channel }, '*');
    }
  });
  addEventListener('error', event => parent.postMessage({ type: 'grove:error', channel, error: String(event.message).slice(0, 1000) }, '*'));
  addEventListener('unhandledrejection', () => parent.postMessage({ type: 'grove:error', channel, error: ${literal(t('asyncError'))} }, '*'));
  function request(method, value) {
    if (pending.size >= 8) return Promise.reject(new Error(${literal(t('tooManyRequests'))}));
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(${literal(t('requestTimeout'))})); }, method === 'being.chat' ? 600000 : 30000);
      pending.set(id, { resolve, reject, timer });
      parent.postMessage({ type: 'grove:request', channel, id, method, value }, '*');
    });
  }
  // Delegate links without giving the sandbox popup or top-navigation privileges.
  // Author handlers can preventDefault() to retain in-panel navigation.
  const openLink = event => {
    if (!event.isTrusted || event.defaultPrevented || (event.type === 'click' ? event.button !== 0 : event.button !== 1)) return;
    const link = event.composedPath().find(node => node instanceof HTMLAnchorElement && node.hasAttribute('href'));
    if (!link || link.hasAttribute('download')) return;
    const href = link.getAttribute('href');
    if (!href || href.startsWith('#')) return;
    let url; try { url = new URL(href); } catch { return; }
    event.preventDefault();
    if (!['http:', 'https:'].includes(url.protocol)) return;
    void request('ui.openExternal', url.href).catch(error => {
      // A rejected link must not tear down the entire plugin session.
      let status = document.getElementById('grove-link-error');
      if (!status) { status = document.createElement('div'); status.id = 'grove-link-error'; status.setAttribute('role', 'alert'); document.body.append(status); }
      status.textContent = error.message;
    });
  };
  addEventListener('click', openLink);
  addEventListener('auxclick', openLink);
  async function workRequest(method, value) {
    const { status, contentType, body } = await request(method, value);
    if (status >= 200 && status < 300) return JSON.parse(body);
    const detail = contentType?.includes('application/json') ? await new Response(body).json().then(value => value?.error, () => undefined) : body;
    throw Object.assign(new Error(detail || body || ${literal(t('workRequestError', { status: '{status}' }))}.replace('{status}', status)), { status, contentType, body });
  }
  async function listen(topic, callback) {
    if (typeof callback !== 'function') throw new Error('Expected a callback');
    const id = ++sequence; subscriptions.set(id, callback);
    try { await request('events.subscribe', { topic, id }); }
    catch (error) { subscriptions.delete(id); throw error; }
    return () => { if (subscriptions.delete(id)) void request('events.unsubscribe', { topic, id }).catch(() => {}); };
  }
  addEventListener('message', event => {
    if (event.source !== parent || event.origin !== origin) return;
    const message = event.data;
    if (!message || typeof message !== 'object' || Array.isArray(message) || message.channel !== channel) return;
    if (message.type === 'grove:locale') {
      const { lang, fallbacks } = message;
      const valid = id => typeof id === 'string' && /^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/.test(id) && id !== 'system';
      if (!locales || typeof lang !== 'string' || !valid(lang.toLowerCase()) ||
          !Array.isArray(fallbacks) || fallbacks.at(-1) !== 'en' || ![...fallbacks].every(valid)) return;
      try { Intl.getCanonicalLocales(lang); } catch { return; }
      const chain = fallbacks.join(' ');
      if (root.lang !== lang) root.lang = lang;
      if (root.dataset.groveLocales !== chain) root.dataset.groveLocales = chain;
      return;
    }
    if (message.type === 'grove:work-location') {
      workLocation = Object.freeze(message.location);
      for (const callback of workLocations) { try { Promise.resolve(callback(workLocation)).catch(() => {}); } catch {} }
      return;
    }
    if (message.type === 'grove:event' && message.event === 'subscription') {
      const callback = subscriptions.get(message.data?.id);
      if (callback) { try { Promise.resolve(callback(message.data.event)).catch(() => {}); } catch {} }
      return;
    }
    if (message.type === 'grove:event' && message.event === 'being.delta') {
      for (const callback of deltas) { try { callback(message.data); } catch {} }
      return;
    }
    if (message.type === 'grove:theme') {
      document.documentElement.dataset.theme = message.theme;
      for (const callback of themes) { try { callback(message.theme); } catch {} }
    }
    if (message.type !== 'grove:response') return;
    const item = pending.get(message.id);
    if (!item) return;
    clearTimeout(item.timer); pending.delete(message.id);
    message.error ? item.reject(new Error(message.error)) : item.resolve(message.value);
  });
  Object.defineProperty(window, 'grove', { value: Object.freeze({
    apiVersion: 1, sdkVersion: '1.11.0', view, command, slot,
    loadData: () => request('storage.load'),
    saveData: value => request('storage.save', value),
    updateData: value => request('storage.patch', value),
    onTheme: callback => subscribe(themes, callback),
    onUnload: callback => subscribe(unloads, callback),
    network: Object.freeze({ fetch: async (url, init = {}) => {
      const result = await request('network.fetch', { url, method: init.method, headers: init.headers ? Object.fromEntries(new Headers(init.headers)) : undefined, body: init.body });
      const response = new Response([204, 205, 304].includes(result.status) || init.method?.toUpperCase() === 'HEAD' ? null : result.body,
        { status: result.status, statusText: result.statusText, headers: result.headers });
      Object.defineProperties(response, { url: { value: result.url }, redirected: { value: result.redirected } });
      return response;
    } }),
    agent: Object.freeze({ snapshot: () => request('agent.snapshot'), mutate: input => request('agent.mutate', input), onChange: callback => listen('agent.changed', callback) }),
    work: Object.freeze({
      goals: Object.freeze({
        list: () => workRequest('work.read', { resource: 'goals' }),
        create: input => workRequest('work.goals.create', { body: { outcome: '', acceptanceCriteria: [], status: 'active', ...input } }),
        update: (id, body) => workRequest('work.goals.update', { id, body })
      }),
      projects: Object.freeze({
        list: () => workRequest('work.projects.list'),
        linkGoal: (id, body) => workRequest('work.projects.linkGoal', { id, body })
      }),
      items: Object.freeze({
        list: () => workRequest('work.read', { resource: 'items' }),
        get: id => workRequest('work.items.get', { id }),
        create: body => workRequest('work.items.create', { body }),
        update: (id, body) => workRequest('work.items.update', { id, body }),
        linkGoal: (id, body) => workRequest('work.items.linkGoal', { id, body }),
        updateQuestion: (id, body) => workRequest('work.items.updateQuestion', { id, body })
      }),
      runs: Object.freeze({
        start: (id, { requestId, executor, instruction }) => workRequest('work.runs.start', { id, body: { request_id: requestId, executor, instruction } }),
        status: (id, requestId) => workRequest('work.runs.status', { id, requestId })
      }),
      automation: Object.freeze({ setWakeup: (id, wakeup) => workRequest('work.automation.setWakeup', { id, body: { wakeup } }) }),
      deliveries: Object.freeze({ accept: (id, body) => workRequest('work.deliveries.accept', { id, body }) }),
      attention: Object.freeze({ list: () => workRequest('work.read', { resource: 'attention' }) }),
      results: Object.freeze({ list: ({ before } = {}) => workRequest('work.read', { resource: 'results', before }),
        get: id => workRequest('work.results.get', { id }) }),
      sessions: Object.freeze({ list: () => workRequest('work.sessions.list'), get: id => workRequest('work.sessions.get', { id }) }),
      imports: Object.freeze({ list: () => workRequest('work.imports.list'), change: body => workRequest('work.imports.change', { body }) }),
      openSource: ({ kind, id }) => workRequest('work.' + kind + 's.openSource', { id }),
      previewFile: (id, fileId) => workRequest('work.deliveries.preview', { id, fileId }),
      focus: location => request('work.focus', location),
      onLocationChange: callback => {
        const unsubscribe = subscribe(workLocations, callback);
        if (workLocation) callback(workLocation);
        return unsubscribe;
      },
      onChange: callback => listen('work.changed', callback)
    }),
    workspace: Object.freeze({ getContext: () => request('workspace.context'), onContextChange: callback => listen('workspace.changed', callback) }),
    events: Object.freeze({ subscribe: listen }),
    town: Object.freeze({ query: query => request('town.query', query) }),
    being: Object.freeze({
      context: () => request('being.context'),
      history: options => request('being.history', options),
      compose: text => request('being.compose', text),
      chat: text => request('being.chat', text),
      onDelta: callback => subscribe(deltas, callback),
      tasks: Object.freeze({ list: () => request('being.tasks.list'), onChange: callback => listen('tasks.changed', callback) })
    }),
    ui: Object.freeze({ openExternal: url => request('ui.openExternal', url), notice: text => request('ui.notice', text), navigate: (view, id) => request('ui.navigate', { view, id }) })
  }) });
  addEventListener('pagehide', () => {
    for (const callback of unloads) { try { callback(); } catch {} }
    themes.clear(); deltas.clear(); unloads.clear(); subscriptions.clear();
    for (const item of pending.values()) clearTimeout(item.timer);
    pending.clear();
  }, { once: true });
  parent.postMessage({ type: 'grove:ready', channel }, '*');
})();`,
);
