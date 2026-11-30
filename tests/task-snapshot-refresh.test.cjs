/* eslint-disable @typescript-eslint/no-require-imports */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const vm = require('node:vm');

function load(mocks) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('lib/task-snapshot-refresh.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, { exports, require: name => mocks[name], Date });
  return exports;
}

test('refresh saves the authoritative task working set only for the same session', async () => {
  let scope = 'session-a', saved = [];
  let resolve;
  const refresh = load({ '@/lib/api': { taskApi: { offline: () => new Promise(r => { resolve = r; }) } },
    '@/lib/auth-storage': { getSessionScope: () => scope, getStoredUser: () => ({ userId: 12, farmId: 34 }) },
    '@/lib/offline-db': { saveOfflineTaskSnapshot: async (...args) => { saved.push(args); } } });
  const pending = refresh.refreshOfflineTasks(12, 34);
  resolve([{ id: 8, status: 'TODO' }]); await pending;
  assert.equal(saved.length, 1); assert.deepEqual(saved[0].slice(0, 3), [12, 34, [{ id: 8, status: 'TODO' }]]);
  const stale = refresh.refreshOfflineTasks(12, 34); scope = 'session-b'; resolve([]); await stale;
  assert.equal(saved.length, 1);
});

test('a failed task refresh preserves the existing offline snapshot', async () => {
  let writes = 0;
  const refresh = load({ '@/lib/api': { taskApi: { offline: async () => { throw Error('offline'); } } },
    '@/lib/auth-storage': { getSessionScope: () => 'session', getStoredUser: () => ({ userId: 12, farmId: 34 }) },
    '@/lib/offline-db': { saveOfflineTaskSnapshot: async () => { writes++; } } });
  await assert.rejects(refresh.refreshOfflineTasks(12, 34), /offline/);
  assert.equal(writes, 0);
});

test('a stale user from another session cannot save tasks into the old account', async () => {
  let reads = 0;
  const refresh = load({ '@/lib/api': { taskApi: { offline: async () => { reads++; return []; } } },
    '@/lib/auth-storage': { getSessionScope: () => 'new-session', getStoredUser: () => ({ userId: 99, farmId: 34 }) },
    '@/lib/offline-db': { saveOfflineTaskSnapshot: async () => { throw Error('wrong scope'); } } });
  await refresh.refreshOfflineTasks(12, 34);
  assert.equal(reads, 0);
});
