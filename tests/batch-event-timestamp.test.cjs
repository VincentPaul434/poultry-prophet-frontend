/* eslint-disable @typescript-eslint/no-require-imports -- Exercise client hooks and markup in an isolated VM. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const { renderToStaticMarkup } = require('react-dom/server');
const { record, loadProvider, response, ApiError } = require('./helpers/load-offline-provider.cjs');

const recorded = '2026-11-30T18:11:43.123Z'; // 02:11 on December 1 in Manila
const received = '2026-12-02T18:12:07.000Z';
const input = { eventType: 'BEHAVIOR_OBSERVATION', title: 'Huddling', eventDate: '2026-11-29' };
const operationId = record(1).operationId;

function load(file, dependencies, globals) {
  const exports = {};
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  vm.runInNewContext(source, { exports, require: name => dependencies[name] ?? {}, ...globals });
  return exports;
}

const format = load('lib/format.ts', {});
const db = load('lib/offline-db.ts', {});
function client(items = [], events = []) {
  const queued = [];
  class RecordingDate extends Date {
    constructor(value) { super(value ?? recorded); }
  }
  const hooks = load('hooks/use-events.ts', {
    '@tanstack/react-query': { useMutation: options => options, useQueryClient: () => ({}), useQuery: () => ({ data: events }) },
    '@/lib/query-keys': { qk: { batches: { events: () => ['events'] } } },
    '@/lib/offline-sync-provider': { useOfflineSync: () => ({ snapshot: { items }, enqueue: async item => queued.push(item) }) },
    '@/lib/auth-context': { useAuth: () => ({ user: { userId: 1, farmId: 2, fullName: 'Handler' } }) },
    '@/hooks/use-confirmed-write': { useConfirmedWrite: () => undefined },
    '@/lib/uuid': { newSecureUuid: () => operationId }, '@/lib/offline-db': db, '@/lib/format': format,
  }, { Date: RecordingDate });
  return { hooks, queued };
}

const locale = { useLocale: () => ({ t: key => key, display: value => value }) };
const { RecordDeliveryStatus } = load('components/record-delivery-status.tsx', {
  'react/jsx-runtime': require('react/jsx-runtime'), 'lucide-react': require('lucide-react'),
  '@/components/locale-provider': locale,
});
const { EventTimeline } = load('components/batch-log-section.tsx', {
  'react/jsx-runtime': require('react/jsx-runtime'), 'lucide-react': require('lucide-react'),
  '@/lib/format': format, '@/lib/offline-db': db,
  '@/components/locale-provider': locale,
  '@/components/record-delivery-status': { RecordDeliveryStatus },
  '@/lib/death-cause': load('lib/death-cause.ts', {}),
  '@/components/death-cause-editor': { DeathCauseEditor: () => null },
});

test('a backdated behavior submission keeps one recording instant through later delivery and retry', async () => {
  const { hooks, queued } = client();
  await hooks.useCreateEvent(7).mutationFn(input);
  const [command] = queued;
  assert.equal(command.occurredAt, recorded);
  assert.equal(command.payload.occurredAt, recorded);
  assert.equal(command.payload.eventDate, input.eventDate);
  const pending = { ...record(1), ...structuredClone(command), queuedAt: recorded };
  const first = loadProvider([pending], async () => { throw new ApiError('disconnected', 0); });
  await first.sync();
  const retry = loadProvider([{ ...first.rows()[0], status: 'PENDING' }], response);
  await retry.sync();
  assert.deepEqual(retry.calls[0].operations, first.calls[0].operations);
  assert.equal(retry.calls[0].operations[0].payload.occurredAt, recorded);
});

test('an explicit occurrence survives submit including its original offset', async () => {
  const { hooks, queued } = client();
  const occurredAt = '2026-11-29T23:11:05+08:00';
  await hooks.useCreateEvent(7).mutationFn({ ...input, occurredAt });
  assert.equal(queued[0].occurredAt, occurredAt);
  assert.equal(queued[0].payload.occurredAt, occurredAt);
});

test('pending and confirmed history use the same time and ordering, including an old noon envelope', () => {
  const pending = { ...record(1), occurredAt: '2026-11-29T12:00:00Z', queuedAt: received,
    payload: { ...input, occurredAt: recorded } };
  const confirmed = { ...input, handlerName: 'Handler', id: 70, operationId, occurredAt: recorded, createdAt: received };
  const legacy = { ...input, id: 69, title: 'Later entry', handlerName: 'Handler', createdAt: '2026-11-30T18:12:00Z' };
  for (const rows of [client([pending], [legacy]), client([pending], [confirmed, legacy])]) {
    const events = rows.hooks.useBatchEvents(7).data;
    assert.deepEqual(Array.from(events, event => event.title), ['Later entry', 'Huddling']);
    const html = renderToStaticMarkup(EventTimeline({ events: [...events].reverse() }));
    assert.ok(html.indexOf('Later entry') < html.indexOf('Huddling'));
    assert.ok(html.includes(format.formatDateTime(recorded)));
    assert.ok(html.includes(format.formatDateTime(legacy.createdAt)));
    assert.ok(!html.includes(format.formatDateTime(received)));
    assert.ok(html.includes(format.formatDate(input.eventDate)));
  }
});

test('an envelope-only event with no selected date uses the original farm day', () => {
  const pending = { ...record(1), occurredAt: recorded, queuedAt: received };
  const [event] = client([pending]).hooks.useBatchEvents(7).data;
  assert.equal(event.eventDate, '2026-12-01');
  assert.equal(event.occurredAt, recorded);
});

test('a bounded history keeps server precision when two events fall in the same millisecond', () => {
  const newer = { ...input, id: 10, occurredAt: '2026-12-01T02:11:00.123999+08:00', createdAt: received };
  const older = { ...input, id: 20, occurredAt: '2026-11-30T18:11:00.123Z', createdAt: received };
  const [first] = client([], [older, newer]).hooks.useBatchEvents(7, 1).data;
  assert.equal(first.id, newer.id);
});
