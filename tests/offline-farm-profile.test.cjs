/* eslint-disable @typescript-eslint/no-require-imports -- Test the real hook with isolated adapters. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function hook({ current, cached, eligible }) {
  const writes = [];
  const mocks = {
    '@tanstack/react-query': { useQuery: options => options },
    '@/lib/api': { farmApi: { current } },
    '@/lib/query-keys': { qk: { farm: ['farm'] } },
    '@/lib/auth-context': { useAuth: () => ({ user: { userId: 7, farmId: 4 } }) },
    '@/lib/api-client': { shouldUseOfflineSnapshot: eligible },
    '@/lib/offline-db': { getFarmProfileSnapshot: async (user, farm) => { assert.equal(user, 7); assert.equal(farm, 4); return cached; }, saveFarmProfileSnapshot: async (...args) => writes.push(args) },
  };
  const exports = {};
  const source = ts.transpileModule(fs.readFileSync('hooks/use-farm.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  vm.runInNewContext(source, { exports, require: name => { if (!mocks[name]) throw Error(name); return mocks[name]; } });
  return { query: exports.useFarm(), writes };
}

test('offline farm profile fallback is scoped and never hides permission errors', async () => {
  const profile = { id: 4, name: 'Farm', location: null, description: null };
  const offline = hook({ current: async () => { throw Error('offline'); }, cached: profile, eligible: () => true });
  assert.equal(await offline.query.queryFn(), profile);
  assert.deepEqual(Array.from(offline.query.queryKey), ['farm', 7, 4]);
  const denied = hook({ current: async () => { throw Error('forbidden'); }, cached: profile, eligible: () => false });
  await assert.rejects(denied.query.queryFn(), /forbidden/);
});

test('online farm reads only save a profile for the matching farm', async () => {
  const profile = { id: 4, name: 'Farm' };
  const valid = hook({ current: async () => profile, eligible: () => false });
  assert.equal(await valid.query.queryFn(), profile);
  assert.deepEqual(valid.writes[0], [7, 4, profile]);
  const mismatch = hook({ current: async () => ({ id: 5 }), eligible: () => false });
  await mismatch.query.queryFn();
  assert.equal(mismatch.writes.length, 0);
});

test('an unprepared offline farm is described as not saved, while a cached name takes priority', () => {
  const exports = {};
  const source = ts.transpileModule(fs.readFileSync('lib/farm-display.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  vm.runInNewContext(source, { exports });
  assert.equal(exports.getFarmDisplayName({ farmId: 4, isError: true, offline: true, offlineLabel: 'No offline copy' }), 'No offline copy');
  assert.equal(exports.getFarmDisplayName({ farmId: 4, offline: true, farm: { id: 4, name: 'Farm' } }), 'Farm');
  assert.equal(exports.getFarmDisplayName({ farmId: 4, isError: true }), 'Farm unavailable');
});
