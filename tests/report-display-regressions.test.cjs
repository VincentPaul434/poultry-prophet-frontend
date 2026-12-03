/* eslint-disable @typescript-eslint/no-require-imports */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

function load(file, names, extra = {}) {
  const code = fs.readFileSync(file, 'utf8') + `\nexport { ${names.join(', ')} };\n`;
  const source = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const exports = {};
  const deps = {
    'react': React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    'lucide-react': require('lucide-react'),
    '@/components/locale-provider': { useLocale: () => ({ display: value => value }) },
    '@/lib/utils': { cn: (...values) => values.filter(Boolean).join(' ') },
    '@/lib/format': { formatDate: value => value ? value.slice(0, 10) : '—', todayIso: date => date.toISOString().slice(0,10), farmBatchAgeDays: () => 40 },
    '@/components/ui/badge': { Badge: ({children}) => React.createElement('span', null, children) },
    ...extra,
  };
  vm.runInNewContext(source, { exports, require: name => deps[name] || {} });
  return exports;
}

const eventDisplay = load('lib/event-display.ts', []);
const { HealthHistory, VaccinationReviewRow } = load('app/(app)/batches/[batchId]/selection/page.tsx', ['HealthHistory', 'VaccinationReviewRow'], { '@/lib/event-display': eventDisplay });
const { VaccinationTimeline } = load('components/vaccination-plan-card.tsx', ['VaccinationTimeline']);
const baseEvent = { eventDate: '2026-11-21', eventType: 'BEHAVIOR_OBSERVATION', affectedCount: 0, severity: 'LOW', title: 'Staying away', details: 'One bird stayed apart.', sourceEventId: 1 };
const basePlan = { id: 1, status: 'COMPLETED', displayState: 'COMPLETED', vaccineName: 'Newcastle', ageDay: 42, dueDate: '2026-12-01', completedAt: '2026-11-29T04:00:00Z', completedInputLogId: 5 };

test('behavior observations do not present an unspecified count as zero birds', () => {
  const markup = renderToStaticMarkup(React.createElement(HealthHistory, { events: [baseEvent, {...baseEvent, sourceEventId: 2, eventType:'HEALTH_CONCERN', affectedCount: 2, title:'Limping'}] }));
  assert.doesNotMatch(markup, /0 birds/);
  assert.match(markup, /2 birds/);
  assert.match(markup, /One bird stayed apart/);
});

test('completed timeline uses the linked recorded date; scheduled doses keep the due date', () => {
  const plan = [basePlan, {...basePlan, id: 2, status:'SCHEDULED', displayState:'UPCOMING', vaccineName:'Fowl pox', completedAt:null, completedInputLogId:null, dueDate:'2026-12-15'}];
  const recordedInputs = [{ id:5, productType:'VACCINE', recordedAt:'2026-11-29T04:00:00Z' }];
  const markup = renderToStaticMarkup(React.createElement(VaccinationTimeline, { plan, recordedInputs, hatchDate:'2026-10-20', readOnly:true }));
  assert.match(markup, /2026-11-29/);
  assert.match(markup, /2026-12-15/);
  assert.doesNotMatch(markup, /2026-12-01/);
});


test('a completed dose with no administration date does not present its due date as recorded', () => {
  const item = { ...basePlan, completedAt: null, completedInputLogId: null };
  const timeline = renderToStaticMarkup(React.createElement(VaccinationTimeline, { plan:[item], recordedInputs:[], hatchDate:'2026-10-20', readOnly:true }));
  const report = renderToStaticMarkup(React.createElement(VaccinationReviewRow, { item }));
  assert.doesNotMatch(timeline, /2026-12-01/);
  assert.doesNotMatch(report, /2026-12-01/);
});

test('only the behavior placeholder is treated as unspecified', () => {
  assert.equal(eventDisplay.affectedCountIsUnspecified(baseEvent), true);
  assert.equal(eventDisplay.affectedCountIsUnspecified({...baseEvent, affectedCount: 2}), false);
  assert.equal(eventDisplay.affectedCountIsUnspecified({...baseEvent, eventType: 'HEALTH_CONCERN'}), false);
});

test('a linked vaccine record supplies the date when the plan completion date is unavailable', () => {
  const item = { ...basePlan, completedAt: null };
  const markup = renderToStaticMarkup(React.createElement(VaccinationTimeline, { plan:[item], recordedInputs:[{id:5, recordedAt:'2026-11-29T04:00:00Z'}], hatchDate:'2026-10-20', readOnly:true }));
  assert.match(markup, /Recorded:.*2026-11-29/);
  assert.doesNotMatch(markup, /2026-12-01/);
});

test('a behavior observation with a real positive count keeps that count visible', () => {
  const markup = renderToStaticMarkup(React.createElement(HealthHistory, { events:[{ ...baseEvent, affectedCount:3 }] }));
  assert.match(markup, /3 birds/);
});
