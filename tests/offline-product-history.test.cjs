/* eslint-disable @typescript-eslint/no-require-imports -- Exercise the real history projection in isolation. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const { loadOperations, ApiError } = require('./helpers/load-operations.cjs');

function loadHistory() {
  const path = 'lib/offline-product-history.ts';
  assert.ok(fs.existsSync(path), 'offline product history projection must exist');
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  vm.runInNewContext(code, { exports, Date, Number, Map, Set, JSON });
  return exports;
}

const scope = { userId: 1, farmId: 2, role: 'HANDLER' };
const filters = { page: 0, size: 10, batchId: 4 };
const basePage = { items: [], page: 0, size: 10, totalItems: 0, totalPages: 0, hasPrevious: false, hasNext: false, historySource: 'live' };
const operation = (id, changes = {}) => ({ operationId: id, entityType: 'FARM_INPUT', userId: 1, farmId: 2, batchId: 4,
  sequence: 1, status: 'PENDING', occurredAt: '2026-11-29T01:00:00Z', queuedAt: '2026-11-29T01:00:00Z',
  payload: { operationId: id, productType: 'MEDICINE', brandName: 'Fixture medicine', quantity: 2, unit: 'vial' }, ...changes });

test('pending product uses stay separate from confirmed counts and respect account and filters', () => {
  const { projectProductHistory } = loadHistory();
  const result = projectProductHistory(basePage, [
    operation('one'), operation('other-user', { userId: 3 }), operation('other-farm', { farmId: 8 }),
    operation('other-batch', { batchId: 5 }), operation('archived', { status: 'ARCHIVED' }),
    operation('rejected', { sequence: 2, status: 'REJECTED' }),
  ], scope, filters);
  assert.equal(result.totalItems, 0, 'unconfirmed records must not inflate the server count');
  assert.deepEqual(Array.from(result.pendingItems, value => value.operationId).sort(), ['one', 'rejected']);
  assert.equal(result.pendingItems.find(value => value.operationId === 'rejected').syncStatus, 'REJECTED');
  assert.equal(result.pendingItems.find(value => value.operationId === 'one').quantity, 2);
  assert.equal(result.pendingItems.find(value => value.operationId === 'one').calculatedCost, null);
  assert.equal(projectProductHistory(basePage, [operation('one')], scope, { ...filters, productType: 'FEED' }).pendingItems.length, 0);
  assert.equal(projectProductHistory(basePage, [operation('one')], scope, { ...filters, farmWide: true }).pendingItems.length, 0);
});

test('a server record with the same operation remains visible once while its acknowledgment is pending', () => {
  const { projectProductHistory } = loadHistory();
  const confirmed = { id: 20, farmId: 2, batchId: 4, recordedAt: '2026-11-29T01:00:00Z', productType: 'MEDICINE', brandName: 'Fixture medicine', operationId: 'one' };
  const result = projectProductHistory({ ...basePage, items: [confirmed], totalItems: 1, totalPages: 1 }, [operation('one', { status: 'RETRY_WAIT' })], scope, filters);
  assert.equal(result.pendingItems.length, 0);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].id, 20);
  assert.equal(result.items[0].syncStatus, 'RETRY_WAIT');
  assert.equal(result.totalItems, 1);
});

test('offline bootstrap history is scoped, filtered and identified as a partial recent snapshot', () => {
  const { offlineProductPage } = loadHistory();
  const bootstrap = { userId: 1, farmId: 2, role: 'HANDLER', inputs: { '4': [
    { id: 11, batchId: 4, productType: 'MEDICINE', recordedAt: '2026-11-28T01:00:00Z' },
    { id: 12, batchId: 4, productType: 'FEED', recordedAt: '2026-11-29T01:00:00Z' },
  ] } };
  const result = offlineProductPage(bootstrap, scope, { ...filters, productType: 'MEDICINE' });
  assert.equal(result.historySource, 'recent');
  assert.deepEqual(Array.from(result.items, value => value.id), [11]);
  assert.equal(offlineProductPage(bootstrap, { ...scope, role: 'MANAGER' }, filters).historySource, 'unavailable');
  assert.equal(offlineProductPage(bootstrap, { ...scope, userId: 3 }, filters).historySource, 'unavailable');
  assert.equal(offlineProductPage(bootstrap, scope, { ...filters, batchId: 99 }).historySource, 'unavailable');
  assert.equal(offlineProductPage(bootstrap, scope, { ...filters, batchId: undefined, farmWide: true }).historySource, 'unavailable');
});

test('history falls back on connection errors but never on forbidden access', async () => {
  let bootstrapReads = 0;
  const offlineDb = { getOfflineBootstrap: async () => { bootstrapReads++; return { userId: 1, farmId: 2, role: 'MANAGER', inputs: { '4': [] } }; } };
  const offlineHistory = loadHistory();
  const queryKeys = { qk: { farmInputPage: value => ['farm-inputs', 'page', value] } };
  const unavailable = loadOperations({ pageInput: async () => { throw new ApiError('offline', 0); }, offlineDb, offlineHistory, queryKeys });
  const cached = await unavailable.hooks.useFarmInputPage(filters).queryFn();
  assert.equal(cached.historySource, 'recent');
  assert.equal(bootstrapReads, 1);
  const forbidden = loadOperations({ pageInput: async () => { throw new ApiError('forbidden', 403); }, offlineDb, offlineHistory, queryKeys });
  await assert.rejects(forbidden.hooks.useFarmInputPage(filters).queryFn(), error => error.status === 403);
  assert.equal(bootstrapReads, 1, 'permission errors must not disclose cached history');
});
