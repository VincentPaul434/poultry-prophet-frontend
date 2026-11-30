/* eslint-disable @typescript-eslint/no-require-imports -- Fixtures load client modules without a browser. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const ts = require('typescript');

function load(file, dependencies, globals = {}) {
  const exports = {};
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  vm.runInNewContext(source, { exports, require: (name) => dependencies[name], ...globals });
  return exports;
}

const old = {
  operationId: 'prior-confirmed',
  entityType: 'BATCH_EVENT',
  batchId: 7,
  occurredAt: '2026-11-30T20:00:00Z',
  queuedAt: '2026-11-30T20:00:00Z',
  updatedAt: '2026-11-30T20:03:00Z',
  syncedAt: '2026-11-30T20:03:00Z',
  status: 'SYNCED',
};
const newer = {
  ...old,
  operationId: 'current-record',
  queuedAt: '2026-11-30T20:05:00Z',
  updatedAt: '2026-11-30T20:08:00Z',
  syncedAt: '2026-11-30T20:08:00Z',
};

function renderBanner(snapshot, authRequired = false) {
  const dependencies = {
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    'lucide-react': { CheckCircle2: () => null, X: () => null },
    '@/components/ui/button': { Button: () => null },
    '@/components/locale-provider': { useLocale: () => ({
      language: 'en', t: (key) => ({
        'sync.welcomeBack': 'Welcome back',
        'sync.welcomeBackSingle': 'Your offline submission from earlier was successfully sent.',
      })[key],
    }) },
    '@/lib/offline-sync-provider': { useOfflineSync: () => ({ snapshot }) },
    '@/lib/auth-context': { useAuth: () => ({ user: { userId: 1, farmId: 2 }, authRequired }) },
  };
  class ReloadDate extends Date {
    static now() { return Date.parse('2026-11-30T20:10:00Z'); }
  }
  const { WelcomeBackSyncBanner } = load('components/welcome-back-sync-banner.tsx', dependencies, {
    Date: ReloadDate,
    window: { localStorage: { getItem: () => '2026-11-30T19:00:00Z' } },
  });
  return renderToStaticMarkup(React.createElement(WelcomeBackSyncBanner));
}

const ready = {
  history: [old],
  items: [],
  connection: 'ONLINE',
  storageAvailable: true,
};

test('reload does not announce an older success while the current record is pending', () => {
  const active = { ...newer, status: 'RETRY_WAIT' };
  assert.equal(renderBanner({ ...ready, items: [active] }), '');
});

test('reload does not announce success from cached history while the user must sign in to sync', () => {
  assert.equal(renderBanner({ ...ready, connection: 'AUTH_REQUIRED' }, true), '');
});

test('reload still announces a confirmed submission after the queue is clear', () => {
  assert.match(renderBanner(ready), /successfully sent/);
});

test('a receipt cannot make an unreconciled device row appear sent in sync history', () => {
  const { mergeSyncHistoryEntries } = load('lib/offline-db.ts', {});
  const local = { ...newer, status: 'PENDING', syncedAt: undefined };
  const items = [{ ...local, status: 'RETRY_WAIT', lastErrorMessage: 'Offline snapshot still pending' }];
  const entries = mergeSyncHistoryEntries([local], [old, newer], items);
  const active = entries.find((entry) => entry.operationId === 'current-record');
  assert.equal(active.status, 'PENDING');
  assert.equal(active.syncedAt, undefined);
  assert.equal(active.queuedAt, '2026-11-30T20:05:00Z');
  assert.equal(entries.find((entry) => entry.operationId === 'prior-confirmed').status, 'SYNCED');
});

test('an older remote pending response cannot roll back a confirmed device record', () => {
  const { mergeSyncHistoryEntries } = load('lib/offline-db.ts', {});
  const stale = { ...newer, status: 'PENDING', syncedAt: undefined, updatedAt: '2026-11-30T20:07:00Z' };
  const [entry] = mergeSyncHistoryEntries([newer], [stale], []);
  assert.equal(entry.status, 'SYNCED');
  assert.equal(entry.syncedAt, '2026-11-30T20:08:00Z');
});
