/* eslint-disable @typescript-eslint/no-require-imports -- Test the client module with browser and auth doubles. */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const ts = require('typescript');

function fixture(options = {}) {
  const events = []; const scope = JSON.stringify(['session', 7, 12]);
  const registration = options.unsupported ? {} : { sync: { register: async tag => events.push(['register', tag]) } };
  const mocks = {
    './api-client': { withAuthLock: async fn => { events.push(['lock']); return fn(); } },
    './auth-storage': { getSessionScope: () => options.changed ? 'different' : scope, isAuthRequired: () => false, isRefreshUncertain: () => false },
    './offline-db': { setBackgroundSession: async value => events.push(['marker', value]) },
  };
  const exports = {};
  const source = ts.transpileModule(fs.readFileSync('lib/background-registration.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  vm.runInNewContext(source, { exports, require: name => mocks[name], navigator: { serviceWorker: { ready: Promise.resolve(registration) }, locks: { request() {} } }, setTimeout });
  return { run: () => exports.registerBackgroundSync(scope), events };
}

test('background registration persists the account scope before registering', async () => {
  const f = fixture(); assert.equal(await f.run(), true);
  assert.deepEqual(JSON.parse(JSON.stringify(f.events)), [['lock'], ['marker', { sessionId: 'session', userId: 7, farmId: 12 }], ['register', 'poultry-prophet-outbox-v1']]);
});

test('background registration does not enable a changed or unsupported session', async () => {
  const changed = fixture({ changed: true }); assert.equal(await changed.run(), false); assert.deepEqual(changed.events, [['lock']]);
  const unsupported = fixture({ unsupported: true }); assert.equal(await unsupported.run(), false); assert.deepEqual(unsupported.events, []);
});
