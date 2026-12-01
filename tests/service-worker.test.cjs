/* eslint-disable @typescript-eslint/no-require-imports -- Exercise the worker in an isolated service-worker VM. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

const origin = 'https://app.example';
function worker(version = 'build-one', stores = new Map()) {
  const handlers = {};
  let online = true;
  let calls = [];
  let body = 'fresh';
  let status = 200;
  const failedPaths = new Set();
  const stalledPaths = new Set();
  let activeRequests = 0, maxActiveRequests = 0;
  let fetchDelay = 0;
  let windowClients = [];
  const lifecycleCalls = { skipWaiting: 0, claim: 0 };
  const key = request => typeof request === 'string' || request instanceof URL ? new URL(request, origin).href : request.url;
  const caches = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      return {
        async match(request) { return store.get(key(request))?.clone(); },
        async put(request, response) { store.set(key(request), response.clone()); },
        async keys() { return [...store.keys()].map(url => ({ url })); },
        async addAll(urls) { for (const url of urls) store.set(key(url), new Response(`precache ${url}`)); },
      };
    },
    async keys() { return [...stores.keys()]; },
    async delete(name) { return stores.delete(name); },
    async match(request) { for (const name of stores.keys()) { const hit = await (await this.open(name)).match(request); if (hit) return hit; } },
  };
  const self = {
    location: new URL(`${origin}/sw.js?version=${version}`),
    registration: { active: { scriptURL: `${origin}/sw.js?version=${version}` }, waiting: null, installing: null },
    addEventListener(type, handler) { handlers[type] = handler; },
    skipWaiting: async () => { lifecycleCalls.skipWaiting++; }, clients: {
      claim: async () => { lifecycleCalls.claim++; },
      matchAll: async options => {
        assert.equal(options.includeUncontrolled, true, 'uncontrolled old pages must be included');
        return windowClients;
      },
    },
  };
  const fetch = async (request, options = {}) => {
    calls.push(key(request));
    if (!online) throw new TypeError('offline');
    activeRequests++;
    maxActiveRequests = Math.max(maxActiveRequests, activeRequests);
    try {
      if (fetchDelay) await new Promise(resolve => setTimeout(resolve, fetchDelay));
      if (stalledPaths.has(new URL(key(request)).pathname)) await new Promise((_, reject) => {
        if (options.signal?.aborted) return reject(new Error('aborted'));
        options.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
      if (failedPaths.has(new URL(key(request)).pathname)) return new Response('unavailable', { status: 503 });
      if (['/offline', '/icon.svg'].includes(new URL(key(request)).pathname)) return new Response(`precache ${new URL(key(request)).pathname}`);
      return new Response(body, { status });
    } finally { activeRequests--; }
  };
  vm.runInNewContext(fs.readFileSync('public/sw.js', 'utf8'), { self, caches, fetch, URL, Response, Promise, AbortController, setTimeout, clearTimeout });
  return {
    stores, calls, lifecycleCalls, failedPaths, stalledPaths, registration: self.registration,
    set windowClients(value) { windowClients = value; },
    get maxActiveRequests() { return maxActiveRequests; }, set fetchDelay(value) { fetchDelay = value; }, set online(value) { online = value; }, set body(value) { body = value; }, set status(value) { status = value; },
    async lifecycle(type) { let pending; handlers[type]?.({ waitUntil(promise) { pending = promise; } }); await pending; },
    hasHandler(type) { return typeof handlers[type] === 'function'; },
    async message(data, source) { let pending; handlers.message?.({ data, source, waitUntil(promise) { pending = promise; } }); await pending; },
    async request(path, options = {}) {
      const request = { url: new URL(path, origin).href, method: 'GET', mode: 'cors', ...options };
      let pending;
      handlers.fetch({ request, respondWith(promise) { pending = promise; } });
      return pending ? await pending : undefined;
    },
  };
}

test('worker registers a handler for closed-app background sync', () => {
  assert.equal(worker().hasHandler('sync'), true);
});

function registration(buildId, { environment = 'production', registrations = [], cacheApi = {}, controller = {}, notifications = [], windowEvents = {}, pathname = '/dashboard', online = true, registerError, isHandler = true } = {}) {
  const calls = [];
  const navigationBuildId = require('next/dist/client/navigation-build-id');
  navigationBuildId.setNavigationBuildId(buildId);
  const source = ts.transpileModule(fs.readFileSync('components/service-worker-registration.tsx', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const registration = { active: { state: "activated", scriptURL: `${origin}/sw.js?version=${encodeURIComponent(buildId)}` }, installing: null, addEventListener() {} };
  cacheApi = { open: async () => ({ match: async () => new Response(JSON.stringify({ complete: true })) }), ...cacheApi };
  const context = {
    exports: {}, process: { env: { NODE_ENV: environment } },
    window: { location: { origin }, caches: cacheApi, addEventListener: (type, callback) => { windowEvents[type] = callback; }, removeEventListener() {} }, caches: cacheApi,
    navigator: {
      onLine: online,
      serviceWorker: {
        controller,
        addEventListener() {},
        removeEventListener() {},
        getRegistrations: async () => registrations,
        register: async (...args) => {
          calls.push(args);
          if (registerError) throw registerError;
          return registration;
        },
      },
    },
    console, URL,
    require(name) {
      if (name === 'react') return { useEffect: fn => fn() };
      if (name === '@/lib/auth-context') return { useAuth: () => ({ user: { role: isHandler ? 'HANDLER' : 'MANAGER' } }) };
      if (name === 'sonner') return { toast: { error: (...args) => notifications.push(args), info: (...args) => notifications.push(args) } };
      if (name === '@/components/locale-provider') return { useLocale: () => ({ t: key => key }) };
      if (name === 'next/dist/client/navigation-build-id') return navigationBuildId;
      if (name === 'next/navigation') return { usePathname: () => pathname };
      throw new Error(`Unexpected import ${name}`);
    },
  };
  vm.runInNewContext(source, context);
  context.exports.ServiceWorkerRegistration();
  return calls;
}

test('registration identifies the current deployment and bypasses HTTP cache for worker updates', () => {
  const calls = registration('build 1');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], '/sw.js?version=build%201');
  assert.equal(calls[0][1].scope, '/');
  assert.equal(calls[0][1].updateViaCache, 'none');
});

test('manager pages do not prepare a handler offline shell', () => {
  assert.equal(registration('current', { isHandler: false }).length, 0);
});

test('registration refuses an unknown deployment instead of sharing an unversioned cache', () => {
  const originalError = console.error;
  console.error = () => {};
  try {
    assert.equal(registration('').length, 0);
  } finally {
    console.error = originalError;
  }
});

test('a current controlled page requests safe cache retirement on registration and focus', async () => {
  const messages = [], windowEvents = {};
  registration('current', { controller: { scriptURL: `${origin}/sw.js?version=current`, postMessage: message => messages.push(message) }, windowEvents });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(messages.map(message => ({ ...message })), [{ type: 'RETIRE_OLD_SHELL_CACHES', version: 'current' }]);
  windowEvents.focus();
  assert.equal(messages.length, 2);
});

test('a page never requests retirement from an older controlling worker', async () => {
  const messages = [];
  registration('current', { controller: { scriptURL: `${origin}/sw.js?version=previous`, postMessage: message => messages.push(message) } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(messages.length, 0);
});

test('a visited recording page asks its current worker to prepare the full page', async () => {
  const messages = [];
  registration('current', {
    pathname: '/batches/123/data-entry',
    controller: { scriptURL: `${origin}/sw.js?version=current`, postMessage: message => messages.push(message) },
  });
  await new Promise(resolve => setImmediate(resolve));
  const preparation = messages.find(message => message.type === 'PREPARE_VISITED_BATCH_ROUTE');
  assert.equal(preparation?.path, '/batches/123/data-entry');
  assert.equal(preparation?.version, 'current');
});

test('a matching controller prevents a misleading setup alert on an offline reload', async () => {
  const notifications = [];
  const originalError = console.error;
  console.error = () => {};
  try {
    registration('current', {
      online: false,
      controller: { scriptURL: `${origin}/sw.js?version=current`, postMessage() {} },
      registerError: new TypeError('Failed to fetch the service worker script'),
      notifications,
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(notifications, []);
  } finally {
    console.error = originalError;
  }
});

test('route data and mutable files fetch fresh content and fall back offline', async () => {
  const sw = worker();
  for (const path of ['/dashboard?_rsc=abc', '/manifest.webmanifest', '/_next/static/development/_buildManifest.js']) {
    sw.body = 'old'; assert.equal(await (await sw.request(path)).text(), 'old');
    sw.body = 'new'; assert.equal(await (await sw.request(path)).text(), 'new');
    sw.online = false; assert.equal(await (await sw.request(path)).text(), 'new');
    sw.online = true;
  }
});

test('fingerprinted Next assets are cache-first while navigations are network-first', async () => {
  const sw = worker();
  const asset = '/_next/static/chunks/app/layout-af7ea9d9ee14dfe5.js';
  sw.body = 'old'; await sw.request(asset); await sw.request('/dashboard', { mode: 'navigate' });
  sw.body = 'new';
  assert.equal(await (await sw.request(asset)).text(), 'old');
  assert.equal(await (await sw.request('/dashboard', { mode: 'navigate' })).text(), 'new');
  sw.online = false;
  assert.equal(await (await sw.request('/dashboard', { mode: 'navigate' })).text(), 'new');
});

test('offline navigation uses offline page for an uncached route', async () => {
  const sw = worker(); await sw.lifecycle('install'); sw.online = false;
  assert.equal(await (await sw.request('/unknown', { mode: 'navigate' })).text(), 'precache /offline');
});

test('a recording page visited through app navigation and its assets survive an offline reload', async () => {
  const sw = worker();
  await sw.lifecycle('install');
  const url = '/batches/123/data-entry?from=home&_rsc=123';
  const document = '<h1>Record activity</h1><script src="/_next/static/chunks/cccccccc.js"></script>';
  sw.body = 'client navigation data';
  await sw.request(url);
  sw.body = document;
  await sw.message(
    { type: 'PREPARE_VISITED_BATCH_ROUTE', version: 'build-one', path: '/batches/123/data-entry' },
    { id: 'page', type: 'window', url: `${origin}/batches/123/data-entry?from=home` },
  );
  sw.online = false;
  assert.equal(await (await sw.request('/batches/123/data-entry?from=home', { mode: 'navigate' })).text(), document);
  assert.ok(await sw.request('/_next/static/chunks/cccccccc.js'));
});

test('a newly installed worker prepares the task page before it activates', async () => {
  const sw = worker();
  sw.body = 'task page from this build';
  await sw.lifecycle('install');
  sw.online = false;
  assert.equal(await (await sw.request('/tasks', { mode: 'navigate' })).text(), 'task page from this build');
});

test('an updated batch route is not marked ready if a required asset cannot be saved', async () => {
  const stores = new Map();
  const old = worker('build-one', stores);
  old.body = 'old batch';
  await old.request('/batches/123', { mode: 'navigate' });
  const current = worker('build-two', stores);
  current.body = '<h1>new batch</h1><script src="/_next/static/chunks/bbbbbbbb.js"></script>';
  current.failedPaths.add('/_next/static/chunks/bbbbbbbb.js');
  await current.lifecycle('install');
  const response = current.stores.get('poultry-prophet-shell-build-two').get(`${origin}/.offline-preparation-status`);
  assert.ok(response, 'the new app must have a preparation status to check');
  const status = await response.clone().json();
  assert.equal(status.complete, false, 'the app must be able to warn before a user goes offline');
  current.online = false;
  assert.equal(await (await current.request('/batches/123', { mode: 'navigate' })).text(), 'precache /offline');
});

test('preparing many remembered batches bounds requests and reuses shared assets on activation', async () => {
  const stores = new Map();
  const old = worker('build-one', stores);
  for (let id = 1; id <= 5; id++) await old.request(`/batches/${id}`, { mode: 'navigate' });
  const current = worker('build-two', stores);
  current.body = '<h1>current build</h1><script src="/_next/static/chunks/aaaaaaaa.js"></script>';
  current.fetchDelay = 5;
  await current.lifecycle('install');
  const afterInstall = current.calls.length;
  await current.lifecycle('activate');
  assert.ok(current.maxActiveRequests <= 3, `too many simultaneous requests: ${current.maxActiveRequests}`);
  assert.equal(current.calls.filter(url => url.endsWith('/_next/static/chunks/aaaaaaaa.js')).length, 1);
  assert.equal(current.calls.length, afterInstall, 'activation should reuse successfully prepared routes');
});

test('a stalled batch download cannot leave an update installing indefinitely', async () => {
  const stores = new Map();
  const old = worker('build-one', stores);
  await old.request('/batches/123', { mode: 'navigate' });
  const current = worker('build-two', stores);
  current.stalledPaths.add('/batches/123');
  await Promise.race([
    current.lifecycle('install'),
    new Promise((_, reject) => setTimeout(() => reject(new Error('installation did not finish')), 6000)),
  ]);
  current.online = false;
  assert.equal(await (await current.request('/batches/123', { mode: 'navigate' })).text(), 'precache /offline');
});

test('a stalled offline fallback fails installation rather than hanging forever', async () => {
  const sw = worker();
  sw.stalledPaths.add('/offline');
  await assert.rejects(Promise.race([
    sw.lifecycle('install'),
    new Promise((_, reject) => setTimeout(() => reject(new Error('installation did not finish')), 6000)),
  ]), /offline fallback unavailable/);
});

test('worker lifecycle never takes over an open page or deletes its deployment assets', async () => {
  const stores = new Map([['poultry-prophet-shell-old', new Map()], ['other-app', new Map()]]);
  const oldCache = stores.get('poultry-prophet-shell-old');
  oldCache.set(`${origin}/_next/static/chunks/old-abcdef123456.js`, new Response('old required code'));
  const sw = worker('build-two', stores);
  await sw.lifecycle('install');
  assert.equal(sw.lifecycleCalls.skipWaiting, 0, 'updates must wait until existing controlled pages close');
  await sw.lifecycle('activate');
  assert.equal(sw.lifecycleCalls.claim, 0, 'do not take over documents rendered by another deployment');
  assert.equal(await oldCache.get(`${origin}/_next/static/chunks/old-abcdef123456.js`).text(), 'old required code');
  assert.deepEqual([...stores.keys()].sort(), ['other-app', 'poultry-prophet-shell-build-two', 'poultry-prophet-shell-old']);
});

test('a ready update retires older shell caches when no pages are open', async () => {
  const stores = new Map([
    ['poultry-prophet-shell-old-1', new Map()],
    ['poultry-prophet-shell-old-2', new Map()],
    ['poultry-prophet-shell-old-3', new Map()],
    ['other-app', new Map()],
  ]);
  const sw = worker('current', stores);
  await sw.lifecycle('install');
  await sw.lifecycle('activate');
  assert.deepEqual([...stores.keys()].sort(), ['other-app', 'poultry-prophet-shell-current', 'poultry-prophet-shell-old-3']);
});

test('an unknown open page defers cache retirement until only the current page remains', async () => {
  const stores = new Map([
    ['poultry-prophet-shell-old-1', new Map()],
    ['poultry-prophet-shell-old-2', new Map()],
    ['poultry-prophet-shell-old-3', new Map()],
  ]);
  const sw = worker('current', stores);
  sw.windowClients = [{ id: 'old-page' }, { id: 'current-page' }];
  await sw.lifecycle('install');
  await sw.lifecycle('activate');
  await sw.message({ type: 'RETIRE_OLD_SHELL_CACHES', version: 'current' }, { id: 'current-page' });
  assert.equal(stores.has('poultry-prophet-shell-old-1'), true);
  sw.windowClients = [{ id: 'current-page' }];
  await sw.message({ type: 'RETIRE_OLD_SHELL_CACHES', version: 'old-1' }, { id: 'current-page' });
  assert.equal(stores.has('poultry-prophet-shell-old-1'), true, 'a stale page cannot request retirement');
  await sw.message({ type: 'RETIRE_OLD_SHELL_CACHES', version: 'current' }, { id: 'current-page' });
  assert.deepEqual([...stores.keys()].sort(), ['poultry-prophet-shell-current', 'poultry-prophet-shell-old-3']);
});

test('an incompletely prepared update preserves all prior shell caches', async () => {
  const stores = new Map([
    ['poultry-prophet-shell-old-1', new Map()],
    ['poultry-prophet-shell-old-2', new Map()],
    ['poultry-prophet-shell-old-3', new Map()],
  ]);
  const sw = worker('current', stores);
  sw.failedPaths.add('/tasks');
  await sw.lifecycle('install');
  await sw.lifecycle('activate');
  assert.equal(stores.has('poultry-prophet-shell-old-1'), true);
  assert.equal(stores.has('poultry-prophet-shell-old-2'), true);
});

test('cache retirement preserves a newer waiting worker and the latest previous version', async () => {
  const stores = new Map([
    ['poultry-prophet-shell-old-1', new Map()],
    ['poultry-prophet-shell-old-2', new Map()],
  ]);
  const sw = worker('current', stores);
  await sw.lifecycle('install');
  stores.set('poultry-prophet-shell-next', new Map());
  sw.registration.waiting = { scriptURL: `${origin}/sw.js?version=next` };
  await sw.lifecycle('activate');
  assert.deepEqual([...stores.keys()].sort(), ['poultry-prophet-shell-current', 'poultry-prophet-shell-next', 'poultry-prophet-shell-old-2']);
});

test('a new deployment cannot read an older deployment cache before activation', async () => {
  const stores = new Map();
  const old = worker('build-one', stores);
  old.body = 'old deployment';
  await old.request('/dashboard?_rsc=one');
  const current = worker('build-two', stores);
  current.online = false;
  await assert.rejects(current.request('/dashboard?_rsc=one'), /Network unavailable/);
});

test('a failed network response is returned without replacing the last cached route', async () => {
  const sw = worker();
  sw.body = 'last good'; await sw.request('/dashboard?_rsc=abc');
  sw.status = 500; sw.body = 'server error';
  const errorResponse = await sw.request('/dashboard?_rsc=abc');
  assert.equal(errorResponse.status, 500);
  assert.equal(await errorResponse.text(), 'server error');
  sw.online = false;
  assert.equal(await (await sw.request('/dashboard?_rsc=abc')).text(), 'last good');
});

test('API, cross-origin, and non-GET requests bypass the worker', async () => {
  const sw = worker();
  assert.equal(await sw.request('/api/backend/batches'), undefined);
  assert.equal(await sw.request('/api'), undefined);
  assert.equal(await sw.request('https://other.example/image.png'), undefined);
  assert.equal(await sw.request('/dashboard', { method: 'POST' }), undefined);
});


test('ordinary development disables only its own worker and preserves deployment caches', async () => {
  const unregistered = [];
  const deleted = [];
  const makeRegistration = (scope, scriptURL, name) => ({ scope, active: { scriptURL }, unregister: async () => { unregistered.push(name); } });
  registration('development', {
    environment: 'development',
    registrations: [
      makeRegistration(`${origin}/`, `${origin}/sw.js?version=previous`, 'farm'),
      makeRegistration(`${origin}/other/`, `${origin}/other/sw.js`, 'other'),
    ],
    cacheApi: { keys: async () => ['poultry-prophet-shell-old', 'other-app'], delete: async name => { deleted.push(name); } },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(unregistered, ['farm']);
  assert.deepEqual(deleted, [], 'an older open farm tab may still need its cached assets');
});

test('first install asks for an online refresh while the current page is uncontrolled', async () => {
  const notifications = [];
  registration('first-install', { controller: null, notifications });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(notifications.length, 1, 'an uncontrolled page must not silently look prepared');
  assert.equal(notifications[0][0], 'status.offlineRefreshRequired');
  assert.equal(notifications[0][1].description, 'status.offlineRefreshHint');
  assert.equal(notifications[0][1].position, 'bottom-center', 'persistent setup notice must not cover the mobile header');
  assert.equal(notifications[0][1].closeButton, true, 'the user can dismiss the notice');
  assert.equal(notifications[0][1].duration, 8_000, 'setup guidance must not float over content indefinitely');
  assert.equal(notifications[0][1].style.pointerEvents, 'none', 'informational text must not intercept form or navigation taps');
});
test('an already controlled page is not asked to reload when its update waits', async () => {
  const notifications = [];
  registration('next-install', { controller: { scriptURL: `${origin}/sw.js?version=previous` }, notifications });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(notifications.length, 0);
});

test('the app warns online when its current deployment could not prepare every remembered page', async () => {
  const notifications = [];
  const cacheApi = { open: async () => ({ match: async () => new Response(JSON.stringify({ complete: false })) }) };
  registration('incomplete', { cacheApi, notifications });
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(notifications.some(([message]) => message === 'status.offlinePagesIncomplete'), true);
});
