/* eslint-disable @typescript-eslint/no-require-imports */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, filename);
const { reconcileAcknowledgedCommands } = require('../lib/offline-reconciliation.ts');
const operation = (type, id, batchId, payload = {}) => ({ operationId: id, entityType: type, batchId, userId: 7, farmId: 12, payload });
const bootstrap = () => ({ userId: 7, farmId: 12, role: 'HANDLER', batches: [{ id: 4 }], dashboard: [], products: [], tasks: [{ id: 8, status: 'COMPLETED' }], vaccinationPlans: { 4: [] }, overviews: { 4: { batch: { id: 4 }, recentRecords: [] } }, events: { 4: [{ operationId: 'event' }] }, inputs: { 4: [{ operationId: 'input' }] } });
const result = id => ({ operationId: id, status: 'APPLIED', serverId: 9, serverTime: '2026-11-01T00:00:00Z' });

test('foreground reconciliation captures fresh server data before one atomic acknowledgement', async () => {
  const calls = []; const ops = [operation('BATCH_EVENT', 'event', 4), operation('FARM_INPUT', 'input', 4), operation('TASK_STATUS', 'task', 0, { taskId: 8 })];
  const committed = await reconcileAcknowledgedCommands(ops, ops.map(x => result(x.operationId)), 'owner', { userId: 7, farmId: 12, role: 'HANDLER' }, {
    snapshot: async descriptors => { calls.push('snapshot'); assert.equal(descriptors.length, 3); return { workingSet: bootstrap(), reviews: { 4: { population: { totalDeaths: 1 } } }, sessions: {} }; }, current: () => true,
    commit: async (items, owner, data, reviews) => { calls.push('commit'); assert.equal(owner, 'owner'); assert.equal(items.length, 3); assert.equal(data.products.length, 0); assert.equal(reviews['4'].population.totalDeaths, 1); return true; },
  });
  assert.equal(committed, true); assert.deepEqual(calls, ['snapshot', 'commit']);
});

test('an unavailable or stale working set never acknowledges the queued record', async () => {
  let committed = false; const op = operation('FARM_INPUT', 'missing', 4);
  await assert.rejects(reconcileAcknowledgedCommands([op], [result('missing')], 'owner', { userId: 7, farmId: 12, role: 'HANDLER' }, {
    snapshot: async () => ({ workingSet: bootstrap(), reviews: { 4: {} }, sessions: {} }), current: () => true,
    commit: async () => { committed = true; return true; },
  }), /snapshot|working set/i);
  assert.equal(committed, false);
});

test('an acknowledged deleted task is reconciled without restoring it to the task list', async () => {
  const op = operation('TASK_STATUS', 'task-deleted', 0, { taskId: 8 });
  const data = bootstrap(); data.tasks = [];
  let stored;
  await reconcileAcknowledgedCommands([op], [{ ...result(op.operationId), status: 'ALREADY_APPLIED', serverId: 8 }], 'owner', { userId: 7, farmId: 12, role: 'HANDLER' }, {
    snapshot: async () => ({ workingSet: data, reviews: {}, sessions: {}, deletedTaskIds: [8] }), current: () => true,
    commit: async (_items, _owner, value) => { stored = value; return true; },
  });
  assert.deepEqual(stored.tasks, []);
});

for (const [label, deletedTaskIds, serverId, status] of [
  ['missing tombstone', [], 8, 'APPLIED'], ['different tombstone', [9], 8, 'APPLIED'],
  ['wrong acknowledged task', [8], 9, 'APPLIED'], ['missing acknowledged task', [8], null, 'APPLIED'],
  ['unacknowledged operation', [8], 8, 'REJECTED'],
]) test(`deleted task reconciliation rejects ${label}`, async () => {
  const op = operation('TASK_STATUS', 'task-deleted', 0, { taskId: 8 });
  const data = bootstrap(); data.tasks = [];
  let committed = false;
  await assert.rejects(reconcileAcknowledgedCommands([op], [{ ...result(op.operationId), status, serverId }], 'owner', { userId: 7, farmId: 12, role: 'HANDLER' }, {
    snapshot: async () => ({ workingSet: data, reviews: {}, sessions: {}, deletedTaskIds }), current: () => true,
    commit: async () => { committed = true; return true; },
  }));
  assert.equal(committed, false);
});

