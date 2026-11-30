/* eslint-disable @typescript-eslint/no-require-imports -- This Node test loads the CommonJS-transpiled client in an isolated VM. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017, esModuleInterop: true } }).outputText, filename);
const axios = require('axios');
const data = new Map();
global.window = { localStorage: { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) }, location: { pathname: '/dashboard', href: '' } };
const storage = require('../lib/auth-storage.ts');
const authLock = require('../lib/auth-lock.ts');
const offlineDb = require('../lib/offline-db.ts');
offlineDb.getBackgroundSession = async () => null;
offlineDb.setBackgroundSession = async () => {};
const realLock = authLock.withIndexedDbAuthLock;
let useRealLock = false;
authLock.withIndexedDbAuthLock = (operation) => useRealLock ? realLock(operation) : operation();
const { apiClient, refreshAccessToken, logoutIfCurrent, logoutWithBackgroundFence, shouldUseOfflineSnapshot } = require('../lib/api-client.ts');
const user = (id, farm, token) => ({ userId: id, farmId: farm, email: 'a@example.test', fullName: 'Test', role: 'MANAGER', token, refreshToken: `refresh-${token}`, refreshTokenExpiresAt: '2099-01-01' });
Object.defineProperty(global, 'navigator', { configurable: true, value: { locks: { request: async (_name, fn) => fn() } } });

test('a second tab waits for an active refresh before deciding whether sign-in is required', async () => {
  data.clear();
  storage.saveSession(user(1, 1, 'initial'));
  storage.markRefreshUncertain(); // Another tab owns the lock and is rotating the cookie.
  const oldLock = navigator.locks.request;
  const oldPost = axios.post;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let lockRequests = 0;
  let posts = 0;
  navigator.locks.request = async (_name, fn) => { lockRequests++; await gate; return fn(); };
  axios.post = async () => { posts++; return { data: user(1, 1, 'second-tab-token') }; };
  try {
    const pending = refreshAccessToken();
    await Promise.resolve();
    assert.equal(lockRequests, 1, 'the second tab must wait for the existing credential lock');
    assert.equal(storage.isAuthRequired(), false);
    storage.saveSession(user(1, 1, 'first-tab-token'), true); // The first tab finishes successfully.
    release();
    assert.equal(await pending, 'second-tab-token');
    assert.equal(posts, 1);
    assert.equal(storage.isAuthRequired(), false);
  } finally {
    release();
    navigator.locks.request = oldLock;
    axios.post = oldPost;
  }
});

test('a delayed logout never revokes a later signed-in session', async () => {
  data.clear();
  storage.saveSession(user(1, 1, 'old'));
  storage.clearSession();
  const revision = storage.getAuthRevision();
  let enter;
  const gate = new Promise(resolve => { enter = resolve; });
  const oldRequest = navigator.locks.request;
  navigator.locks.request = async (_name, fn) => { await gate; return fn(); };
  let calls = 0;
  try {
    const logout = logoutIfCurrent(revision, async () => { calls++; });
    storage.saveSession(user(2, 2, 'new'));
    enter();
    await logout;
    assert.equal(calls, 0);
    assert.equal(storage.getToken(), 'new');
  } finally { navigator.locks.request = oldRequest; }
});

test('sign-out fences the background session before clearing credentials or revoking the cookie', async () => {
  data.clear(); storage.saveSession(user(1, 1, 'old'));
  const db = require('../lib/offline-db.ts'); const old = db.setBackgroundSession;
  const calls = [];
  db.setBackgroundSession = async value => { assert.equal(value, null); calls.push('fence'); };
  try {
    await logoutWithBackgroundFence(storage.getSessionScope(), () => { calls.push('clear'); storage.clearSession(); }, async () => { calls.push('revoke'); });
    assert.deepEqual(calls, ['fence', 'clear', 'revoke']);
  } finally { db.setBackgroundSession = old; }
});

test('sign-out never proceeds if the device cannot persist the background fence', async () => {
  data.clear(); storage.saveSession(user(1, 1, 'old'));
  const db = require('../lib/offline-db.ts'); const old = db.setBackgroundSession;
  let cleared = false, revoked = false;
  db.setBackgroundSession = async () => { throw new Error('storage failed'); };
  try {
    await assert.rejects(logoutWithBackgroundFence(storage.getSessionScope(), () => { cleared = true; }, async () => { revoked = true; }), /storage failed/);
    assert.equal(cleared, false); assert.equal(revoked, false); assert.ok(storage.getSessionScope());
  } finally { db.setBackgroundSession = old; }
});

test('offline sign-out cannot be undone by an in-flight background registration', async () => {
  data.clear(); storage.saveSession(user(1, 1, 'old'));
  const oldSet = offlineDb.setBackgroundSession, oldRequest = navigator.locks.request, oldWorker = navigator.serviceWorker;
  let releaseWrite, enteredWrite, marker = null, lock = Promise.resolve(), cleared = false;
  const gate = new Promise(resolve => { releaseWrite = resolve; });
  const entered = new Promise(resolve => { enteredWrite = resolve; });
  offlineDb.setBackgroundSession = async value => { if (value) { enteredWrite(); await gate; } marker = value; };
  navigator.locks.request = (_name, action) => { const run = lock.then(action); lock = run.catch(() => {}); return run; };
  navigator.serviceWorker = { ready: Promise.resolve({ sync: { register: async () => {} } }) };
  try {
    const scope = storage.getSessionScope();
    const registration = require('../lib/background-registration.ts').registerBackgroundSync(scope);
    await entered;
    const logout = logoutWithBackgroundFence(scope, () => { cleared = true; storage.clearSession(); }, async () => { throw new Error('offline'); }).catch(() => {});
    await new Promise(resolve => setTimeout(resolve, 10));
    releaseWrite();
    await Promise.all([registration, logout]);
    assert.equal(cleared, true);
    assert.equal(storage.getSessionScope(), null);
    assert.equal(marker, null, 'a completed sign-out must leave the worker fenced even if revocation was offline');
  } finally { releaseWrite(); offlineDb.setBackgroundSession = oldSet; navigator.locks.request = oldRequest; navigator.serviceWorker = oldWorker; }
});

test('session storage contains no access or refresh credentials, and legacy secrets are purged', () => {
  data.clear();
  data.set('pp_auth_token', 'legacy-access');
  data.set('pp_auth_refresh_token', 'legacy-refresh');
  storage.saveSession(user(1, 1, 'private-access'));
  const values = JSON.stringify([...data.entries()]);
  assert.doesNotMatch(values, /private-access|refresh-private-access|legacy-access|legacy-refresh/);
  assert.equal(storage.getToken(), 'private-access');
});

test('session hydration waits for a reachable backend before rotating the refresh cookie', async () => {
  data.clear();
  storage.saveSession(user(1, 1, 'original'));
  const persisted = new Map(data);
  storage.clearSession();
  for (const [key, value] of persisted) data.set(key, value);
  const scope = storage.getSessionScope();
  assert.ok(scope);
  assert.equal(storage.getToken(), null);

  const originalFetch = global.fetch;
  const originalPost = axios.post;
  const originalSetBackground = offlineDb.setBackgroundSession;
  const originalOnline = navigator.onLine;
  const calls = [];
  let connectivity = 'unreachable';
  navigator.onLine = true;
  global.fetch = async (url, options) => {
    assert.equal(url, '/api/backend/health');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.credentials, 'omit');
    calls.push('health');
    if (connectivity === 'unreachable') throw new TypeError('Network temporarily unavailable');
    if (connectivity === 'disconnecting') navigator.onLine = false;
    return { ok: true };
  };
  offlineDb.setBackgroundSession = async () => { calls.push('fence'); };
  axios.post = async () => {
    calls.push('refresh');
    if (connectivity !== 'reachable') throw new axios.AxiosError('Network temporarily unavailable');
    assert.equal(storage.isRefreshUncertain(), true);
    return { data: user(1, 1, 'renewed') };
  };

  try {
    assert.equal(await refreshAccessToken(), null);
    assert.deepEqual(calls, ['health']);
    assert.equal(storage.isAuthRequired(), false);
    assert.equal(storage.isRefreshUncertain(), false);
    assert.equal(storage.getSessionScope(), scope);

    connectivity = 'disconnecting';
    assert.equal(await refreshAccessToken(), null);
    assert.deepEqual(calls, ['health', 'health']);
    assert.equal(storage.isAuthRequired(), false);
    assert.equal(storage.isRefreshUncertain(), false);

    connectivity = 'reachable';
    navigator.onLine = true;
    assert.equal(await refreshAccessToken(), 'renewed');
    assert.deepEqual(calls, ['health', 'health', 'health', 'fence', 'refresh']);
    assert.equal(storage.isRefreshUncertain(), false);
    assert.equal(storage.getSessionScope(), scope);
  } finally {
    global.fetch = originalFetch;
    navigator.onLine = originalOnline;
    axios.post = originalPost;
    offlineDb.setBackgroundSession = originalSetBackground;
  }
});

test('an ambiguous refresh failure does not reuse a possibly rotated cookie', async () => {
  data.clear();
  storage.saveSession(user(1, 1, 'original'));
  const originalPost = axios.post;
  let calls = 0;
  axios.post = async () => { calls++; throw new axios.AxiosError('timeout'); };
  try {
    assert.equal(await refreshAccessToken(), null);
    assert.equal(storage.isAuthRequired(), true, 'an ambiguous response must require sign-in immediately');
    assert.equal(await refreshAccessToken(), null);
    assert.equal(calls, 1);
    assert.ok(storage.getStoredUser());
  } finally { axios.post = originalPost; }
});

test('refresh fences background delivery before the rotating request', async () => {
  data.clear(); storage.saveSession(user(1, 1, 'original'));
  const oldPost = axios.post, oldGet = offlineDb.getBackgroundSession, oldSet = offlineDb.setBackgroundSession;
  const sessionId = JSON.parse(data.get('pp_auth_session')).sessionId;
  let scope = { sessionId, userId: 1, farmId: 1 }; const calls = [];
  offlineDb.getBackgroundSession = async () => scope;
  offlineDb.setBackgroundSession = async value => { calls.push(value ? 'enable' : 'fence'); scope = value; };
  axios.post = async () => { calls.push('refresh'); assert.equal(scope, null); return { data: user(1, 1, 'renewed') }; };
  try {
    assert.equal(await refreshAccessToken(), 'renewed');
    assert.deepEqual(calls, ['fence', 'refresh', 'enable']);
  } finally { axios.post = oldPost; offlineDb.getBackgroundSession = oldGet; offlineDb.setBackgroundSession = oldSet; }
});

test('a confirmed not-started refresh can be retried after the backend becomes ready', async () => {
  data.clear();
  storage.saveSession(user(1, 1, 'original'));
  const originalPost = axios.post;
  let calls = 0;
  axios.post = async () => {
    calls++;
    if (calls === 1) throw new axios.AxiosError('Backend unavailable', 'ERR_BAD_RESPONSE', {}, undefined,
      { status: 503, data: {}, headers: { 'x-pp-refresh-not-started': '1' }, config: {} });
    return { data: user(1, 1, 'renewed') };
  };
  try {
    assert.equal(await refreshAccessToken(), null);
    assert.equal(storage.isRefreshUncertain(), false);
    assert.equal(storage.isAuthRequired(), false);
    assert.equal(await refreshAccessToken(), 'renewed');
    assert.equal(calls, 2);
  } finally { axios.post = originalPost; }
});

test('a late not-started response cannot clear a newer session uncertainty marker', async () => {
  data.clear();
  storage.saveSession(user(1, 1, 'original'));
  const originalPost = axios.post;
  let rejectRefresh;
  let started;
  const sent = new Promise(resolve => { started = resolve; });
  axios.post = async () => { started(); return new Promise((_resolve, reject) => { rejectRefresh = reject; }); };
  try {
    const pending = refreshAccessToken();
    await sent;
    storage.saveSession(user(2, 2, 'new-session'));
    storage.markRefreshUncertain();
    rejectRefresh(new axios.AxiosError('Backend unavailable', 'ERR_BAD_RESPONSE', {}, undefined,
      { status: 503, data: {}, headers: { 'x-pp-refresh-not-started': '1' }, config: {} }));
    assert.equal(await pending, null);
    assert.equal(storage.isRefreshUncertain(), true);
    assert.equal(storage.getStoredUser().userId, 2);
  } finally { axios.post = originalPost; }
});

test('rotation intent is recorded before the request and cleared after success', async () => {
  data.clear();
  storage.saveSession(user(1, 1, 'original'));
  const originalPost = axios.post;
  axios.post = async () => {
    assert.equal(storage.isRefreshUncertain(), true);
    return { data: user(1, 1, 'renewed') };
  };
  try {
    assert.equal(await refreshAccessToken(), 'renewed');
    assert.equal(storage.isRefreshUncertain(), false);
  } finally { axios.post = originalPost; }
});

test('refresh fails closed when IndexedDB coordination is unavailable', async () => {
  data.clear();
  storage.saveSession(user(1, 1, 'original'));
  const locks = navigator.locks;
  const originalPost = axios.post;
  let calls = 0;
  navigator.locks = undefined;
  useRealLock = true;
  axios.post = async () => { calls++; };
  try { assert.equal(await refreshAccessToken(), null); assert.equal(calls, 0); }
  finally { navigator.locks = locks; useRealLock = false; axios.post = originalPost; }
});

test('refresh recovers an abandoned lease when Web Locks prove the tab is gone', async () => {
  data.clear();
  storage.saveSession(user(1, 1, 'original'));
  const originalLock = authLock.withIndexedDbAuthLock;
  const originalReset = authLock.resetAbandonedLease;
  const originalLocks = navigator.locks;
  const originalPost = axios.post;
  let lockCalls = 0;
  let resetCalls = 0;
  authLock.withIndexedDbAuthLock = async operation => {
    if (lockCalls++ === 0) throw new authLock.AuthLockError('abandoned');
    return operation();
  };
  authLock.resetAbandonedLease = async () => { resetCalls++; return true; };
  navigator.locks = {
    request: async (_name, options, callback) => {
      const fn = typeof options === 'function' ? options : callback;
      return fn(typeof options === 'function' ? undefined : { name: 'poultry-prophet-auth-refresh' });
    },
  };
  axios.post = async () => ({ data: user(1, 1, 'recovered') });
  try {
    assert.equal(await refreshAccessToken(), 'recovered');
    assert.equal(resetCalls, 1);
    assert.equal(storage.isAuthRequired(), false);
  } finally {
    authLock.withIndexedDbAuthLock = originalLock;
    authLock.resetAbandonedLease = originalReset;
    navigator.locks = originalLocks;
    axios.post = originalPost;
  }
});

test('refresh recovery proceeds if another tab already reset the abandoned lease', async () => {
  data.clear(); storage.saveSession(user(1, 1, 'original'));
  const oldLock = authLock.withIndexedDbAuthLock, oldReset = authLock.resetAbandonedLease;
  const oldLocks = navigator.locks, oldPost = axios.post;
  let calls = 0;
  authLock.withIndexedDbAuthLock = async operation => {
    if (calls++ === 0) throw new authLock.AuthLockError('abandoned');
    return operation();
  };
  authLock.resetAbandonedLease = async () => false;
  navigator.locks = { request: async (_name, options, callback) =>
    (typeof options === 'function' ? options : callback)({ name: 'poultry-prophet-auth-refresh' }) };
  axios.post = async () => ({ data: user(1, 1, 'recovered') });
  try {
    assert.equal(await refreshAccessToken(), 'recovered');
    assert.equal(storage.isAuthRequired(), false);
  } finally {
    authLock.withIndexedDbAuthLock = oldLock; authLock.resetAbandonedLease = oldReset;
    navigator.locks = oldLocks; axios.post = oldPost;
  }
});

test('automatic lease recovery never retries an uncertain refresh cookie', async () => {
  data.clear();
  storage.saveSession(user(1, 1, 'original'));
  storage.markRefreshUncertain();
  const originalLock = authLock.withIndexedDbAuthLock;
  const originalReset = authLock.resetAbandonedLease;
  const originalLocks = navigator.locks;
  const originalPost = axios.post;
  let locks = 0;
  let posts = 0;
  authLock.withIndexedDbAuthLock = async operation => {
    if (locks++ === 0) throw new authLock.AuthLockError('abandoned');
    return operation();
  };
  authLock.resetAbandonedLease = async () => true;
  navigator.locks = { request: async (_name, options, callback) =>
    (typeof options === 'function' ? options : callback)(typeof options === 'function' ? undefined : { name: 'poultry-prophet-auth-refresh' }) };
  axios.post = async () => { posts++; throw new Error('uncertain cookie was reused'); };
  try {
    assert.equal(await refreshAccessToken(), null);
    assert.equal(posts, 0);
    assert.equal(storage.isAuthRequired(), true);
    assert.ok(storage.getStoredUser(), 'offline identity remains available');
  } finally {
    authLock.withIndexedDbAuthLock = originalLock;
    authLock.resetAbandonedLease = originalReset;
    navigator.locks = originalLocks;
    axios.post = originalPost;
  }
});

test('an abandoned lease without Web Locks requires guarded recovery', async () => {
  data.clear();
  storage.saveSession(user(1, 1, 'original'));
  const originalLock = authLock.withIndexedDbAuthLock;
  const originalLocks = navigator.locks;
  authLock.withIndexedDbAuthLock = async () => { throw new authLock.AuthLockError('abandoned'); };
  navigator.locks = undefined;
  try {
    assert.equal(await refreshAccessToken(), null);
    assert.equal(storage.isAuthRequired(), true);
  } finally {
    authLock.withIndexedDbAuthLock = originalLock;
    navigator.locks = originalLocks;
  }
});

function unauthorized(config) {
  return new axios.AxiosError('Unauthorized', 'ERR_BAD_REQUEST', config, undefined, { status: 401, data: {}, headers: {}, config });
}

test('an orphaned uncertain refresh requires sign-in without replaying the cookie', async () => {
  data.clear();
  storage.saveSession(user(1, 1, 'original'));
  const scope = storage.getSessionScope();
  storage.markRefreshUncertain();
  const originalLock = authLock.withIndexedDbAuthLock;
  const originalPost = axios.post;
  const originalLocks = navigator.locks;
  let refreshCalls = 0;
  authLock.withIndexedDbAuthLock = async () => { throw new authLock.AuthLockError('abandoned'); };
  navigator.locks = { request: async (_name, options, callback) =>
    typeof options === 'function' ? options() : callback(null) };
  axios.post = async () => { refreshCalls++; };
  apiClient.defaults.adapter = async config => { throw unauthorized(config); };
  try {
    const error = await apiClient.post('/sync/v2/operations', {}).catch(failure => failure);
    assert.equal(error.status, 401);
    assert.equal(storage.isAuthRequired(), true);
    assert.equal(storage.getSessionScope(), scope);
    assert.ok(storage.getStoredUser());
    assert.equal(refreshCalls, 0);
  } finally { authLock.withIndexedDbAuthLock = originalLock; navigator.locks = originalLocks; axios.post = originalPost; }
});

test('an unavailable lock does not treat another tab’s in-flight refresh as orphaned', async () => {
  data.clear();
  storage.saveSession(user(1, 1, 'original'));
  storage.markRefreshUncertain();
  const originalLock = authLock.withIndexedDbAuthLock;
  const originalPost = axios.post;
  let posts = 0;
  authLock.withIndexedDbAuthLock = async () => { throw new authLock.AuthLockError('unavailable'); };
  axios.post = async () => { posts++; };
  try {
    assert.equal(await refreshAccessToken(), null);
    assert.equal(storage.isAuthRequired(), false);
    assert.equal(storage.isRefreshUncertain(), true);
    assert.equal(posts, 0);
  } finally { authLock.withIndexedDbAuthLock = originalLock; axios.post = originalPost; }
});

test('an abandoned lock retains offline identity when guarded recovery is unavailable', async () => {
  data.clear();
  storage.saveSession(user(1, 1, 'original'));
  const originalLock = authLock.withIndexedDbAuthLock;
  const originalLocks = navigator.locks;
  authLock.withIndexedDbAuthLock = async () => { throw new authLock.AuthLockError('abandoned'); };
  navigator.locks = undefined;
  try {
    assert.equal(await refreshAccessToken(), null);
    assert.equal(storage.isAuthRequired(), true);
    assert.ok(storage.getStoredUser());
  } finally { authLock.withIndexedDbAuthLock = originalLock; navigator.locks = originalLocks; }
});

test('an old request is never retried using a different user or farm', async () => {
  for (const next of [user(2, 1, 'next'), user(1, 2, 'next'), user(1, 1, 'next')]) {
    data.clear();
    storage.saveSession(user(1, 1, 'original'));
    let release;
    let started;
    const sent = new Promise(resolve => { started = resolve; });
    let calls = 0;
    apiClient.defaults.adapter = async config => {
      calls++;
      if (calls > 1) throw unauthorized(config);
      started();
      await new Promise(resolve => { release = resolve; });
      throw unauthorized(config);
    };
    const request = apiClient.post('/sync/v2/operations', {}).catch(error => error);
    await sent;
    storage.saveSession(next);
    release();
    const error = await request;
    assert.equal(error.status, 401);
    assert.equal(calls, 1);
    assert.equal(storage.getToken(), 'next');
  }
});


test('a session change during refresh prevents the original request from being replayed', async () => {
  data.clear();
  storage.saveSession(user(1, 1, 'original'));
  let refreshStarted;
  let finishRefresh;
  const started = new Promise(resolve => { refreshStarted = resolve; });
  const originalPost = axios.post;
  axios.post = async () => {
    refreshStarted();
    await new Promise(resolve => { finishRefresh = resolve; });
    return { data: user(1, 1, 'renewed') };
  };
  let calls = 0;
  apiClient.defaults.adapter = async config => { calls++; throw unauthorized(config); };
  try {
    const request = apiClient.post('/sync/v2/operations', {}).catch(error => error);
    await started;
    storage.saveSession(user(2, 2, 'new-login'));
    finishRefresh();
    const error = await request;
    assert.equal(error.status, 401);
    assert.equal(calls, 1);
    assert.equal(storage.getToken(), 'new-login');
  } finally {
    axios.post = originalPost;
  }
});

test('a successful refresh may retry within the same session and farm', async () => {
  data.clear();
  storage.saveSession(user(1, 1, 'original'));
  const originalPost = axios.post;
  axios.post = async () => ({ data: user(1, 1, 'renewed') });
  const authorizations = [];
  apiClient.defaults.adapter = async config => {
    authorizations.push(config.headers.Authorization);
    if (authorizations.length === 1) throw unauthorized(config);
    return { status: 200, statusText: 'OK', data: { ok: true }, headers: {}, config };
  };
  try {
    const response = await apiClient.post('/sync/v2/operations', {});
    assert.deepEqual(authorizations, ['Bearer original', 'Bearer renewed']);
    assert.equal(response.data.ok, true);
  } finally {
    axios.post = originalPost;
  }
});

test('a rejected refresh retains the offline identity and requires reauthentication', async () => {
  data.clear();
  window.location.href = '';
  storage.saveSession(user(1, 1, 'original'));
  const originalPost = axios.post;
  axios.post = async () => { throw new axios.AxiosError('Unauthorized', 'ERR_BAD_REQUEST', undefined, undefined, { status: 401, data: {} }); };
  apiClient.defaults.adapter = async config => { throw unauthorized(config); };
  try {
    const error = await apiClient.get('/farm').catch(error => error);
    assert.equal(error.status, 401);
    assert.equal(storage.getToken(), null);
    assert.equal(storage.isAuthRequired(), true);
    assert.equal(storage.getStoredUser().userId, 1);
    assert.ok(storage.getSessionScope());
    assert.equal(window.location.href, '');
    assert.doesNotMatch(JSON.stringify([...data]), /original|refresh-original/);
    let calls = 0;
    apiClient.defaults.adapter = async () => { calls++; throw new Error('unexpected request'); };
    const offlineError = await apiClient.get('/batches').catch(error => error);
    assert.equal(offlineError.status, 401);
    assert.equal(shouldUseOfflineSnapshot(offlineError), true);
    assert.equal(calls, 0);
    storage.clearSession();
    assert.equal(storage.getStoredUser(), null);
    assert.equal(storage.getSessionScope(), null);
  } finally {
    axios.post = originalPost;
  }
});

test('a session-bound command cannot dispatch under an account changed before Axios interception', async () => {
  data.clear();storage.saveSession(user(1,1,'first-token'));
  const expected=storage.getSessionScope(); const adapter=apiClient.defaults.adapter;let sent=0;
  apiClient.defaults.adapter=async config=>{sent++;return {data:{},status:200,statusText:'OK',headers:{},config};};
  try {
    const pending=apiClient.post('/sync/v2/operations',{}, {_expectedSessionScope:expected});
    storage.saveSession(user(2,2,'second-token'));
    await assert.rejects(pending,error=>error.status===401);
    assert.equal(sent,0);assert.equal(storage.getToken(),'second-token');
  } finally {apiClient.defaults.adapter=adapter;}
});
