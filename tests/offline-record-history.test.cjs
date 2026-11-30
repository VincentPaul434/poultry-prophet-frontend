/* eslint-disable @typescript-eslint/no-require-imports -- Isolated hook harness. */
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('node:fs'); const vm = require('node:vm'); const ts = require('typescript');
test('measurements use the last saved batch overview when offline', async () => {
  const exports = {}; const rows = [{ id: 9, temperatureC: 31 }];
  const mocks = {
    '@tanstack/react-query': { useQuery: value => value, useMutation: () => ({}), useQueryClient: () => ({}) },
    '@/lib/api': { recordApi: { recent: async () => { throw new Error('offline'); } } },
    '@/lib/api-client': { shouldUseOfflineSnapshot: () => true },
    '@/lib/auth-context': { useAuth: () => ({ user: { userId: 7, farmId: 12 } }) },
    '@/lib/offline-db': { getBatchOverviewSnapshot: async (u, f, b) => { assert.deepEqual([u, f, b], [7, 12, 4]); return { recentRecords: rows }; } },
    '@/lib/query-keys': { qk: { batches: { records: () => ['records'] } } },
    '@/lib/offline-sync-provider': {}, '@/lib/uuid': {}, '@/lib/format': {},
  };
  const source = ts.transpileModule(fs.readFileSync('hooks/use-records.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  vm.runInNewContext(source, { exports, require: name => mocks[name] });
  const query = exports.useRecords(4, 14); assert.equal(query.networkMode, 'always'); assert.deepEqual(await query.queryFn(), rows);
});