for (const [type, payload] of [
  ['VACCINATION_PLAN', { planId: 22 }], ['VACCINATION_SCHEDULE', {}], ['DAILY_RECORD', {}],
  ['SEX_COMPOSITION', {}], ['SELECTION_SESSION', {}], ['SELECTION_SESSION_UPDATE', {}],
]) test(`foreground reconciliation stores a fresh working set for ${type}`, async () => {
  const op = operation(type, 'fixture', 4, payload); let committed = false;
  const data = bootstrap(); data.role = 'MANAGER'; data.vaccinationPlans['4'] = [{ id: 22 }]; data.overviews['4'].recentRecords = [{ id: 9 }];
  const value = await reconcileAcknowledgedCommands([op], [result('fixture')], 'owner', { userId: 7, farmId: 12, role: 'MANAGER' }, {
    snapshot: async () => ({ workingSet: data, reviews: { 4: { population: {}, sexComposition: { maleCount: 4 } } }, sessions: { 4: [{ id: 9 }] } }), current: () => true, commit: async () => { committed = true; return true; },
  });
  assert.equal(value, true); assert.equal(committed, true);
});

test('only the acknowledged batches can be committed from a scoped response', async () => {
  const op = operation('VACCINATION_PLAN', 'vaccination-receipt', 4, { planId: 9 });
  const data = bootstrap();
  data.dashboard = [{ batch: { id: 4 } }];
  data.vaccinationPlans['4'] = [{ id: 9, batchId: 4, status: 'COMPLETED', completionOperationId: op.operationId }];
  let committed = 0;
  const dependencies = (scopedBatchIds) => ({
    snapshot: async () => ({ scopedBatchIds, workingSet: data, reviews: { 4: {} }, sessions: {} }),
    current: () => true,
    commit: async (...args) => {
      committed++;
      assert.deepEqual(args[6], [4]);
      return true;
    },
  });
  const reconcile = (scopedBatchIds) => reconcileAcknowledgedCommands([op], [{ ...result(op.operationId), status: 'ALREADY_APPLIED' }], 'owner',
    { userId: 7, farmId: 12, role: 'HANDLER' }, dependencies(scopedBatchIds));
  await assert.rejects(reconcile([4, 5]), /scope/i);
  await assert.rejects(reconcile([]), /scope/i);
  data.dashboard = [];
  await assert.rejects(reconcile([4]), /scope/i);
  data.dashboard = [{ batch: { id: 4 } }];
  assert.equal(await reconcile([4]), true);
  assert.equal(committed, 1);
});

test('a scoped vaccine completion must match the acknowledged operation ID', async () => {
  const op = operation('VACCINATION_PLAN', 'vaccination-receipt', 4, { planId: 9 });
  const data = bootstrap();
  data.dashboard = [{ batch: { id: 4 } }];
  data.vaccinationPlans['4'] = [{ id: 9, batchId: 4, status: 'COMPLETED', completionOperationId: 'different-receipt' }];
  let committed = false;
  await assert.rejects(reconcileAcknowledgedCommands([op], [{ ...result(op.operationId), status: 'ALREADY_APPLIED' }], 'owner',
    { userId: 7, farmId: 12, role: 'HANDLER' }, {
      snapshot: async () => ({ scopedBatchIds: [4], workingSet: data, reviews: { 4: {} }, sessions: {} }),
      current: () => true,
      commit: async () => { committed = true; return true; },
    }), /vaccine/i);
  assert.equal(committed, false);
});
